import { createHash } from 'node:crypto';
import { z } from 'zod';

export class LibraryError extends Error {
    constructor(readonly status: number, message: string) { super(message); }
}

export function normalizedKey(label: string) {
    return label.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

const short = z.string().trim().min(1).max(100);
const optional = z.string().trim().max(100).default('');
export const contextInput = z.object({
    board: short, grade: short, academicYear: short, subject: short, textbook: short, edition: short,
}).strict();
export const revisionInput = z.object({
    contextId: z.uuid(), title: z.string().trim().min(1).max(160), description: z.string().trim().max(2000).default(''),
    language: z.string().trim().regex(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/).default('en'),
    chapter: optional, exercise: optional, question: optional, concept: optional, playlistLabel: optional,
    source: z.enum(['INSTITUTE_CREATED', 'LICENSED', 'QUIZ_REFERENCE', 'TEACHER_REFERENCE']),
    permissionRef: z.string().trim().min(3).max(300),
    searchable: z.boolean(), publishable: z.boolean(),
    body: z.string().trim().min(1).max(24_000).optional(),
    videoPlatformId: z.string().regex(/^[A-Za-z0-9_-]{11}$/).optional(),
    managedVideoId: z.uuid().optional(),
    checkedTiming: z.boolean().optional(),
    startSeconds: z.number().int().min(0).max(172_800).optional(),
    endSeconds: z.number().int().min(1).max(172_800).optional(),
}).strict().superRefine((value, ctx) => {
    if ((value.exercise && !value.chapter) || (value.question && !value.exercise)) {
        ctx.addIssue({ code: 'custom', message: 'An exact exercise requires a chapter and a question requires an exercise.' });
    }
    if (value.managedVideoId && value.videoPlatformId) {
        ctx.addIssue({ code: 'custom', message: 'Choose a synchronized video or enter a video ID.' });
    }
    if (value.startSeconds != null || value.endSeconds != null) {
        if ((!value.videoPlatformId && !value.managedVideoId) || value.startSeconds == null || value.endSeconds == null || value.endSeconds <= value.startSeconds) {
            ctx.addIssue({ code: 'custom', message: 'A video cue requires a valid start and end.' });
        }
        if (value.managedVideoId && !value.checkedTiming) ctx.addIssue({ code: 'custom', message: 'Confirm the video cue before saving.' });
    }
});
const kinds = ['PDF', 'IMAGE', 'TEXT', 'NOTE', 'QUIZ_QUESTION', 'VIDEO', 'TRANSCRIPT', 'ANNOTATION'] as const;
export const resourceInput = z.object({
    kind: z.enum(kinds), revision: revisionInput, retentionDays: z.number().int().min(1).max(3650).default(365),
    quizId: z.uuid().optional(), quizQuestionId: z.uuid().optional(),
}).strict();
export const publishInput = z.object({
    audience: z.enum(['STAFF', 'BATCH', 'INSTITUTE']),
    batchIds: z.array(z.uuid()).max(50),
    reviewed: z.boolean(),
}).strict().refine(value => (value.audience === 'BATCH') === (value.batchIds.length > 0) &&
    new Set(value.batchIds).size === value.batchIds.length, 'Select only the authorized batches for this audience.');

export const searchInput = z.object({
    q: z.string().trim().max(200).default(''), contextId: z.uuid().optional(), grade: short.optional(), subject: short.optional(),
    chapter: short.optional(), exercise: short.optional(), question: short.optional(), concept: short.optional(),
    playlist: short.optional(), language: short.optional(), kind: z.enum(kinds).optional(), limit: z.coerce.number().int().min(1).max(50).default(20),
    cursor: z.string().max(2048).optional(),
}).strict().refine(value => (!value.exercise || (value.contextId && value.chapter)) && (!value.question || value.exercise),
    'Use a syllabus context and chapter for exact exercise matching.');

export type ResourceInput = z.infer<typeof resourceInput>;
export type RevisionInput = z.infer<typeof revisionInput>;
export type SearchInput = z.infer<typeof searchInput>;

export function nestedLocation(value: { chapter?: string; exercise?: string; question?: string }) {
    return [value.chapter, value.exercise, value.question].map(item => item ? normalizedKey(item) : '');
}

export function contentHash(data: string | Buffer) {
    return createHash('sha256').update(data).digest('hex');
}
