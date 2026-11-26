import { useState, type FormEvent } from 'react';
import { kindLabels, studentRequest, type Context, type Kind } from './api';

type Result = {
    status: 'FOUND' | 'RELATED_ONLY' | 'AMBIGUOUS' | 'TIMESTAMP_UNAVAILABLE' | 'INSUFFICIENT_EVIDENCE' | 'NO_AUTHORIZED_RESOURCE';
    items: Array<{
        id: string; title: string; kind: Kind; context: Context; chapter: string; exercise: string; question: string;
        evidence: { page?: number; excerpt?: string };
        media?: { timing?: { startSeconds: number; endSeconds: number } };
    }>;
    choices: Array<{ context: Context; chapter: string; exercise: string }>;
};

const messages: Partial<Record<Result['status'], string>> = {
    RELATED_ONLY: 'The exact exercise or question is unavailable. These resources cover the related topic.',
    AMBIGUOUS: 'More than one match fits. Choose a syllabus or specify the chapter and exercise.',
    TIMESTAMP_UNAVAILABLE: 'A lecture matches. A teacher-checked timestamp is unavailable for this question.',
    INSUFFICIENT_EVIDENCE: 'Try a more specific concept, textbook or exercise.',
    NO_AUTHORIZED_RESOURCE: 'No matching resource is available to you.',
};
const formatTime = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
const contextLabel = (context: Context) => [context.board, context.subject, context.textbook, context.edition].join(' · ');

export default function StudentQuestionSearch({ slug, onOpen }: { slug: string; onOpen: (id: string) => void }) {
    const [value, setValue] = useState('');
    const [submitted, setSubmitted] = useState('');
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<Result>();
    const [error, setError] = useState('');

    async function search(query: string, choice?: Result['choices'][number]) {
        setBusy(true);
        setError('');
        setResult(undefined);
        setSubmitted(query);
        try { setResult(await studentRequest<Result>('/educational-search', slug, { query, contextId: choice?.context.id,
            ...(choice?.chapter && choice.exercise ? { location: { chapter: choice.chapter, exercise: choice.exercise } } : {}) })); }
        catch (reason) { setError(reason instanceof Error ? reason.message : 'Unable to search for that question.'); }
        finally { setBusy(false); }
    }

    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        void search(value.trim());
    }

    return <section className="space-y-3 rounded-xl border border-gray-200 bg-white p-4" aria-label="Search by question">
        <form onSubmit={submit} className="space-y-2">
            <label className="block font-medium" htmlFor="learning-question">Search by question</label>
            <div className="flex flex-wrap gap-2">
                <input id="learning-question" className="min-h-11 min-w-48 flex-1 rounded-lg border border-gray-300 px-3"
                    placeholder="Ex 13.2 Q5 ka solution batao" maxLength={280} value={value} onChange={event => {
                        setValue(event.target.value);
                        setResult(undefined);
                    }} disabled={busy} required />
                <button className="min-h-11 rounded-lg bg-gray-900 px-4 text-white disabled:opacity-60"
                    type="submit" disabled={busy || value.trim().length < 2}>Find resources</button>
            </div>
        </form>
        {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
        {busy && <p role="status" className="text-sm">Searching resources…</p>}
        {result && <>
            {messages[result.status] && <p role="status" className="text-sm text-gray-700">{messages[result.status]}</p>}
            {result.choices.map(choice => <button type="button" key={`${choice.context.id}.${choice.chapter}.${choice.exercise}`}
                onClick={() => void search(submitted, choice)} className="block min-h-11 text-left text-sm underline">
                {contextLabel(choice.context)} · Chapter {choice.chapter} · Exercise {choice.exercise}
            </button>)}
            {result.items.map(item => <article key={item.id} className="space-y-1 rounded-lg border border-gray-200 p-3">
                <button type="button" onClick={() => onOpen(item.id)} className="min-h-11 text-left font-medium underline">{item.title}</button>
                <p className="text-sm text-gray-700">{kindLabels[item.kind]} · {contextLabel(item.context)}</p>
                {!!(item.chapter || item.exercise || item.question) && <p className="text-sm text-gray-700">{[
                    item.chapter && `Chapter ${item.chapter}`, item.exercise && `Exercise ${item.exercise}`, item.question && `Question ${item.question}`,
                ].filter(Boolean).join(' · ')}</p>}
                {item.evidence.page != null && <p className="text-sm text-gray-700">Source page {item.evidence.page}</p>}
                {item.media?.timing && <p className="text-sm text-gray-700">Teacher-checked cue · {formatTime(item.media.timing.startSeconds)}–{formatTime(item.media.timing.endSeconds)}</p>}
                {item.evidence.excerpt && <p className="text-sm text-gray-700">{item.evidence.excerpt}</p>}
            </article>)}
        </>}
    </section>;
}
