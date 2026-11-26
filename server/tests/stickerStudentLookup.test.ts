import test from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/prisma';
import { getStudentByHumanId } from '../src/controllers/testController';

const enrollment = (id: string, className: string, teacherId: string | null = 'teacher', instituteId = 'institute') => ({
    status: 'ACTIVE', instituteId, batchId: id, batch: { id, className, teacherId, name: id, instituteId },
});

test('sticker lookup selects an eligible enrollment and preserves institute and teacher boundaries', async t => {
    const studentFind = prisma.student.findFirst;
    const testFind = prisma.test.findFirst;
    const adminFind = prisma.admin.findFirst;
    let memberRole: string | undefined = 'TEACHER';
    let student: any;
    let selectedTest: any;
    let studentQuery: any;
    let testQuery: any;
    (prisma.student.findFirst as any) = async (query: any) => {
        studentQuery = query;
        const roster = query.include.enrollments.where;
        return {
            ...student,
            enrollments: student.enrollments.filter((item: ReturnType<typeof enrollment>) =>
                item.status === roster.status && item.instituteId === roster.instituteId &&
                item.batch.instituteId === roster.batch.instituteId &&
                (!roster.batch.OR || roster.batch.OR.some((owner: { teacherId: string | null }) => owner.teacherId === item.batch.teacherId))),
            marks: student.marks ?? [],
        };
    };
    (prisma.test.findFirst as any) = async (query: any) => { testQuery = query; return selectedTest; };
    (prisma.admin.findFirst as any) = async () => memberRole ? { role: memberRole } : null;
    const lookup = async (testId: string | undefined = 'test', role = 'TEACHER') => {
        let status = 200, body: any;
        await getStudentByHumanId({ params: { humanId: ' DEMO-SCAN-001 ' }, query: { testId },
            user: { id: 'teacher', instituteId: 'institute', role } } as any,
        { status(value: number) { status = value; return this; }, json(value: any) { body = value; } } as any);
        return { status, body };
    };
    try {
        await t.test('uses the matching batch even when it is the second enrollment', async () => {
            student = { enrollments: [enrollment('old', '9'), enrollment('target', '10')], marks: [] };
            selectedTest = { batchId: 'target', className: '10', batches: [{ id: 'target' }] };
            const result = await lookup();
            assert.equal(result.status, 200);
            assert.equal(result.body.batch.id, 'target');
            assert.equal(result.body.testEligible, true);
            assert.deepEqual(studentQuery.where, {
                humanId: 'DEMO-SCAN-001', instituteId: 'institute', institute: { admins: { some: { id: 'teacher' } } },
            });
            assert.deepEqual(studentQuery.include.enrollments.where, {
                status: 'ACTIVE', instituteId: 'institute',
                batch: { instituteId: 'institute', OR: [{ teacherId: 'teacher' }, { teacherId: null }] },
            });
            assert.deepEqual(testQuery.where, {
                id: 'test', instituteId: 'institute', institute: { admins: { some: { id: 'teacher' } } },
                OR: [{ teacherId: 'teacher' }, { teacherId: null }],
            });
            assert.deepEqual(studentQuery.include.marks, { where: { test: testQuery.where } });
        });
        await t.test('accepts a linked batch from a different class in a shared test', async () => {
            student = { enrollments: [enrollment('shared', '9')] };
            selectedTest = { batchId: 'target', className: '10', batches: [{ id: 'target' }, { id: 'shared' }] };
            assert.equal((await lookup()).body.batch.id, 'shared');
        });
        await t.test('rejects another batch even when its class matches', async () => {
            student = { enrollments: [enrollment('unlinked', '10')] };
            assert.equal((await lookup()).status, 409);
        });
        await t.test('does not grant access via another teachers matching enrollment', async () => {
            student = { enrollments: [enrollment('old', '9'), enrollment('target', '10', 'other-teacher')] };
            assert.equal((await lookup()).status, 409);
            student = { enrollments: [enrollment('target', '10', 'other-teacher')] };
            assert.equal((await lookup()).status, 403);
        });
        await t.test('rejects a foreign batch link and permits an institute administrator to use a local batch', async () => {
            student = { enrollments: [enrollment('target', '10', null, 'foreign')] };
            assert.equal((await lookup()).status, 403);
            student = { enrollments: [enrollment('target', '10', 'another-teacher')] };
            assert.equal((await lookup('test', 'INSTITUTE_ADMIN')).status, 403);
            memberRole = 'INSTITUTE_ADMIN';
            assert.equal((await lookup('test', 'INSTITUTE_ADMIN')).status, 200);
            memberRole = 'TEACHER';
        });
        await t.test('returns an existing zero mark for historical correction after enrollment ends', async () => {
            student = { enrollments: [], marks: [{ score: 0 }] };
            const result = await lookup();
            assert.equal(result.status, 200);
            assert.equal(result.body.batch, null);
            assert.equal(result.body.testEligible, true);
            assert.equal(result.body.marks[0].score, 0);
        });
        await t.test('uses class matching for older tests without linked batches', async () => {
            student = { enrollments: [enrollment('old', '9'), enrollment('target', '10')] };
            selectedTest = { batchId: null, className: '10', batches: [] };
            assert.equal((await lookup()).body.batch.id, 'target');
        });
        await t.test('rejects a missing or inaccessible test', async () => {
            selectedTest = null;
            assert.equal((await lookup()).status, 404);
        });
        await t.test('rejects a stale caller with revoked institute membership', async () => {
            memberRole = undefined;
            assert.equal((await lookup()).status, 403);
            memberRole = 'TEACHER';
        });
        await t.test('keeps lookup without a test limited to accessible enrollments', async () => {
            student = { enrollments: [enrollment('hidden', '9', 'other'), enrollment('target', '10')] };
            let body: any;
            await getStudentByHumanId({ params: { humanId: 'DEMO-SCAN-001' }, query: {}, user: { id: 'teacher', instituteId: 'institute' } } as any,
                { status() { return this; }, json(value: any) { body = value; } } as any);
            assert.equal(body.batch.id, 'target');
            assert.equal(body.enrollments.length, 1);
            assert.equal(body.testEligible, false);
        });
    } finally {
        prisma.student.findFirst = studentFind;
        prisma.test.findFirst = testFind;
        prisma.admin.findFirst = adminFind;
    }
});
