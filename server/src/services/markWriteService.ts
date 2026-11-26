import { Prisma } from '@prisma/client';
import { prisma } from '../prisma';

export type MarkActor = { id: string; instituteId: string; role?: string; supportActorAdminId?: string; supportSessionId?: string };
export type MarkInput = { testId: string; studentId: string; score: number };
type TestRoster = { batchId: string | null; batches: Array<{ id: string }>; className: string | null };

export class MarkWriteError extends Error {
    constructor(readonly status: number, message: string) {
        super(message);
    }
}

export function examInstituteScope(actor: MarkActor) {
    return {
        instituteId: actor.instituteId,
        institute: { admins: { some: { id: actor.id } } },
    };
}

export function markTestAccess(actor: MarkActor) {
    return { ...examInstituteScope(actor), OR: [{ teacherId: actor.id }, { teacherId: null }] };
}

export function markTestWhere(actor: MarkActor, testId: string): Prisma.TestWhereUniqueInput {
    return { id: testId, ...markTestAccess(actor) };
}

export function markRosterWhere(actor: MarkActor, test: TestRoster): Prisma.EnrollmentWhereInput {
    const batchIds = [...test.batches.map(batch => batch.id), ...(test.batchId ? [test.batchId] : [])];
    return {
        instituteId: actor.instituteId,
        status: 'ACTIVE',
        ...(batchIds.length ? { batchId: { in: batchIds } } : {}),
        batch: {
            instituteId: actor.instituteId,
            ...(actor.role === 'INSTITUTE_ADMIN' ? {} : { OR: [{ teacherId: actor.id }, { teacherId: null }] }),
            ...(!batchIds.length && test.className ? { className: test.className } : {}),
        },
    };
}

/** Verify the target within the authenticated institute, including on a receipt replay. */
export async function authorizeMarkWrite(tx: Prisma.TransactionClient, actor: MarkActor | undefined, input: MarkInput) {
    if (!actor?.id) throw new MarkWriteError(401, 'Unauthorized');
    if (!actor.instituteId) throw new MarkWriteError(403, 'No institute assigned');

    // Confirm membership again for this write. General authentication can cache the account.
    const member = await tx.admin.findFirst({
        where: { id: actor.id, instituteId: actor.instituteId }, select: { role: true },
    });
    if (!member) throw new MarkWriteError(403, 'Unauthorized');

    const test = await tx.test.findFirst({
        where: markTestWhere(actor, input.testId), include: { batches: { select: { id: true } } },
    });
    if (!test) throw new MarkWriteError(404, 'Test not found');
    if (!Number.isFinite(input.score) || input.score < 0) throw new MarkWriteError(400, 'Score must be a finite non-negative number');
    if (input.score > test.maxMarks) throw new MarkWriteError(400, `Score (${input.score}) cannot exceed maximum marks (${test.maxMarks})`);

    const student = await tx.student.findFirst({
        where: { id: input.studentId, instituteId: actor.instituteId },
        select: {
            id: true, humanId: true, name: true,
            enrollments: {
                where: markRosterWhere({ ...actor, role: member.role }, test),
                select: { id: true, batchId: true, batch: { select: { name: true } } },
            },
            marks: { where: { testId: test.id }, select: { score: true }, take: 1 },
        },
    });
    if (!student) throw new MarkWriteError(404, 'Student not found');
    const { marks: [priorMark], ...studentDetails } = student;

    // Existing results remain correctable when the student leaves or changes batches.
    if (!priorMark && !student.enrollments.length) {
        throw new MarkWriteError(409, 'Student is not enrolled in a batch for this test. Select the correct test or student.');
    }
    return { test, student: studentDetails, priorMark };
}

export async function persistAuthorizedMark(
    tx: Prisma.TransactionClient, actor: MarkActor, input: MarkInput,
    context: Awaited<ReturnType<typeof authorizeMarkWrite>>, bulk?: { reviewId: string; row: number },
) {
    const mark = await tx.mark.upsert({
        where: { studentId_testId: { studentId: input.studentId, testId: input.testId } },
        update: { score: input.score },
        create: { studentId: input.studentId, testId: input.testId, score: input.score },
        include: { student: true, test: true },
    });
    await tx.systemLog.create({ data: {
        instituteId: actor.instituteId,
        action: context.priorMark ? 'MARK_CORRECTED' : 'MARK_RECORDED',
        entityId: mark.id,
        details: {
            actorId: actor.supportActorAdminId ?? actor.id,
            ...(actor.supportSessionId ? { supportSessionId: actor.supportSessionId } : {}),
            ...(bulk ? { source: 'bulk_register', reviewId: bulk.reviewId, row: bulk.row } : {}),
            testId: input.testId,
            studentId: input.studentId,
            previousScore: context.priorMark?.score ?? null,
            score: input.score,
        },
    } });
    return { ...context, mark };
}

export async function writeMark(actor: MarkActor, input: MarkInput, client = prisma) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await client.$transaction(async tx => {
                const context = await authorizeMarkWrite(tx, actor, input);
                return persistAuthorizedMark(tx, actor, input, context);
            }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        } catch (error) {
            if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2034') throw error;
            if (attempt === 2) throw new MarkWriteError(409, 'Marks changed concurrently. Retry the save.');
        }
    }
}
