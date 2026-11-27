import { createHash } from 'node:crypto';
import { z } from 'zod';

export const deliveryId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const utcMilliseconds = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/).refine(value => {
    const instant = new Date(value);
    return Number.isFinite(instant.getTime()) && instant.toISOString() === value;
});
const schedule = z.object({
    durationMinutes: z.number().int().min(1).max(180),
    opensAt: utcMilliseconds.nullable(),
    closesAt: utcMilliseconds,
}).strict().refine(value => value.opensAt === null || value.opensAt < value.closesAt);
const option = z.object({ id: deliveryId, label: z.string().min(1).max(4_000) }).strict();
const visual = z.object({ id: deliveryId, revision: deliveryId, sha256: digest,
    metadataSha256: digest, alt: z.string().max(500) }).strict();
const question = z.object({
    id: deliveryId, revision: deliveryId, revisionSha256: digest, variant: deliveryId, variantSha256: digest,
    prompt: z.string().min(1).max(12_000), markUnits: z.number().int().min(1).max(1_000_000),
    response: z.enum(['single', 'multiple', 'text']), options: z.array(option).max(32),
    visuals: z.array(visual).max(8), grading: z.object({ revision: deliveryId, sha256: digest, responseSchemaSha256: digest }).strict(),
}).strict().refine(item => (item.response === 'text' ? !item.options.length : item.options.length >= 2) &&
    (item.variant !== item.revision || item.variantSha256 === item.revisionSha256));
const form = z.object({ id: deliveryId, questions: z.array(question).min(1).max(200) }).strict();
const manifest = z.object({ version: z.literal(1), instituteId: deliveryId, quizId: deliveryId,
    publicationVersion: z.number().int().positive(), sourceDraftVersion: z.number().int().positive(),
    title: z.string().min(1).max(300), pointScale: z.number().int().min(1).max(100_000),
    totalMarkUnits: z.number().int().min(1).max(200_000_000), forms: z.array(form).min(1).max(32),
    // Existing rehearsal publications remain readable by their original digest.
    schedule: schedule.optional(),
}).strict();

export type PublishedManifest = z.infer<typeof manifest>;
export type DeliveredForm = z.infer<typeof form>;
export type VisualPin = z.infer<typeof visual>;
export type PublicationBinding = Pick<PublishedManifest, 'instituteId' | 'quizId' | 'publicationVersion' | 'sourceDraftVersion'>;

export class DeliveryError extends Error {
    constructor(readonly status: number, readonly code: string) { super(code); }
}

export const missingContent = () => new DeliveryError(409, 'ATTEMPT_CONTENT_UNAVAILABLE');
export const unavailable = () => new DeliveryError(404, 'ATTEMPT_UNAVAILABLE');

export function sha256(value: string): string {
    return createHash('sha256').update(value).digest('hex');
}

// The typed manifest is PostgreSQL JSONB and contains safe integers and strings.
// Sort keys by UTF-16 code units and preserve array order, per RFC 8785.
function canonical(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    if (value && typeof value === 'object') {
        const object = value as Record<string, unknown>;
        return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${canonical(object[key])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

export function jsonSha(value: unknown): string {
    return sha256(canonical(value));
}

export function manifestDigest(value: unknown): string {
    return sha256(`mathlogs-assessment-publication-v1\n${canonical(value)}`);
}

export function sealedManifest(value: unknown, sha: string, binding: PublicationBinding): PublishedManifest {
    const parsed = manifest.safeParse(value);
    if (!parsed.success || manifestDigest(value) !== sha ||
        parsed.data.quizId !== binding.quizId || parsed.data.instituteId !== binding.instituteId ||
        parsed.data.publicationVersion !== binding.publicationVersion || parsed.data.sourceDraftVersion !== binding.sourceDraftVersion ||
        new Set(parsed.data.forms.map(item => item.id)).size !== parsed.data.forms.length ||
        parsed.data.forms.some(item => item.questions.reduce((total, q) => total + q.markUnits, 0) !== parsed.data.totalMarkUnits ||
            new Set(item.questions.map(q => q.id)).size !== item.questions.length ||
            item.questions.some(q => new Set(q.options.map(o => o.id)).size !== q.options.length ||
                new Set(q.visuals.map(v => v.id)).size !== q.visuals.length))) throw missingContent();
    return parsed.data;
}

export function admissionSchedule(publication: PublishedManifest) {
    if (!publication.schedule) throw missingContent();
    const { durationMinutes, opensAt, closesAt } = publication.schedule;
    return { durationMinutes, opensAt: opensAt === null ? null : new Date(opensAt), closesAt: new Date(closesAt) };
}

export function publicQuestions(form: DeliveredForm, scale: number) {
    return form.questions.map(q => ({
        id: q.id, questionText: q.prompt, marks: q.markUnits / scale, responseKind: q.response,
        options: q.options.map(o => o.label), optionIds: q.options.map(o => o.id),
        allowMultiple: q.response === 'multiple', visuals: q.visuals.map(v => ({ id: v.id, alt: v.alt })),
    }));
}

const answerValue = z.union([z.string().max(4_000), z.array(deliveryId).max(32)]);
export const answerMap = z.record(deliveryId, answerValue);

export function checkedAnswers(form: DeliveredForm, answers: z.infer<typeof answerMap>) {
    const questions = new Map(form.questions.map(q => [q.id, q]));
    for (const [id, value] of Object.entries(answers)) {
        const item = questions.get(id);
        const selected = typeof value === 'string' ? [value] : value;
        if (!item || (item.response === 'text' && typeof value !== 'string') ||
            (item.response === 'single' && typeof value !== 'string') ||
            (item.response === 'multiple' && (!Array.isArray(value) || new Set(value).size !== value.length)) ||
            (item.response !== 'text' && selected.some(option => !item.options.some(o => o.id === option)))) {
            throw new DeliveryError(400, 'INVALID_ATTEMPT_ANSWERS');
        }
    }
    return answers;
}

export function pinnedDeadline(start: Date, minutes: number, scheduledClose: Date): Date {
    const cutoff = Math.min(start.getTime() + minutes * 60_000, scheduledClose.getTime());
    if (!Number.isFinite(cutoff) || minutes <= 0 || cutoff <= start.getTime()) {
        throw new DeliveryError(409, 'ATTEMPT_DEADLINE_ELAPSED');
    }
    return new Date(cutoff);
}

// The legacy JSON field carries only a constant discriminator. It never carries a new form.
export const PINNED_DELIVERY_MARKER = { assessmentDelivery: 1 } as const;
export const assessmentDeliveryEnabled = () => process.env.ASSESSMENT_DELIVERY_ENABLED === 'true';
export const assessmentDeliveryAdmissionEnabled = () => assessmentDeliveryEnabled() &&
    process.env.ASSESSMENT_DELIVERY_ADMISSION_ENABLED === 'true';
export const MAX_QUIZ_INTEGRITY_WARNINGS = 5;
export function isPinnedDelivery(value: unknown): boolean {
    return !!value && typeof value === 'object' && !Array.isArray(value) &&
        (value as Record<string, unknown>).assessmentDelivery === 1;
}
