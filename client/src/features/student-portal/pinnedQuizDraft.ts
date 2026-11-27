import type { QuizReauthentication } from './quizReauthentication';

export type DraftAnswers = Record<string, string | string[]>;
export type DraftOperation = { operationId: string; revision: number; generation: number };
export type DraftSave = DraftOperation & { answers: DraftAnswers };
export interface PinnedQuizDraft {
    version: 1;
    scope: QuizReauthentication;
    answers: DraftAnswers;
    revision: number;
    generation: number;
    origin: { revision: number; generation: number };
    pendingSave: DraftSave | null;
    pendingSubmit: DraftOperation | null;
    supersededOperations: DraftOperation[];
}

type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const counter = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const validAnswers = (value: unknown): value is DraftAnswers => record(value) && Object.values(value).every(answer =>
    typeof answer === 'string' || (Array.isArray(answer) && answer.every(item => typeof item === 'string')));
const operation = (value: unknown): value is DraftOperation => record(value) && typeof value.operationId === 'string' &&
    !!value.operationId && counter(value.revision) && counter(value.generation);
const cleanOperation = ({ operationId, revision, generation }: DraftOperation): DraftOperation => ({ operationId, revision, generation });
const cloneAnswers = (answers: DraftAnswers): DraftAnswers => Object.fromEntries(Object.entries(answers).map(([id, value]) =>
    [id, Array.isArray(value) ? [...value] : value]));

export function pinnedQuizDraftKey(scope: QuizReauthentication): string {
    return `pinned_quiz_draft_v1:${JSON.stringify([scope.instituteId, scope.learnerId, scope.quizId, scope.attemptId])}`;
}

export function sameDraftAnswers(left: DraftAnswers, right: DraftAnswers): boolean {
    const normalize = (value: DraftAnswers) => JSON.stringify(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
    return normalize(left) === normalize(right);
}

// Whitelist persisted fields: credentials and writer keys must never survive a mount.
function cleanDraft(draft: PinnedQuizDraft): PinnedQuizDraft {
    const { instituteId, learnerId, quizId, attemptId } = draft.scope;
    return {
        version: 1, scope: { instituteId, learnerId, quizId, attemptId }, answers: cloneAnswers(draft.answers),
        revision: draft.revision, generation: draft.generation,
        origin: { revision: draft.origin.revision, generation: draft.origin.generation },
        pendingSave: draft.pendingSave ? { ...cleanOperation(draft.pendingSave), answers: cloneAnswers(draft.pendingSave.answers) } : null,
        pendingSubmit: draft.pendingSubmit ? cleanOperation(draft.pendingSubmit) : null,
        supersededOperations: draft.supersededOperations.map(cleanOperation),
    };
}

export function readPinnedQuizDraft(scope: QuizReauthentication, storage?: DraftStorage): { draft: PinnedQuizDraft | null; unavailable: boolean } {
    try {
        const raw = (storage ?? window.sessionStorage).getItem(pinnedQuizDraftKey(scope));
        if (!raw) return { draft: null, unavailable: false };
        const value: unknown = JSON.parse(raw);
        if (!record(value) || value.version !== 1 || !record(value.scope) ||
            !Object.entries(scope).every(([key, expected]) => value.scope && (value.scope as Record<string, unknown>)[key] === expected) ||
            !validAnswers(value.answers) || !counter(value.revision) || !counter(value.generation) ||
            !record(value.origin) || !counter(value.origin.revision) || !counter(value.origin.generation) ||
            !(value.pendingSave === null || (operation(value.pendingSave) && validAnswers((value.pendingSave as DraftSave).answers))) ||
            !(value.pendingSubmit === null || operation(value.pendingSubmit)) ||
            !Array.isArray(value.supersededOperations) || !value.supersededOperations.every(operation)) {
            return { draft: null, unavailable: false };
        }
        return { draft: cleanDraft(value as unknown as PinnedQuizDraft), unavailable: false };
    } catch { return { draft: null, unavailable: true }; }
}

export function writePinnedQuizDraft(draft: PinnedQuizDraft, storage?: DraftStorage): boolean {
    try { (storage ?? window.sessionStorage).setItem(pinnedQuizDraftKey(draft.scope), JSON.stringify(cleanDraft(draft))); return true; }
    catch { return false; }
}

export function clearPinnedQuizDraft(scope: QuizReauthentication, storage?: DraftStorage): boolean {
    try { (storage ?? window.sessionStorage).removeItem(pinnedQuizDraftKey(scope)); return true; }
    catch { return false; }
}

// A draft is never merged into accepted answers by recovery. The caller must
// acquire this mount's writer lease and ask the learner before replacing them.
export function classifyPinnedQuizDraft(draft: PinnedQuizDraft, revision: number, accepted: DraftAnswers): 'acknowledged' | 'unsent' | 'stale' {
    if (sameDraftAnswers(draft.answers, accepted) && !draft.pendingSubmit) return 'acknowledged';
    return draft.revision === revision ? 'unsent' : 'stale';
}

export function rebasePinnedQuizDraft(draft: PinnedQuizDraft, revision: number, generation: number): PinnedQuizDraft {
    return cleanDraft({ ...draft, revision, generation, pendingSave: null, pendingSubmit: null,
        supersededOperations: [...draft.supersededOperations, ...[draft.pendingSave, draft.pendingSubmit].filter((value): value is DraftOperation => value !== null)] });
}
