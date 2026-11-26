import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { authorizeMarkReplay, getTestEligibleStudents, submitMark } from '../src/controllers/testController';
import { teacherMutationIdempotency } from '../src/middleware/teacherMutationIdempotency';
import { prisma } from '../src/prisma';
import { MarkWriteError, writeMark } from '../src/services/markWriteService';
import { mockPrismaDelegate } from './helpers/mockPrismaDelegate';

const actor = { id: 'teacher-a', instituteId: 'institute-a', role: 'TEACHER' };
const input = { testId: 'test-a', studentId: 'student-a', score: 8.5 };
const exam = { id: input.testId, instituteId: actor.instituteId, teacherId: actor.id, batchId: 'primary', batches: [{ id: 'shared' }], className: '10', maxMarks: 10 };
const batch = { id: 'shared', name: 'Shared', instructor: actor.id, instituteId: actor.instituteId, className: '9' };

function fixture(options: {
    member?: boolean;
    memberRole?: string;
    test?: Partial<Omit<typeof exam, 'instituteId' | 'teacherId' | 'batchId' | 'className'>> & {
        instituteId?: string | null; teacherId?: string | null; batchId?: string | null; className?: string | null;
    };
    enrollment?: { status?: string; instituteId?: string; batch?: Partial<Omit<typeof batch, 'instructor'>> & { instructor?: string | null } };
    studentInstitute?: string | null;
    priorScore?: number;
} = {}) {
    const writes: unknown[] = [];
    const audits: Array<{ action: string; details: Prisma.InputJsonObject }> = [];
    const tx = {
        admin: { findFirst: async ({ where }: Prisma.AdminFindFirstArgs) =>
            options.member !== false && where?.id === actor.id && where.instituteId === actor.instituteId
                ? { role: options.memberRole ?? actor.role } : null },
        test: { findFirst: async ({ where }: Prisma.TestFindFirstArgs) => {
            const row = { ...exam, ...options.test };
            return where?.id === row.id && where.instituteId === row.instituteId
                && where.OR?.some(owner => owner.teacherId === row.teacherId) ? row : null;
        } },
        student: { findFirst: async ({ where, select }: Prisma.StudentFindFirstArgs) => {
            const instituteId = options.studentInstitute === undefined ? actor.instituteId : options.studentInstitute;
            if (where?.id !== input.studentId || where.instituteId !== instituteId) return null;
            const roster = (select?.enrollments as Prisma.Student$enrollmentsArgs).where!;
            const batchWhere = roster.batch as Prisma.BatchWhereInput;
            const enrollment = { status: 'ACTIVE', instituteId: actor.instituteId, ...options.enrollment };
            const enrolledBatch = { ...batch, ...options.enrollment?.batch };
            const linkedIds = (roster.batchId as Prisma.StringFilter | undefined)?.in;
            const eligible = enrollment.status === roster.status && enrollment.instituteId === roster.instituteId
                && enrolledBatch.instituteId === batchWhere.instituteId
                && (!batchWhere.OR || batchWhere.OR.some(owner => owner.teacherId === enrolledBatch.instructor))
                && (!linkedIds || (linkedIds as string[]).includes(enrolledBatch.id))
                && (!batchWhere.className || batchWhere.className === enrolledBatch.className);
            assert.deepEqual((select?.marks as Prisma.Student$marksArgs).where, { testId: input.testId });
            return {
                id: input.studentId, name: 'Fixture', humanId: 'fixture-code',
                enrollments: eligible ? [{ batchId: enrolledBatch.id, batch: { name: enrolledBatch.name } }] : [],
                marks: options.priorScore === undefined ? [] : [{ score: options.priorScore }],
            };
        } },
        mark: { upsert: async ({ create }: Prisma.MarkUpsertArgs) => {
            writes.push(create);
            return { ...create, id: 'mark-a' };
        } },
        systemLog: { create: async ({ data }: Prisma.SystemLogCreateArgs) => { audits.push(data as typeof audits[number]); } },
    };
    const client = { $transaction: async (work: (trx: typeof tx) => unknown, settings: unknown) => {
        assert.deepEqual(settings, { isolationLevel: 'Serializable' });
        return work(tx);
    } } as unknown as typeof prisma;
    return { client, tx, writes, audits };
}

function response() {
    let body: unknown;
    let status = 200;
    const headers = new Map<string, string>();
    const res = {
        get statusCode() { return status; },
        setHeader(name: string, value: string) { headers.set(name, value); },
        status(value: number) { status = value; return this; },
        json(value: unknown) { body = value; return this; },
    };
    return { res: res as unknown as Response, result: () => ({ status, body, headers }) };
}

test('POST marks accepts a linked shared batch and audits the authorized write', async t => {
    const db = fixture();
    t.mock.method(prisma, '$transaction', db.client.$transaction);
    const { res, result } = response();
    await submitMark({ user: actor, body: { ...input, score: '8.5' } } as Request, res);
    assert.equal(result().status, 200);
    assert.deepEqual(result().body, { ...input, id: 'mark-a' });
    assert.deepEqual(db.writes, [input]);
    assert.deepEqual(db.audits.map(({ action, details }) => ({ action, details })), [{
        action: 'MARK_RECORDED', details: { actorId: actor.id, testId: input.testId, studentId: input.studentId, previousScore: null, score: 8.5 },
    }]);
});

test('allows authorized ownerless and legacy class tests, and corrects saved marks after enrollment ends', async () => {
    const ownerless = fixture({ test: { teacherId: null } });
    await writeMark(actor, input, ownerless.client);
    assert.equal(ownerless.writes.length, 1);

    const classOnly = fixture({ test: { batchId: null, batches: [], className: '9' }, enrollment: { batch: { instructor: null } } });
    await writeMark(actor, input, classOnly.client);
    assert.equal(classOnly.writes.length, 1);

    const historical = fixture({ priorScore: 0, enrollment: { status: 'ENDED' } });
    await writeMark(actor, input, historical.client);
    assert.equal(historical.audits[0].action, 'MARK_CORRECTED');
    assert.equal(historical.audits[0].details.previousScore, 0);
});

test('institute admin can record marks for an institute batch on an accessible test', async () => {
    const admin = { ...actor, role: 'INSTITUTE_ADMIN' };
    const sharedBatch = fixture({ memberRole: admin.role, enrollment: { batch: { instructor: 'teacher-b' } } });
    await writeMark(admin, input, sharedBatch.client);
    assert.equal(sharedBatch.writes.length, 1);

    const anotherTest = fixture({ memberRole: admin.role, test: { teacherId: 'teacher-b' } });
    await assert.rejects(writeMark(admin, input, anotherTest.client), { status: 404 });
    assert.deepEqual(anotherTest.writes, []);
});

test('rejects writes outside the caller, test, student and roster boundaries', async t => {
    const cases: Array<[string, number, Parameters<typeof fixture>[0]]> = [
        ['caller no longer belongs to the institute', 403, { member: false }],
        ['test belongs to another institute', 404, { test: { instituteId: 'institute-b', teacherId: null }, priorScore: 9 }],
        ['test institute is unknown', 404, { test: { instituteId: null, teacherId: null } }],
        ['same-institute test has another owner', 404, { test: { teacherId: 'teacher-b' } }],
        ['historical mark references a different-institute student', 404, { studentInstitute: 'institute-b', priorScore: 9 }],
        ['student institute is unknown', 404, { studentInstitute: null }],
        ['wrong batch despite matching class', 409, { enrollment: { batch: { id: 'unrelated', className: '10' } } }],
        ['batch is owned by another teacher', 409, { enrollment: { batch: { instructor: 'teacher-b' } } }],
        ['linked batch is in another institute', 409, { enrollment: { batch: { instituteId: 'institute-b' } } }],
        ['enrollment is in another institute', 409, { enrollment: { instituteId: 'institute-b' } }],
        ['ended enrollment cannot create a mark', 409, { enrollment: { status: 'ENDED' } }],
    ];
    for (const [name, status, options] of cases) {
        await t.test(name, async () => {
            const db = fixture(options);
            await assert.rejects(writeMark(actor, input, db.client), error => error instanceof MarkWriteError && error.status === status);
            assert.deepEqual(db.writes, []);
            assert.deepEqual(db.audits, []);
        });
    }

    const db = fixture();
    await assert.rejects(writeMark({ ...actor, instituteId: '' }, input, db.client), { status: 403 });
    await assert.rejects(writeMark(actor, { ...input, score: Number.POSITIVE_INFINITY }, db.client), { status: 400 });
    await assert.rejects(writeMark(actor, { ...input, score: 11 }, db.client), { status: 400 });
});

test('eligible-student list scopes the test, student and selected enrollments to the marks policy', async t => {
    const db = fixture();
    mockPrismaDelegate(t, prisma.admin, 'findFirst', db.tx.admin.findFirst);
    mockPrismaDelegate(t, prisma.test, 'findFirst', db.tx.test.findFirst);
    const query = mockPrismaDelegate(t, prisma.student, 'findMany', async (_args: Prisma.StudentFindManyArgs) => []);
    const { res, result } = response();
    await getTestEligibleStudents({ user: actor, params: { id: input.testId } } as Request, res);
    assert.equal(result().status, 200);
    const args = query.mock.calls[0].arguments[0] as Prisma.StudentFindManyArgs;
    const roster = (args.where!.enrollments as Prisma.EnrollmentListRelationFilter).some!;
    assert.equal(args.where!.instituteId, actor.instituteId);
    assert.deepEqual(roster, {
        instituteId: actor.instituteId, status: 'ACTIVE', batchId: { in: ['shared', 'primary'] },
        batch: { instituteId: actor.instituteId, OR: [{ teacherId: actor.id }, { teacherId: null }] },
    });
    assert.deepEqual((args.select!.enrollments as Prisma.Student$enrollmentsArgs).where, roster);
});

test('a mark receipt can only be replayed by its owner after reauthorization', async t => {
    const db = fixture({ priorScore: 8.5 });
    const member = mockPrismaDelegate(t, prisma.admin, 'findFirst', db.tx.admin.findFirst);
    mockPrismaDelegate(t, prisma.test, 'findFirst', db.tx.test.findFirst);
    mockPrismaDelegate(t, prisma.student, 'findFirst', db.tx.student.findFirst);
    let owner = actor.id;
    let requestHash: string;
    const store = {
        async create({ data }: { data: { result: { requestHash: string } } }) {
            requestHash = data.result.requestHash;
            throw { code: 'P2002' };
        },
        async findUnique() {
            return { action: 'OFFLINE_UPSERT_MARK', result: { status: 'COMPLETED', actorId: owner, requestHash, responseStatus: 200, response: { id: 'mark-a' } } };
        },
        updateMany: async () => assert.fail('Replay must not write'),
        update: async () => assert.fail('Replay must not write'),
        delete: async () => assert.fail('Replay must not write'),
    };
    const middleware = teacherMutationIdempotency('UPSERT_MARK', store, authorizeMarkReplay);
    const req = { user: actor, body: input, method: 'POST', path: '/marks', header: () => 'offline-key' } as unknown as Request;
    const replay = async () => {
        const { res, result } = response();
        await middleware(req, res, error => assert.fail(String(error)));
        return result();
    };
    assert.equal((await replay()).headers.get('Idempotency-Replayed'), 'true');

    member.mock.mockImplementationOnce(async () => null);
    const revoked = await replay();
    assert.equal(revoked.status, 403);
    assert.equal(revoked.headers.has('Idempotency-Replayed'), false);

    owner = 'teacher-b';
    assert.equal((await replay()).status, 409);
});
