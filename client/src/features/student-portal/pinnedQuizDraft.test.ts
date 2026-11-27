import { describe, expect, it } from 'vitest';
import { classifyPinnedQuizDraft, pinnedQuizDraftKey, readPinnedQuizDraft, rebasePinnedQuizDraft, writePinnedQuizDraft, type PinnedQuizDraft } from './pinnedQuizDraft';

const scope = { instituteId: 'tenant', learnerId: 'learner', quizId: 'quiz', attemptId: 'attempt' };
const draft: PinnedQuizDraft = { version: 1, scope, answers: { q: 'b' }, revision: 2, generation: 3,
    origin: { revision: 2, generation: 3 }, pendingSave: { operationId: 'save', revision: 2, generation: 3, answers: { q: 'a' } },
    pendingSubmit: { operationId: 'submit', revision: 2, generation: 3 }, supersededOperations: [] };
function storage() {
    const data = new Map<string, string>();
    return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
}
describe('pinned attempt draft recovery', () => {
    it('preserves latest edits and pending operation identities without credentials or writer authority', () => {
        const store = storage();
        writePinnedQuizDraft({ ...draft, token: 'secret', writerKey: 'secret' } as PinnedQuizDraft, store);
        expect(readPinnedQuizDraft(scope, store).draft).toEqual(draft);
        expect(store.getItem(pinnedQuizDraftKey(scope))).not.toContain('secret');
        for (const key of Object.keys(scope)) expect(readPinnedQuizDraft({ ...scope, [key]: 'other' }, store).draft).toBeNull();
    });
    it('keeps stale edits separate and rebases only after explicit review with old operations retired', () => {
        expect(classifyPinnedQuizDraft(draft, 4, { q: 'c' })).toBe('stale');
        expect(classifyPinnedQuizDraft(draft, 2, { q: 'c' })).toBe('unsent');
        const rebased = rebasePinnedQuizDraft(draft, 4, 5);
        expect(rebased.answers).toEqual(draft.answers);
        expect(rebased.origin).toEqual(draft.origin);
        expect(rebased.pendingSave).toBeNull();
        expect(rebased.pendingSubmit).toBeNull();
        expect(rebased.supersededOperations.map(x => x.operationId)).toEqual(['save', 'submit']);
        expect(classifyPinnedQuizDraft({ ...draft, pendingSubmit: null }, 4, draft.answers)).toBe('acknowledged');
        expect(classifyPinnedQuizDraft(draft, 4, draft.answers)).toBe('stale');
    });
    it('fails safely on invalid data and reports storage failure', () => {
        const store = storage();
        store.setItem(pinnedQuizDraftKey(scope), JSON.stringify({ ...draft, scope: { ...scope, learnerId: 'other' } }));
        expect(readPinnedQuizDraft(scope, store).draft).toBeNull();
        const denied = { ...store, setItem: () => { throw Error('quota'); }, getItem: () => { throw Error('disabled'); } };
        expect(writePinnedQuizDraft(draft, denied)).toBe(false);
        expect(readPinnedQuizDraft(scope, denied).unavailable).toBe(true);
    });
});
