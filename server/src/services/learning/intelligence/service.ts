import { z } from 'zod';
import type { Student } from '../access';
import { LibraryError } from '../contract';
import { visibleContexts } from '../retrieval';
import { authorizedEvidenceStore, exactLocationKey, type EvidenceRow, type SearchScope } from './evidence';
import { normalizeQuery, understandEducationalQuery } from './query';

export const educationalSearchInput = z.object({
    query: z.string().trim().min(2).max(280).refine(value => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u.test(value), 'Search contains unsupported characters.'),
    contextId: z.uuid().optional(),
    location: z.object({ chapter: z.string().trim().min(1).max(100), exercise: z.string().trim().min(1).max(100) }).strict().optional(),
    limit: z.number().int().min(1).max(8).default(5),
}).strict().refine(value => !value.location || value.contextId, 'Choose a syllabus with the location.');

export type EducationalSearchInput = z.infer<typeof educationalSearchInput>;
type Syllabus = Awaited<ReturnType<typeof visibleContexts>>[number];
type Status = 'FOUND' | 'RELATED_ONLY' | 'AMBIGUOUS' | 'TIMESTAMP_UNAVAILABLE' | 'INSUFFICIENT_EVIDENCE' | 'NO_AUTHORIZED_RESOURCE';

function reference(row: EvidenceRow, context: Syllabus, related: boolean) {
    const timing = row.hasVideo && !related && row.startSeconds != null && row.endSeconds != null
        && Number.isSafeInteger(row.startSeconds) && Number.isSafeInteger(row.endSeconds)
        && row.startSeconds >= 0 && row.endSeconds > row.startSeconds && row.endSeconds <= 172_800
        ? { startSeconds: row.startSeconds, endSeconds: row.endSeconds, basis: 'TEACHER_CONFIRMED_CUE' as const }
        : undefined;
    const videoId = row.videoId && /^[A-Za-z0-9_-]{11}$/.test(row.videoId) ? row.videoId : undefined;
    return {
        id: row.id, revisionId: row.revisionId, title: row.title, kind: row.kind,
        context, chapter: row.chapter, exercise: row.exercise, question: row.question, concept: row.concept,
        evidence: { source: row.source, page: row.page ?? undefined, excerpt: row.excerpt ?? undefined },
        ...(row.hasVideo ? { media: { videoId, timing } } : {}),
    };
}

type Match = ReturnType<typeof reference>;
type Choice = { context: Syllabus; chapter: string; exercise: string };

function contextDimensions(contexts: Syllabus[], input: EducationalSearchInput, explicit: ReturnType<typeof understandEducationalQuery>['explicit']) {
    const constraints = ['subject', 'grade', 'board', 'textbook', 'edition'] as const;
    return contexts.filter(context => (!input.contextId || context.id === input.contextId)
        && constraints.every(key => !explicit[key] || normalizeQuery(context[key]) === explicit[key]));
}

const defaultStore = authorizedEvidenceStore();
const dependencies = { contexts: visibleContexts, ...defaultStore };

// Reads are student scoped before evidence is processed and rechecked before a result is returned.
export async function retrieveEducationalResources(
    reader: Student, input: EducationalSearchInput, store: typeof dependencies = dependencies,
    parsed = understandEducationalQuery(input.query),
) {
    if (!parsed.text) throw new LibraryError(422, 'Enter a search question.');
    const { language, intent, resourceType, explicit, inferred, conflicts, terms, expansionTerms, numbered } = parsed;
    const query = { language, intent, resourceType, explicit, inferred, conflicts };
    const reply = (status: Status, items: Match[] = [], choices: Choice[] = []) => ({ status, query, items, choices });
    if (conflicts.length) return reply('AMBIGUOUS');

    const contexts = contextDimensions(await store.contexts(reader), input, explicit);
    if (!contexts.length) return reply('NO_AUTHORIZED_RESOURCE');
    const contextById = new Map(contexts.map(ctx => [ctx.id, ctx]));
    const choice = input.location && { chapter: normalizeQuery(input.location.chapter), exercise: normalizeQuery(input.location.exercise) };
    if (choice && (!numbered || (explicit.chapter && explicit.chapter !== choice.chapter) || (explicit.exercise && explicit.exercise !== choice.exercise))) {
        throw new LibraryError(422, 'The selected location does not match the question.');
    }
    const dimensions = choice ? { ...explicit, ...choice } : explicit;
    const scope: SearchScope = { contextIds: contexts.map(ctx => ctx.id), dimensions, resourceType };
    const searchTerms = [...terms, ...expansionTerms];
    let exact = false;
    if (numbered) {
        const locations = await store.locations(reader, scope);
        const distinct = [...new Map(locations.map(location => [exactLocationKey(location), location])).values()];
        if (distinct.length > 1) {
            return reply('AMBIGUOUS', [], distinct.slice(0, 12).map(({ contextId, chapter, exercise }) =>
                ({ context: contextById.get(contextId)!, chapter, exercise })));
        }
        exact = distinct.length === 1;
        if (!exact && (choice || !searchTerms.length || !explicit.chapter)) return reply('NO_AUTHORIZED_RESOURCE');
    }

    const related = numbered && !exact;
    const browse = !numbered && searchTerms.length === 0 && Boolean(explicit.chapter || explicit.subject || explicit.grade || input.contextId);
    if (!exact && !browse && !searchTerms.length) return reply('INSUFFICIENT_EVIDENCE');
    const rows = await store.candidates(reader, { ...scope, related }, { terms: searchTerms, concept: inferred.concept, exact: exact || browse });
    if (!rows.length) return reply('NO_AUTHORIZED_RESOURCE');
    // The lexical score is a retrieval heuristic. It is not a probability.
    const strongEnough = exact || browse ? rows : rows.filter(row => row.strength >= 0.055);
    if (!strongEnough.length) return reply('INSUFFICIENT_EVIDENCE');
    const current = await store.confirm(reader, strongEnough);
    if (!current.length) return reply('NO_AUTHORIZED_RESOURCE');
    if (exact && new Set(current.map(exactLocationKey)).size > 1) return reply('AMBIGUOUS');

    const items = current.slice(0, input.limit).map(row => reference(row, contextById.get(row.contextId)!, related));
    if (related) return reply('RELATED_ONLY', items);
    if (numbered && items.some(item => item.media) && !items.some(item => item.media?.timing)) return reply('TIMESTAMP_UNAVAILABLE', items);
    return reply('FOUND', items);
}
