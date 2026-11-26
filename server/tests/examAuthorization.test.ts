import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import type { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import jwt from 'jsonwebtoken';
import { prisma } from '../src/prisma';
import {
    createTest, deleteTest, downloadOnlineQuizReport, downloadOnlineQuizReportPdf, downloadTestReport,
    finalizeOnlineQuiz, getTestDetails, getTestEligibleStudents,
    getTests, sendTestResultsEmail, updateTest,
} from '../src/controllers/testController';
import { getStudentDashboard, startOnlineQuiz } from '../src/controllers/studentPortalController';
import { getOnlineQuizAnalytics, getLiveQuizStatus, unlockQuizSubmission } from '../src/controllers/analyticsController';
import { quizCache } from '../src/utils/redis';
import { mockPrismaDelegate } from './helpers/mockPrismaDelegate';

const actor = { id: 'teacher-a', instituteId: 'institute-a', role: 'TEACHER', username: 'teacher-a' };
const ownedExam = { id: 'exam-a', teacherId: actor.id, instituteId: actor.instituteId };
const date = new Date('2026-11-10T00:00:00Z');

async function call(handler: (req: Request, res: Response) => Promise<unknown>, input: Partial<Request> = {}) {
    let status = 200;
    let result: any;
    const headers = new Map<string, string>();
    const chunks: Buffer[] = [];
    const stream = Object.assign(new PassThrough(), {
        status(value: number) { status = value; return this; },
        json(body: unknown) { result = body; return this; },
        send(body: unknown) { result = body; return this; },
        setHeader(name: string, value: string) { headers.set(name, value); },
    });
    stream.on('data', chunk => chunks.push(chunk));
    await handler({ params: { id: ownedExam.id }, body: {}, user: actor, ...input } as Request, stream as unknown as Response);
    if (headers.get('Content-Type') === 'application/pdf' && status === 200 && !stream.readableEnded) {
        await new Promise<void>(resolve => stream.once('end', resolve));
    }
    return { status, result, headers, bytes: Buffer.concat(chunks) };
}

function assertExamScope(where: Prisma.TestWhereInput | Prisma.TestWhereUniqueInput, id = ownedExam.id) {
    assert.equal(where.id, id);
    assert.equal(where.instituteId, actor.instituteId);
    assert.deepEqual(where.institute, { admins: { some: { id: actor.id } } });
    assert.deepEqual(where.OR, [{ teacherId: actor.id }, { teacherId: null }]);
}

function missingRelation() {
    return new Prisma.PrismaClientKnownRequestError('Synthetic missing row', { code: 'P2025', clientVersion: '5.22.0' });
}

test('every direct exam route denies a foreign ownerless exam, null institute, or another owner', async t => {
    const candidates = [
        { ...ownedExam, instituteId: 'institute-b', teacherId: null },
        { ...ownedExam, instituteId: null, teacherId: null },
        { ...ownedExam, teacherId: 'teacher-b' },
    ];
    const handlers = [getTestDetails, getTestEligibleStudents, downloadTestReport, sendTestResultsEmail, updateTest, deleteTest];
    const assertScopeAndMatch = (where: Prisma.TestWhereInput | Prisma.TestWhereUniqueInput) => {
        assertExamScope(where);
        return candidates.find(row => row.instituteId === where.instituteId && where.OR?.some(owner => owner.teacherId === row.teacherId));
    };
    mockPrismaDelegate(t, prisma.test, 'findFirst', async ({ where }: { where: Prisma.TestWhereInput }) => assertScopeAndMatch(where) ?? null);
    for (const method of ['update', 'delete']) {
        mockPrismaDelegate(t, prisma.test, method, async ({ where }: { where: Prisma.TestWhereUniqueInput }) => {
            if (!assertScopeAndMatch(where)) throw missingRelation();
            assert.fail('Unauthorized mutation');
        });
    }
    mockPrismaDelegate(t, prisma.student, 'findMany', async () => assert.fail('Unauthorized roster query'));
    mockPrismaDelegate(t, prisma.emailJob, 'createMany', async () => assert.fail('Unauthorized email'));
    mockPrismaDelegate(t, prisma.whatsappJob, 'create', async () => assert.fail('Unauthorized WhatsApp'));
    for (const handler of handlers) {
        assert.equal((await call(handler)).status, 404, handler.name);
        assert.equal((await call(handler, { user: { ...actor, instituteId: '' } })).status, 401, handler.name);
    }
});

test('detail, report and mutation preserve same-institute ownerless access and historical results', async t => {
    const ownerlessExam = { ...ownedExam, teacherId: null, name: 'Fixture Exam', subject: 'Algebra', date, maxMarks: 10 };
    const historicalMark = { score: 0, student: { name: 'Synthetic student' } };
    mockPrismaDelegate(t, prisma.test, 'findFirst', async (args: Prisma.TestFindFirstArgs) => {
        assertExamScope(args.where!);
        const details = args.include?.marks as Prisma.Test$marksArgs;
        assert.deepEqual(details.where, { student: { instituteId: actor.instituteId } });
        if (args.include?.batches) {
            assert.deepEqual((args.include.batches as Prisma.Test$batchesArgs).where, { instituteId: actor.instituteId });
        }
        return { ...ownerlessExam, marks: [historicalMark], batch: { name: 'Foreign cohort', instituteId: 'institute-b' }, batches: [] };
    });
    const detail = await call(getTestDetails);
    assert.equal(detail.status, 200);
    assert.deepEqual(detail.result.marks, [historicalMark]);
    assert.equal(detail.result.batch, null);
    const pdf = await call(downloadTestReport);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers.get('Content-Type'), 'application/pdf');
    assert.equal(pdf.bytes.subarray(0, 5).toString(), '%PDF-');
    for (const method of ['update', 'delete']) {
        mockPrismaDelegate(t, prisma.test, method, async ({ where }: { where: Prisma.TestWhereUniqueInput }) => {
            assertExamScope(where);
            return ownerlessExam;
        });
    }
    assert.equal((await call(updateTest, { body: { name: 'Corrected exam' } })).status, 200);
    assert.deepEqual((await call(deleteTest)).result, { success: true });
});

test('exam listing and creation constrain test ownership, batch relations and counted marks', async t => {
    mockPrismaDelegate(t, prisma.test, 'findMany', async (args: Prisma.TestFindManyArgs) => {
        assert.deepEqual(args.where, {
            teacherId: actor.id, instituteId: actor.instituteId, institute: { admins: { some: { id: actor.id } } },
        });
        assert.deepEqual((args.include?.batches as Prisma.Test$batchesArgs).where, { instituteId: actor.instituteId });
        assert.deepEqual(args.include?._count, { select: { marks: { where: { student: { instituteId: actor.instituteId } } } } });
        return [{ ...ownedExam, batch: { name: 'Local cohort', className: null, instituteId: actor.instituteId } }];
    });
    const list = await call(getTests);
    assert.deepEqual(list.result[0].batch, { name: 'Local cohort', className: null });
    mockPrismaDelegate(t, prisma.test, 'create', async ({ data }: { data: Prisma.TestCreateInput }) => {
        const scoped = (id: string) => ({ id, instituteId: actor.instituteId });
        assert.deepEqual(data.institute, { connect: { id: actor.instituteId } });
        assert.deepEqual(data.teacher, { connect: scoped(actor.id) });
        assert.deepEqual(data.batch?.connect, scoped('primary-cohort'));
        const linked = data.batches?.connect as Prisma.BatchWhereUniqueInput[];
        assert.deepEqual(linked.map(batch => batch.instituteId), linked.map(() => actor.instituteId));
        if (linked.some(batch => batch.id === 'foreign-cohort')) throw missingRelation();
        return ownedExam;
    });
    const body = { name: 'Fixture', date: date.toISOString(), maxMarks: 10, batchId: 'primary-cohort' };
    assert.equal((await call(createTest, { body: { ...body, batchIds: ['shared-cohort'] } })).status, 200);
    assert.equal((await call(createTest, { body: { ...body, batchIds: ['foreign-cohort'] } })).status, 404);
});

test('legacy result notifications infer only authorized historical batches and target active local recipients', async t => {
    mockPrismaDelegate(t, prisma.test, 'findFirst', async ({ where }: { where: Prisma.TestWhereInput }) => {
        assertExamScope(where);
        return { ...ownedExam, teacherId: null, batchId: null, batches: [], className: '10' };
    });
    mockPrismaDelegate(t, prisma.admin, 'findFirst', async ({ where }: Prisma.AdminFindFirstArgs) => {
        assert.deepEqual(where, { id: actor.id, instituteId: actor.instituteId });
        return { role: 'INSTITUTE_ADMIN' };
    });
    const batch = { instituteId: actor.instituteId, className: '10' };
    mockPrismaDelegate(t, prisma.mark, 'findMany', async ({ where, select }: Prisma.MarkFindManyArgs) => {
        assert.deepEqual(where?.student, { instituteId: actor.instituteId });
        assertExamScope(where?.test as Prisma.TestWhereInput);
        assert.deepEqual(select?.student, { select: { enrollments: {
            where: { status: undefined, instituteId: actor.instituteId, batch },
            select: { batchId: true },
        } } });
        return [{ student: { enrollments: [{ batchId: 'authorized-historical-batch' }] } }];
    });
    mockPrismaDelegate(t, prisma.student, 'findMany', async ({ where }: Prisma.StudentFindManyArgs) => {
        assert.deepEqual(where, { instituteId: actor.instituteId, enrollments: { some: {
            instituteId: actor.instituteId, status: 'ACTIVE', batchId: { in: ['authorized-historical-batch'] }, batch,
        } } });
        return [];
    });
    assert.deepEqual((await call(sendTestResultsEmail)).result, { error: 'No students found for this test.' });
});

test('online quiz export and analytics enforce tenant boundaries before reading or auto-grading submissions', async t => {
    const lookup = mockPrismaDelegate(t, prisma.onlineQuiz, 'findFirst', async (args: Prisma.OnlineQuizFindFirstArgs) => {
        const { where, include } = args;
        assert.equal(where?.instituteId, actor.instituteId);
        assert.deepEqual(where?.institute, { admins: { some: { id: actor.id } } });
        if (include?.submissions) {
            assert.deepEqual((include.submissions as Prisma.OnlineQuiz$submissionsArgs).where, { student: { instituteId: actor.instituteId } });
        }
        return null;
    });
    const unscoped = mockPrismaDelegate(t, prisma.onlineQuiz, 'findUnique', async () => assert.fail('Unscoped online quiz lookup'));
    const grade = mockPrismaDelegate(t, prisma.quizSubmission, 'findMany', async () => assert.fail('Unauthorized submission access'));
    for (const handler of [downloadOnlineQuizReport, downloadOnlineQuizReportPdf, getOnlineQuizAnalytics, getLiveQuizStatus, unlockQuizSubmission]) {
        assert.equal((await call(handler)).status, 404, handler.name);
        assert.equal((await call(handler, { user: { ...actor, instituteId: '' } })).status, 401, handler.name);
    }
    assert.deepEqual(lookup.mock.calls[1].arguments[0].where?.OR, [{ teacherId: actor.id }, { teacherId: null }]);
    assert.equal(lookup.mock.callCount(), 5);
    assert.equal(unscoped.mock.callCount(), 0);
    assert.equal(grade.mock.callCount(), 0);
});

test('quiz finalization mirrors same-institute submitted scores and excludes unrelated batch links', async t => {
    let finalized = false;
    const writes: unknown[] = [];
    t.mock.method(prisma, '$transaction', async (run: (tx: unknown) => Promise<unknown>) => run({
        onlineQuiz: {
            async findFirst(args: Prisma.OnlineQuizFindFirstArgs) {
                assert.deepEqual(args.where, {
                    id: ownedExam.id, teacherId: actor.id, instituteId: actor.instituteId,
                    institute: { admins: { some: { id: actor.id } } },
                });
                const submissions = args.include?.submissions as Prisma.OnlineQuiz$submissionsArgs;
                assert.deepEqual(submissions.where, {
                    submittedAt: { not: null }, score: { not: null }, student: { instituteId: actor.instituteId },
                });
                assert.deepEqual((args.include?.batches as Prisma.OnlineQuiz$batchesArgs).where, { instituteId: actor.instituteId });
                return {
                    isFinalized: finalized, title: 'Fixture', createdAt: date, totalMarks: 5,
                    batch: { id: 'foreign-cohort', instituteId: 'institute-b' },
                    batches: [{ id: 'local-cohort' }], submissions: [{ studentId: 'historical-student', score: 0 }],
                };
            },
            async updateMany({ where }: Prisma.OnlineQuizUpdateManyArgs) {
                assert.equal(where?.instituteId, actor.instituteId);
                assert.equal(where?.isFinalized, false);
                finalized = true;
                return { count: 1 };
            },
        },
        test: { async create({ data }: { data: Prisma.TestCreateInput }) {
            assert.equal(data.batch, undefined);
            assert.deepEqual(data.batches?.connect, [{ id: 'local-cohort', instituteId: actor.instituteId }]);
            return { id: 'mirror' };
        } },
        mark: { async upsert(args: Prisma.MarkUpsertArgs) { writes.push(args.create); } },
    }));
    assert.equal((await call(finalizeOnlineQuiz)).status, 200);
    assert.deepEqual(writes, [{ testId: 'mirror', studentId: 'historical-student', score: 0 }]);
    assert.equal((await call(finalizeOnlineQuiz)).result.message, 'Quiz was already finalized.');
    assert.equal(writes.length, 1);
});

test('student dashboard only lists same-institute exams and preserves saved results without active enrollment', async t => {
    const signed = (instituteId: string) => jwt.sign({ studentId: 'student-a', instituteId, role: 'STUDENT' }, process.env.JWT_SECRET!);
    const priorTest = { id: ownedExam.id, instituteId: actor.instituteId, name: 'Fixture exam', date, maxMarks: 10 };
    mockPrismaDelegate(t, prisma.student, 'findFirst', async ({ where, include }: Prisma.StudentFindFirstArgs) => {
        assert.deepEqual(where, { id: 'student-a', instituteId: where?.instituteId });
        assert.deepEqual((include?.marks as Prisma.Student$marksArgs).where, { test: { instituteId: where?.instituteId } });
        if (where?.instituteId !== actor.instituteId) return null;
        return { createdAt: date, enrollments: [], feePayments: [], feeAssignments: [], marks: [{ test: priorTest, score: 0 }] };
    });
    mockPrismaDelegate(t, prisma.feeInstallment, 'findMany', async () => []);
    const exams = mockPrismaDelegate(t, prisma.test, 'findMany', async ({ where }: Prisma.TestFindManyArgs) => {
        assert.equal(where?.instituteId, actor.instituteId);
        assert.deepEqual(where?.OR?.[2], { marks: { some: { studentId: 'student-a' } } });
        return [priorTest];
    });
    assert.equal((await call(getStudentDashboard, { headers: { authorization: `Bearer ${signed('institute-b')}` } })).status, 404);
    assert.equal(exams.mock.callCount(), 0);
    const result = await call(getStudentDashboard, { headers: { authorization: `Bearer ${signed(actor.instituteId)}` } });
    assert.equal(result.status, 200);
    assert.equal(result.result.performance[0].testId, ownedExam.id);
    assert.equal(result.result.performance[0].score, 0);
});

test('student cannot start a private quiz from another institute through a stale batch link', async t => {
    const studentId = 'student-a';
    const token = jwt.sign({ studentId, instituteId: actor.instituteId, role: 'STUDENT' }, process.env.JWT_SECRET!);
    mockPrismaDelegate(t, prisma.student, 'findUnique', async () => ({
        id: studentId, instituteId: actor.instituteId, quizSubmissions: [],
        enrollments: [{ batchId: 'local-batch', instituteId: actor.instituteId, batch: { instituteId: actor.instituteId } }],
    }));
    t.mock.method(quizCache, 'get', async () => ({
        instituteId: 'institute-b', isPublic: false, batchId: 'local-batch', batches: [],
    }));
    const finalizeLookup = mockPrismaDelegate(t, prisma.onlineQuiz, 'findFirst', async () => assert.fail('Unauthorized auto-grading'));
    const submission = mockPrismaDelegate(t, prisma.quizSubmission, 'findUnique', async () => assert.fail('Unauthorized submission'));
    assert.equal((await call(startOnlineQuiz, { headers: { authorization: `Bearer ${token}` } })).status, 404);
    assert.equal(finalizeLookup.mock.callCount(), 0);
    assert.equal(submission.mock.callCount(), 0);
});
