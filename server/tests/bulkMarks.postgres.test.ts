import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { commitBulkReview, openBulkReview } from '../src/services/bulkMarksService';
import { writeMark } from '../src/services/markWriteService';

const url = process.env.BULK_MARKS_TEST_DATABASE_URL;

test('bulk review and partial commit on isolated PostgreSQL with synthetic records', { skip: !url }, async t => {
    const parsed = new URL(url!);
    assert.equal(parsed.pathname, '/phase3a_fixture');
    assert.equal(parsed.hostname, 'localhost');
    assert.match(parsed.searchParams.get('host') ?? '', /^\/(private\/)?tmp\/.+\/socket$/);
    const db = new PrismaClient({ datasourceUrl: url });
    t.after(() => db.$disconnect());
    const run = randomUUID();
    const institute = await db.institute.create({ data: { name: `Fixture Alpha ${run}` } });
    const outsider = await db.institute.create({ data: { name: `Fixture Beta ${run}` } });
    const member = (instituteId: string) => db.admin.create({ data: { username: randomUUID(), instituteId, password: 'fixture-only', role: 'TEACHER' } });
    const teacher = await member(institute.id);
    const colleague = await member(institute.id);
    const foreignTeacher = await member(outsider.id);
    const actor = { id: teacher.id, instituteId: institute.id };
    const batch = await db.batch.create({ data: { name: 'Fixture batch', instituteId: institute.id, teacherId: teacher.id } });
    const exam = await db.test.create({ data: {
        name: 'Fixture exam', subject: 'Arithmetic', date: new Date(), maxMarks: 10, instituteId: institute.id,
        teacherId: teacher.id, batchId: batch.id,
    } });
    const createStudent = async (name: string, instituteId = institute.id, active = true) => {
        const student = await db.student.create({ data: { name, instituteId, parentName: 'Fictional', parentWhatsapp: randomUUID() } });
        if (active) await db.enrollment.create({ data: { studentId: student.id, instituteId, batchId: batch.id, startedAt: new Date() } });
        return student;
    };
    const first = await createStudent('Fixture One');
    const second = await createStudent('Fixture Two');
    const third = await createStudent('Fixture Three');
    const fourth = await createStudent('Fixture Four');
    const historical = await createStudent('Fixture Former', institute.id, false);
    const dropped = await createStudent('Fixture Dropped');
    const ineligible = await createStudent('Fixture Ineligible', institute.id, false);
    const foreign = await createStudent('Fixture Foreign', outsider.id, false);
    await db.mark.createMany({ data: [
        { studentId: historical.id, testId: exam.id, score: 0 },
        { studentId: third.id, testId: exam.id, score: 3 },
        { studentId: foreign.id, testId: exam.id, score: 9 },
    ] });
    const open = () => openBulkReview(actor, exam.id, db);
    type Review = Awaited<ReturnType<typeof open>>;
    const row = (review: Review, studentId: string, number: number, score: number, overwrite = false) => ({
        row: number, studentId, score, overwrite, snapshot: review.roster.find(student => student.id === studentId)!.snapshot,
    });
    const commit = (review: Review, rows: ReturnType<typeof row>[]) => commitBulkReview(actor, exam.id, { review: review.review, confirmed: true, rows }, db);
    const mark = (studentId: string) => db.mark.findUnique({ where: { studentId_testId: { studentId, testId: exam.id } } });

    await t.test('same-institute ownership is enforced and roster excludes foreign or ineligible students', async () => {
        await assert.rejects(openBulkReview({ id: foreignTeacher.id, instituteId: outsider.id }, exam.id, db), { status: 404 });
        await assert.rejects(openBulkReview({ id: colleague.id, instituteId: institute.id }, exam.id, db), { status: 404 });
        await assert.rejects(openBulkReview({ ...actor, supportSessionId: 'fixture-support' }, exam.id, db), { status: 403 });
        const review = await open();
        assert.ok(review.roster.some(student => student.id === historical.id && student.priorScore === 0));
        assert.ok(!review.roster.some(student => [foreign.id, ineligible.id].includes(student.id)));
        for (const studentId of [foreign.id, ineligible.id]) {
            const result = await commit(review, [{ ...row(review, first.id, 1, 2), studentId }]);
            assert.equal(result.results[0].status, 'conflict');
        }
    });

    await t.test('duplicate rows and students, excessive marks and missing overwrite approval do not write', async () => {
        const review = await open();
        const duplicate = await commit(review, [row(review, first.id, 1, 2), row(review, first.id, 2, 3)]);
        assert.deepEqual(duplicate.results.map(item => item.status), ['conflict', 'conflict']);
        const samePosition = await commit(review, [row(review, first.id, 1, 2), row(review, second.id, 1, 3)]);
        assert.deepEqual(samePosition.results.map(item => item.status), ['conflict', 'conflict']);
        const invalid = await commit(review, [row(review, first.id, 1, 20), row(review, third.id, 2, 6)]);
        assert.deepEqual(invalid.results.map(item => item.status), ['conflict', 'conflict']);
        assert.equal(await mark(first.id), null);
        assert.equal((await mark(third.id))?.score, 3);
    });

    await t.test('an eligible row saves with audit and durable replay while changed enrollment is rejected', async () => {
        const review = await open();
        await db.enrollment.updateMany({ where: { studentId: dropped.id }, data: { status: 'ENDED', endedAt: new Date() } });
        const submitted = [row(review, first.id, 1, 0), row(review, dropped.id, 2, 7), row(review, historical.id, 3, 5, true)];
        const result = await commit(review, submitted);
        assert.deepEqual(result.results.map(item => item.status), ['saved', 'conflict', 'saved']);
        assert.equal((await mark(first.id))?.score, 0);
        assert.equal((await mark(historical.id))?.score, 5);
        assert.equal(await mark(dropped.id), null);
        assert.equal(await db.systemLog.count({ where: { instituteId: institute.id, details: { path: ['source'], equals: 'bulk_register' } } }), 2);
        assert.equal((await commit(review, [submitted[0]])).results[0].status, 'already_saved');
        assert.equal((await commit(review, [{ ...submitted[0], score: 1 }])).results[0].status, 'conflict');
        assert.equal((await commit(review, [row(review, second.id, 1, 0)])).results[0].status, 'conflict');
        assert.equal((await commit(review, [{ ...submitted[0], row: 9 }])).results[0].status, 'conflict');
        assert.equal(await mark(second.id), null);
    });

    await t.test('a snapshot rejects absent-to-present or previous-score ABA changes', async () => {
        const review = await open();
        await writeMark(actor, { testId: exam.id, studentId: second.id, score: 4 }, db);
        for (const score of [7, 3]) await writeMark(actor, { testId: exam.id, studentId: third.id, score }, db);
        const result = await commit(review, [row(review, second.id, 1, 8), row(review, third.id, 2, 8, true)]);
        assert.deepEqual(result.results.map(item => item.status), ['conflict', 'conflict']);
        assert.equal((await mark(second.id))?.score, 4);
        assert.equal((await mark(third.id))?.score, 3);
    });

    await t.test('an edited identity or exam requires a new review', async () => {
        const review = await open();
        await db.student.update({ where: { id: fourth.id }, data: { name: 'Fixture Renamed' } });
        assert.equal((await commit(review, [row(review, fourth.id, 1, 8)])).results[0].status, 'conflict');
        const afterRename = await open();
        await db.test.update({ where: { id: exam.id }, data: { name: 'Fixture exam revised' } });
        assert.equal((await commit(afterRename, [row(afterRename, fourth.id, 1, 8)])).results[0].status, 'conflict');
        assert.equal(await mark(fourth.id), null);
    });

    await t.test('concurrent same-review retries yield one write and one replay', async () => {
        const review = await open();
        const selected = [row(review, fourth.id, 1, 4)];
        const results = await Promise.all([commit(review, selected), commit(review, selected)]);
        assert.deepEqual(results.map(result => result.results[0].status).sort(), ['already_saved', 'saved']);
        assert.equal((await mark(fourth.id))?.score, 4);
    });

    await t.test('a receipt failure rolls back the mark and audit without preventing a safe retry', async () => {
        const review = await open();
        const selected = [row(review, historical.id, 1, 10, true)];
        const client = new Proxy(db, {
            get(target, property, receiver) {
                if (property !== '$transaction') return Reflect.get(target, property, receiver);
                return <T,>(work: (tx: Prisma.TransactionClient) => Promise<T>, options: { isolationLevel: Prisma.TransactionIsolationLevel }) =>
                    target.$transaction(tx => work(new Proxy(tx, {
                        get(txTarget, key, txReceiver) {
                            if (key !== 'enrollmentAction') return Reflect.get(txTarget, key, txReceiver);
                            return { findMany: txTarget.enrollmentAction.findMany, createMany: async () => { throw new Error('Synthetic receipt write failure'); } };
                        },
                    })), options);
            },
        });
        const auditBefore = await db.systemLog.count({ where: { instituteId: institute.id } });
        const failed = await commitBulkReview(actor, exam.id, { review: review.review, confirmed: true, rows: selected }, client);
        assert.equal(failed.results[0].status, 'failed');
        assert.equal((await mark(historical.id))?.score, 5);
        assert.equal(await db.systemLog.count({ where: { instituteId: institute.id } }), auditBefore);
        assert.equal((await commit(review, selected)).results[0].status, 'saved');
    });
});
