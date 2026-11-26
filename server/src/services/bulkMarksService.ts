import { createHmac, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { prisma } from '../prisma';
import { getJwtSecret } from '../utils/env';
import { authorizeMarkWrite, MarkWriteError, markRosterWhere, markTestWhere, persistAuthorizedMark, type MarkActor } from './markWriteService';

const scopeSchema = z.object({
    actorId: z.string(), instituteId: z.string(), testId: z.string(), reviewId: z.uuid(), maxMarks: z.number(), examRevision: z.string(),
});
const snapshotSchema = scopeSchema.extend({
    studentId: z.string(), identity: z.string(), enrollmentIds: z.array(z.string()),
    mark: z.object({ id: z.string(), version: z.string() }).nullable(),
});

export const BULK_REGISTER_ROWS = 10;
const receiptAction = 'BULK_REGISTER_MARK';
const rosterLimit = 1000;

function signingKey() {
    return createHmac('sha256', getJwtSecret()).update('mathlogs:bulk-register:v1').digest();
}

function identityFingerprint(name: string, humanId: string | null) {
    return createHmac('sha256', signingKey()).update(JSON.stringify([name, humanId])).digest('hex');
}

function sign(payload: object, audience: string) {
    return jwt.sign(payload, signingKey(), { algorithm: 'HS256', audience, expiresIn: '30m' });
}

function verify<T extends z.ZodType>(token: string, audience: string, schema: T): z.infer<T> {
    try {
        return schema.parse(jwt.verify(token, signingKey(), { algorithms: ['HS256'], audience }));
    } catch {
        throw new MarkWriteError(409, 'Review expired or is invalid. Refresh the roster and review the marks again.');
    }
}

export async function authorizeBulkExam(tx: Prisma.TransactionClient, actor: MarkActor, testId: string) {
    if (!actor?.id || !actor.instituteId || actor.supportSessionId || actor.supportActorAdminId) {
        throw new MarkWriteError(403, 'Bulk marks are unavailable for this account.');
    }
    const member = await tx.admin.findFirst({
        where: { id: actor.id, instituteId: actor.instituteId }, select: { role: true },
    });
    if (!member || !['TEACHER', 'INSTITUTE_ADMIN'].includes(member.role)) {
        throw new MarkWriteError(403, 'Bulk marks are unavailable for this account.');
    }
    const test = await tx.test.findFirst({
        where: markTestWhere(actor, testId),
        select: { id: true, name: true, maxMarks: true, updatedAt: true, isQuiz: true, className: true, batchId: true, batches: { select: { id: true } } },
    });
    if (!test || test.isQuiz) throw new MarkWriteError(404, 'Exam not found');
    return { test, roster: markRosterWhere({ ...actor, role: member.role }, test) };
}

export function verifyBulkReview(actor: MarkActor, testId: string, token: string) {
    const scope = verify(token, 'mathlogs-bulk-review', scopeSchema);
    if (scope.actorId !== actor.id || scope.instituteId !== actor.instituteId || scope.testId !== testId) {
        throw new MarkWriteError(404, 'Review not found');
    }
    return scope;
}

type MarkVersion = { id: string; studentId: string; version: string };

async function markVersions(tx: Prisma.TransactionClient, testId: string, studentIds: string[]) {
    if (!studentIds.length) return [];
    // Called only for students returned by a tenant-scoped lookup in this transaction.
    return tx.$queryRaw<MarkVersion[]>`
        SELECT "id", "studentId", xmin::text AS "version" FROM "Mark"
        WHERE "testId" = ${testId} AND "studentId" IN (${Prisma.join(studentIds)})
    `;
}

export async function openBulkReview(actor: MarkActor, testId: string, client = prisma) {
    return client.$transaction(async tx => {
        const { test, roster } = await authorizeBulkExam(tx, actor, testId);
        const students = await tx.student.findMany({
            where: { instituteId: actor.instituteId, OR: [{ enrollments: { some: roster } }, { marks: { some: { testId } } }] },
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
            take: rosterLimit + 1,
            select: {
                id: true, name: true, humanId: true,
                enrollments: { where: roster, select: { id: true, batch: { select: { name: true } } } },
                marks: { where: { testId }, select: { score: true } },
            },
        });
        if (students.length > rosterLimit) throw new MarkWriteError(409, 'This exam roster exceeds the bulk review limit.');
        const versions = await markVersions(tx, testId, students.map(student => student.id));
        const byStudent = new Map(versions.map(({ studentId, ...version }) => [studentId, version]));
        const scope = { actorId: actor.id, instituteId: actor.instituteId, testId, reviewId: randomUUID(), maxMarks: test.maxMarks,
            examRevision: test.updatedAt.toISOString() };
        return {
            exam: { id: test.id, name: test.name, className: test.className, maxMarks: test.maxMarks },
            review: sign(scope, 'mathlogs-bulk-review'),
            roster: students.map(student => ({
                id: student.id, name: student.name, identifier: student.humanId,
                batches: student.enrollments.map(enrollment => enrollment.batch.name),
                priorScore: student.marks[0]?.score ?? null,
                snapshot: sign({
                    ...scope, studentId: student.id, enrollmentIds: student.enrollments.map(enrollment => enrollment.id).sort(),
                    identity: identityFingerprint(student.name, student.humanId),
                    mark: byStudent.get(student.id) ?? null,
                }, 'mathlogs-bulk-target'),
            })),
        };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

const importRow = z.object({
    row: z.number().int().min(1).max(BULK_REGISTER_ROWS),
    studentId: z.string().min(1).max(100),
    score: z.number().min(0),
    overwrite: z.boolean(),
    snapshot: z.string().min(1).max(16_384),
}).strict();

export const bulkCommitSchema = z.object({
    review: z.string().min(1).max(4096),
    confirmed: z.literal(true),
    rows: z.array(importRow).min(1).max(BULK_REGISTER_ROWS),
}).strict();

type Row = z.infer<typeof importRow>;
type Review = z.infer<typeof scopeSchema>;
type Outcome = { row: number; status: 'saved' | 'already_saved' | 'conflict' | 'failed'; message?: string };

function duplicateValues<T>(values: T[]): Set<T> {
    const seen = new Set<T>();
    const duplicates = new Set<T>();
    for (const value of values) {
        if (seen.has(value)) duplicates.add(value);
        seen.add(value);
    }
    return duplicates;
}

async function commitRow(actor: MarkActor, scope: Review, row: Row, client: typeof prisma, deadline: number): Promise<Outcome> {
    const target = verify(row.snapshot, 'mathlogs-bulk-target', snapshotSchema);
    if (target.reviewId !== scope.reviewId || target.studentId !== row.studentId || target.actorId !== actor.id ||
        target.testId !== scope.testId || target.instituteId !== actor.instituteId) {
        throw new MarkWriteError(409, 'Student selection does not match this review.');
    }
    const input = { testId: scope.testId, studentId: row.studentId, score: row.score };
    const studentKey = createHmac('sha256', signingKey()).update(row.studentId).digest('hex');
    const receiptKeys = [
        `bulk-register:${scope.reviewId}:row:${row.row}`,
        `bulk-register:${scope.reviewId}:student:${studentKey}`,
    ];
    const fingerprint = createHmac('sha256', signingKey()).update(JSON.stringify([row.row, row.studentId, row.score, row.overwrite])).digest('hex');
    for (let attempt = 0; attempt < 3; attempt++) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error('Bulk import deadline exceeded');
        try {
            return await client.$transaction(async tx => {
                await authorizeBulkExam(tx, actor, scope.testId);
                const context = await authorizeMarkWrite(tx, actor, input);
                const receipts = await tx.enrollmentAction.findMany({
                    where: { instituteId: actor.instituteId, idempotencyKey: { in: receiptKeys } },
                    select: { action: true, result: true },
                });
                if (receipts.length) {
                    const alreadySaved = receipts.length === receiptKeys.length && receipts.every(receipt => {
                        const result = z.object({ fingerprint: z.string() }).safeParse(receipt.result);
                        return receipt.action === receiptAction && result.success && result.data.fingerprint === fingerprint;
                    });
                    if (!alreadySaved) {
                        throw new MarkWriteError(409, 'This row or student was already saved. Refresh before making another change.');
                    }
                    return { row: row.row, status: 'already_saved' };
                }
                const [current] = await markVersions(tx, scope.testId, [row.studentId]);
                if ((current?.id ?? null) !== (target.mark?.id ?? null) ||
                    (current?.version ?? null) !== (target.mark?.version ?? null) ||
                    identityFingerprint(context.student.name, context.student.humanId) !== target.identity ||
                    JSON.stringify(context.student.enrollments.map(item => item.id).sort()) !== JSON.stringify(target.enrollmentIds) ||
                    context.test.updatedAt.toISOString() !== scope.examRevision ||
                    context.test.maxMarks !== scope.maxMarks) {
                    throw new MarkWriteError(409, 'The result, exam, or enrollment changed. Refresh and review this row.');
                }
                if (current && !row.overwrite) {
                    throw new MarkWriteError(409, 'Confirm the overwrite for this student.');
                }
                if (!current && row.overwrite) {
                    throw new MarkWriteError(409, 'There is no current mark to overwrite.');
                }
                await persistAuthorizedMark(tx, actor, input, context, { reviewId: scope.reviewId, row: row.row });
                await tx.enrollmentAction.createMany({
                    data: receiptKeys.map(idempotencyKey => ({
                        instituteId: actor.instituteId, idempotencyKey, action: receiptAction, result: { fingerprint },
                    })),
                });
                return { row: row.row, status: 'saved' };
            }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
                maxWait: Math.min(1500, remaining), timeout: Math.min(3000, remaining) });
        } catch (error) {
            if (!(error instanceof Prisma.PrismaClientKnownRequestError) || !['P2034', 'P2002'].includes(error.code)) throw error;
        }
    }
    throw new MarkWriteError(409, 'Marks changed concurrently. Refresh and review this row.');
}

export async function commitBulkReview(actor: MarkActor, testId: string, request: z.infer<typeof bulkCommitSchema>, client = prisma) {
    const deadline = Date.now() + 22_000;
    await authorizeBulkExam(client, actor, testId);
    const scope = verifyBulkReview(actor, testId, request.review);
    const repeatedRows = duplicateValues(request.rows.map(row => row.row));
    const repeatedStudents = duplicateValues(request.rows.map(row => row.studentId));
    const results: Outcome[] = [];
    for (const row of request.rows) {
        if (repeatedRows.has(row.row) || repeatedStudents.has(row.studentId)) {
            results.push({ row: row.row, status: 'conflict', message: 'Duplicate row or student in this import.' });
            continue;
        }
        try {
            results.push(await commitRow(actor, scope, row, client, deadline));
        } catch (error) {
            results.push(error instanceof MarkWriteError
                ? { row: row.row, status: 'conflict', message: error.message }
                : { row: row.row, status: 'failed', message: 'Could not save this row. Retry the same review.' });
        }
    }
    return { results };
}
