import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { displaySource, fixtureEnabled, managedVideoFilter } from '../youtube/videoPolicy';
import { prisma } from '../../prisma';
import { type Teacher } from './access';
import {
    contentHash, type ResourceInput, type RevisionInput, type contextInput, type publishInput,
    LibraryError, nestedLocation, normalizedKey,
} from './contract';
import { learningSegments, processLearningFile, textPages, type ProcessingResult } from './processing';
import type { LearningStorage } from './storage';
import type { z } from 'zod';

const day = 86_400_000;
const defaultQuota = 128 * 1024 * 1024;
const manageWhere = (actor: Teacher, id: string) => ({
    id, instituteId: actor.instituteId, withdrawnAt: null, retentionUntil: { gt: new Date() },
    ...(!actor.admin ? { uploaderId: actor.id } : {}),
});

export async function serializable<T>(db: typeof prisma, work: (tx: Prisma.TransactionClient) => Promise<T>) {
    for (let attempt = 0; ; attempt++) {
        try { return await db.$transaction(work, { isolationLevel: 'Serializable' }); }
        catch (error) {
            if ((error as { code?: string })?.code !== 'P2034' || attempt >= 2) throw error;
        }
    }
}

function activity(tx: Prisma.TransactionClient, actor: Teacher, id: string, action: string) {
    return tx.systemLog.create({ data: { instituteId: actor.instituteId, entityId: id, action, details: { actorId: actor.id } } });
}

async function requireCurrentWriter(tx: Prisma.TransactionClient, actor: Teacher) {
    const member = await tx.admin.findFirst({
        where: { id: actor.id, instituteId: actor.instituteId, role: actor.admin ? 'INSTITUTE_ADMIN' : 'TEACHER',
            institute: { status: 'ACTIVE' } },
        select: { id: true },
    });
    if (!member) throw new LibraryError(403, 'Your library permissions changed. Refresh before retrying.');
}

export async function createContext(actor: Teacher, values: z.infer<typeof contextInput>, db = prisma) {
    const identity = contentHash(JSON.stringify([values.board, values.grade, values.academicYear, values.subject, values.textbook, values.edition].map(normalizedKey)));
    return serializable(db, async tx => {
        await requireCurrentWriter(tx, actor);
        return tx.syllabusContext.upsert({
            where: { instituteId_identity: { instituteId: actor.instituteId, identity } }, update: {},
            create: { ...values, instituteId: actor.instituteId, identity },
            select: contextFields,
        });
    });
}

export const contextFields = { id: true, board: true, grade: true, academicYear: true, subject: true, textbook: true, edition: true } as const;

export async function libraryOptions(actor: Teacher, db = prisma) {
    const instituteId = actor.instituteId;
    const [contexts, batches, quota] = await Promise.all([
        db.syllabusContext.findMany({ where: { instituteId }, select: contextFields, orderBy: [{ grade: 'asc' }, { subject: 'asc' }], take: 500 }),
        db.batch.findMany({ where: { instituteId, ...(!actor.admin ? { teacherId: actor.id } : {}) },
            select: { id: true, name: true }, orderBy: { name: 'asc' }, take: 500 }),
        db.learningAsset.aggregate({ where: { instituteId }, _sum: { bytes: true } }),
    ]);
    return { contexts, batches, canPublishInstitute: actor.admin, usedBytes: quota._sum.bytes ?? 0, quotaBytes: quotaLimit() };
}

function quotaLimit() {
    const limit = Number(process.env.LEARNING_QUOTA_BYTES ?? defaultQuota);
    return Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 2_000_000_000) : defaultQuota;
}

function validateSource(kind: ResourceInput['kind'], revision: RevisionInput, hasFile: boolean) {
    if (hasFile !== ['PDF', 'IMAGE', 'TEXT'].includes(kind)) throw new LibraryError(422, 'Select a matching source file.');
    const inline = ['NOTE', 'TRANSCRIPT', 'ANNOTATION'].includes(kind);
    if (inline !== Boolean(revision.body)) throw new LibraryError(422, 'Provide text only for notes, transcripts or annotations.');
    const video = ['VIDEO', 'TRANSCRIPT', 'ANNOTATION'].includes(kind);
    if (video !== Boolean(revision.videoPlatformId || revision.managedVideoId)) throw new LibraryError(422, 'Provide the video ID for a video resource.');
    if (kind === 'ANNOTATION' && revision.startSeconds == null) throw new LibraryError(422, 'An annotation requires a checked time range.');
    if ((kind === 'QUIZ_QUESTION') !== (revision.source === 'QUIZ_REFERENCE') ||
        (kind === 'VIDEO') !== (revision.source === 'TEACHER_REFERENCE')) {
        throw new LibraryError(422, 'The declared source does not match the resource.');
    }
    if (kind === 'QUIZ_QUESTION' && revision.publishable) throw new LibraryError(422, 'Quiz references are staff-only.');
}

function validateCueDuration(end: number | undefined | null, duration: number | null) {
    if (end != null && duration != null && end > duration) throw new LibraryError(422, 'The video cue exceeds the video duration.');
}

async function createRevision(
    tx: Prisma.TransactionClient, actor: Teacher, resourceId: string, number: number, input: RevisionInput,
    result: ProcessingResult, priorSegments?: Array<{ ordinal: number; page: number | null; text: string; needsReview: boolean }>,
) {
    const instituteId = actor.instituteId;
    const context = await tx.syllabusContext.findFirst({ where: { instituteId, id: input.contextId }, select: { id: true } });
    if (!context) throw new LibraryError(404, 'Syllabus context not found.');
    let videoId: string | undefined;
    if (input.managedVideoId) {
        const video = fixtureEnabled() ? await tx.learningVideo.findFirst({
            where: { id: input.managedVideoId, ...managedVideoFilter(instituteId, new Date()) },
            select: { id: true, durationSeconds: true },
        }) : null;
        if (!video) throw new LibraryError(404, 'Synchronized video is unavailable.');
        validateCueDuration(input.endSeconds, video.durationSeconds);
        videoId = video.id;
    }
    if (input.videoPlatformId) {
        const video = await tx.learningVideo.upsert({
            where: { instituteId_platformId_source: { instituteId, platformId: input.videoPlatformId, source: 'TEACHER_REFERENCE' } },
            update: {}, create: { instituteId, platformId: input.videoPlatformId, label: input.title }, select: { id: true, disabledAt: true },
        });
        if (video.disabledAt) throw new LibraryError(409, 'The video reference is disabled.');
        videoId = video.id;
    }
    const data = {
        title: input.title, description: input.description, inlineText: input.body ? textPages(input.body).pages[0].text : null,
        language: input.language, chapter: input.chapter,
        exercise: input.exercise, question: input.question, concept: input.concept, playlistLabel: input.playlistLabel, contextId: input.contextId,
        locationKey: JSON.stringify(nestedLocation(input)), authorId: actor.id, instituteId, resourceId, number,
        source: input.source, permissionRef: input.permissionRef, searchable: input.searchable, publishable: input.publishable,
        videoId, startSeconds: input.startSeconds, endSeconds: input.endSeconds,
        processing: result.state, warning: result.warning, metadata: result.metadata,
    };
    const revision = await tx.learningRevision.create({ data, select: { id: true, number: true, processing: true, warning: true } });
    const segments = priorSegments
        ? priorSegments.map(segment => ({ ...segment, text: input.searchable ? segment.text : '' }))
        : learningSegments(result, input.searchable);
    if (segments.length) {
        await tx.learningSegment.createMany({ data: segments.map(segment => ({ ...segment, instituteId, revisionId: revision.id })) });
    }
    return revision;
}

type Upload = { buffer: Buffer; mimetype: string };
const createAction = 'LEARNING_CREATE_V1';

export async function createResource(
    actor: Teacher, input: ResourceInput, key: string, file: Upload | undefined, storage: LearningStorage | undefined, db = prisma,
) {
    validateSource(input.kind, input.revision, Boolean(file));
    if ((input.kind === 'QUIZ_QUESTION') !== Boolean(input.quizId && input.quizQuestionId) ||
        (Boolean(input.quizId) !== Boolean(input.quizQuestionId))) throw new LibraryError(422, 'A quiz reference must identify the quiz and question.');
    if (file && !storage) throw new LibraryError(503, 'Private library storage is unavailable.');
    const instituteId = actor.instituteId;
    const sha256 = file ? contentHash(file.buffer) : undefined;
    const idempotencyKey = `learning-create:${actor.id}:${key}`;
    const hash = contentHash(JSON.stringify([input, sha256 ?? null, file?.mimetype]));
    const saved = await serializable(db, async tx => {
        await requireCurrentWriter(tx, actor);
        const prior = await tx.enrollmentAction.findUnique({ where: { instituteId_idempotencyKey: { instituteId, idempotencyKey } } });
        if (prior) {
            const receipt = prior.result as { hash?: string; id?: string };
            if (prior.action !== createAction || receipt.hash !== hash || !receipt.id) throw new LibraryError(409, 'The request key was already used.');
            const resource = await tx.learningResource.findFirst({ where: manageWhere(actor, receipt.id), select: { id: true, version: true } });
            if (!resource) throw new LibraryError(404, 'Resource not found.');
            return { ...resource, replay: true, asset: undefined };
        }
        if (input.kind === 'QUIZ_QUESTION') {
            const question = await tx.quizQuestion.findFirst({
                where: { id: input.quizQuestionId, quizId: input.quizId,
                    quiz: { instituteId, ...(!actor.admin ? { teacherId: actor.id } : {}) } },
                select: { id: true },
            });
            if (!question) throw new LibraryError(404, 'Quiz question not found.');
        }
        if (file) {
            const quota = await tx.learningAsset.aggregate({ where: { instituteId }, _sum: { bytes: true } });
            if ((quota._sum.bytes ?? 0) + file.buffer.length > quotaLimit()) throw new LibraryError(409, 'The library storage quota is full.');
        }
        const resource = await tx.learningResource.create({
            data: { instituteId, uploaderId: actor.id, kind: input.kind, quizId: input.quizId, quizQuestionId: input.quizQuestionId,
                retentionUntil: new Date(Date.now() + input.retentionDays * day) },
            select: { id: true, version: true },
        });
        const result = file ? { state: 'PENDING', metadata: {}, pages: [] } as const
            : textPages(input.revision.body ?? '');
        const initial: ProcessingResult = { ...result, pages: [...result.pages] };
        await createRevision(tx, actor, resource.id, 1, input.revision, initial);
        const asset = file && sha256
            ? await tx.learningAsset.create({ data: { instituteId, resourceId: resource.id, sha256, bytes: file.buffer.length,
                mime: file.mimetype, objectKey: `learning/${contentHash(instituteId).slice(0, 24)}/${randomUUID()}` } }) : undefined;
        await tx.enrollmentAction.create({ data: { instituteId, idempotencyKey, action: createAction, result: { hash, id: resource.id } } });
        await activity(tx, actor, resource.id, 'LEARNING_RESOURCE_CREATED');
        return { ...resource, asset, replay: false };
    });
    if (!file || !saved.asset || !storage) return { id: saved.id, version: saved.version, replay: saved.replay };
    let stored = false;
    let result: ProcessingResult;
    try {
        result = await processLearningFile(input.kind as 'PDF' | 'IMAGE' | 'TEXT', file.buffer, file.mimetype, input.revision.searchable);
        if (result.state !== 'FAILED') {
            await storage.put(saved.asset.objectKey, file.buffer, file.mimetype);
            stored = true;
        }
    } catch (error) {
        const warning = error instanceof LibraryError ? error.message : 'The private upload failed.';
        result = { state: 'FAILED', warning, metadata: {}, pages: [] };
    }
    await serializable(db, async tx => {
        const visible = await tx.learningResource.findFirst({ where: manageWhere(actor, saved.id), select: { id: true } });
        const accepted = Boolean(visible && stored);
        await tx.learningAsset.updateMany({ where: { id: saved.asset!.id, instituteId, state: 'RESERVED' },
            data: { state: accepted ? 'STORED' : 'DELETING' } });
        if (!visible) return;
        const revision = await tx.learningRevision.update({
            where: { instituteId_resourceId_number: { instituteId, resourceId: saved.id, number: 1 } },
            data: { processing: result.state, warning: result.warning, metadata: result.metadata },
            select: { id: true },
        });
        const segments = learningSegments(result, input.revision.searchable);
        if (segments.length) await tx.learningSegment.createMany({
            data: segments.map(segment => ({ ...segment, instituteId, revisionId: revision.id })),
        });
    });
    if (!stored) await purgeResourceAsset(db, storage, instituteId, saved.id).catch(() => undefined);
    return { id: saved.id, version: saved.version, replay: false };
}

async function claimVersion(tx: Prisma.TransactionClient, actor: Teacher, id: string, version: number) {
    await requireCurrentWriter(tx, actor);
    const resource = await tx.learningResource.findFirst({ where: manageWhere(actor, id) });
    if (!resource) throw new LibraryError(404, 'Resource not found.');
    const changed = await tx.learningResource.updateMany({ where: { ...manageWhere(actor, id), version }, data: { version: { increment: 1 } } });
    if (!changed.count) throw new LibraryError(409, 'The resource changed. Refresh and try again.');
    return resource;
}

export async function editResource(actor: Teacher, id: string, version: number, input: RevisionInput, db = prisma) {
    return serializable(db, async tx => {
        const resource = await claimVersion(tx, actor, id, version);
        const isFile = ['PDF', 'IMAGE', 'TEXT'].includes(resource.kind);
        validateSource(resource.kind, input, isFile);
        const previous = await tx.learningRevision.findUniqueOrThrow({
            where: { instituteId_resourceId_number: { instituteId: actor.instituteId, resourceId: id, number: resource.currentRevision } },
            include: { segments: { select: { ordinal: true, page: true, text: true, needsReview: true } } },
        });
        if (previous.processing === 'PENDING') throw new LibraryError(409, 'Wait for processing before editing.');
        if (isFile && !previous.searchable && input.searchable) {
            throw new LibraryError(422, 'Re-upload the file with permission to index its text.');
        }
        const number = resource.currentRevision + 1;
        const result: ProcessingResult = isFile ? { state: previous.processing, warning: previous.warning ?? undefined,
            metadata: previous.metadata as Prisma.InputJsonObject, pages: [] } : textPages(input.body ?? '');
        const revision = await createRevision(tx, actor, id, number, input, result, isFile ? previous.segments : undefined);
        // If rights are withdrawn, immediately remove the prior student audience.
        const revoke = !input.publishable || (!input.searchable && previous.searchable) ||
            input.permissionRef !== previous.permissionRef || input.source !== previous.source;
        await tx.learningResource.update({ where: { id }, data: {
            currentRevision: number, ...(revoke ? { publishedRevision: null, audience: 'STAFF' } : {}),
        } });
        if (revoke) await tx.learningResourceGrant.deleteMany({ where: { instituteId: actor.instituteId, resourceId: id } });
        await activity(tx, actor, id, 'LEARNING_RESOURCE_REVISED');
        return { id, version: version + 1, revision };
    });
}

export async function publishResource(actor: Teacher, id: string, version: number, input: z.infer<typeof publishInput>, db = prisma) {
    return serializable(db, async tx => {
        const resource = await claimVersion(tx, actor, id, version);
        const instituteId = actor.instituteId;
        const revision = await tx.learningRevision.findUniqueOrThrow({
            where: { instituteId_resourceId_number: { instituteId, resourceId: id, number: resource.currentRevision } },
            include: { video: { select: { id: true, disabledAt: true, source: true, durationSeconds: true } } },
        });
        if (input.audience !== 'STAFF') {
            if (input.audience === 'INSTITUTE' && !actor.admin) throw new LibraryError(403, 'Only institute administrators can publish institute-wide.');
            if (revision.video?.source === displaySource) {
                const video = fixtureEnabled() ? await tx.learningVideo.findFirst({
                    where: { id: revision.video.id, ...managedVideoFilter(instituteId, new Date()) }, select: { durationSeconds: true },
                }) : null;
                if (!video) throw new LibraryError(422, 'The synchronized video is unavailable.');
                validateCueDuration(revision.endSeconds, video.durationSeconds);
            }
            if (!input.reviewed || !revision.publishable || !['READY', 'REVIEW'].includes(revision.processing) ||
                resource.kind === 'QUIZ_QUESTION' || (revision.video && (revision.video.disabledAt || !['TEACHER_REFERENCE', displaySource].includes(revision.video.source)))) {
                throw new LibraryError(422, 'Confirm the revision, processing status and student distribution rights.');
            }
        }
        if (input.batchIds.length) {
            const count = await tx.batch.count({ where: { instituteId, id: { in: input.batchIds }, ...(!actor.admin ? { teacherId: actor.id } : {}) } });
            if (count !== input.batchIds.length) throw new LibraryError(404, 'Batch not found.');
        }
        await tx.learningResourceGrant.deleteMany({ where: { instituteId, resourceId: id } });
        if (input.batchIds.length) await tx.learningResourceGrant.createMany({ data: input.batchIds.map(batchId => ({ instituteId, resourceId: id, batchId })) });
        await tx.learningResource.update({ where: { id }, data: {
            audience: input.audience, publishedRevision: input.audience === 'STAFF' ? null : revision.number,
        } });
        await activity(tx, actor, id, input.audience === 'STAFF' ? 'LEARNING_RESOURCE_UNPUBLISHED' : 'LEARNING_RESOURCE_PUBLISHED');
        return { id, version: version + 1 };
    });
}

export async function withdrawResource(actor: Teacher, id: string, version: number, db = prisma) {
    return serializable(db, async tx => {
        await claimVersion(tx, actor, id, version);
        await tx.learningResource.update({ where: { id }, data: {
            withdrawnAt: new Date(), publishedRevision: null, audience: 'STAFF', quizId: null, quizQuestionId: null,
        } });
        await tx.learningResourceGrant.deleteMany({ where: { instituteId: actor.instituteId, resourceId: id } });
        await tx.learningRevision.deleteMany({ where: { instituteId: actor.instituteId, resourceId: id } });
        await tx.learningAsset.updateMany({ where: { instituteId: actor.instituteId, resourceId: id, state: 'STORED' }, data: { state: 'DELETING' } });
        await activity(tx, actor, id, 'LEARNING_RESOURCE_WITHDRAWN');
    });
}

export async function purgeResourceAsset(db: typeof prisma, storage: LearningStorage, instituteId: string, resourceId: string) {
    const asset = await db.learningAsset.findFirst({ where: { instituteId, resourceId, state: 'DELETING' } });
    if (!asset) return false;
    await storage.delete(asset.objectKey);
    await db.$transaction(async tx => {
        await tx.learningAsset.deleteMany({ where: { id: asset.id, instituteId, state: 'DELETING' } });
        await tx.learningStorageDeletion.deleteMany({ where: { objectKey: asset.objectKey } });
    });
    return true;
}
