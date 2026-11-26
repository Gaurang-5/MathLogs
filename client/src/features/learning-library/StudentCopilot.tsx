import ApprovedPractice from '../question-intelligence/ApprovedPractice';
import { useEffect, useRef, useState } from 'react';
import { kindLabels, studentAuth, studentRequest, type Context, type Kind } from './api';

type Choice = { context: Context; chapter: string; exercise: string };
type Card = Choice & { id: string; revisionId: string; kind: Kind; title: string; question: string;
    evidence: { source: string; page?: number; excerpt?: string }; media?: { timing?: { startSeconds: number; endSeconds: number } } };
type Reply = { conversationId: string; status: string; groups: { tool: string; status: string; items: Card[]; choices: Choice[] }[] };
const words: Record<string, string> = {
    CLARIFY: 'Which textbook, edition or exercise are you using?', UNSUPPORTED: 'I can look up approved learning resources.',
    NO_MATCH: 'I could not find an approved resource for this request.', PARTIAL: 'I found part of what you requested.',
    FOUND: 'I found these approved resources.', RELATED_ONLY: 'Related topic. An exact match is unavailable.',
    TIMESTAMP_UNAVAILABLE: 'A lecture matches. A question-specific timestamp is unavailable.',
    NO_AUTHORIZED_RESOURCE: 'No approved match for this part.', INSUFFICIENT_EVIDENCE: 'Try a more specific topic.',
    AMBIGUOUS: 'Choose the matching syllabus or add a chapter and exercise.',
};
export default function StudentCopilot({ slug }: { slug: string }) {
    const [query, setQuery] = useState('');
    const [history, setHistory] = useState<string[]>([]);
    const [reply, setReply] = useState<Reply>();
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [feedback, setFeedback] = useState('');
    const conversation = useRef<string | undefined>(undefined);
    const serial = useRef(0);
    function clear() {
        serial.current++;
        conversation.current = undefined;
        setReply(undefined); setHistory([]); setError(''); setFeedback(''); setQuery(''); setBusy(false);
    }
    useEffect(() => {
        const hide = () => { if (document.hidden) clear(); };
        window.addEventListener('storage', clear);
        window.addEventListener('pagehide', clear);
        document.addEventListener('visibilitychange', hide);
        return () => { clear(); window.removeEventListener('storage', clear);
            window.removeEventListener('pagehide', clear); document.removeEventListener('visibilitychange', hide); };
    }, [slug]);
    useEffect(() => {
        if (!reply) return;
        const timeout = window.setTimeout(clear, 300_000);
        return () => window.clearTimeout(timeout);
    }, [reply]);
    async function ask(text: string, choice?: Choice) {
        const attempt = ++serial.current;
        const auth = studentAuth(slug);
        setBusy(true); setError(''); setFeedback(''); setReply(undefined);
        try {
            const result = await studentRequest<Reply>('/copilot/query', slug, { query: text, conversationId: conversation.current,
                contextId: choice?.context.id, location: choice?.exercise && choice.chapter ? { exercise: choice.exercise, chapter: choice.chapter } : undefined });
            if (attempt !== serial.current || auth !== studentAuth(slug)) return;
            conversation.current = result.conversationId;
            setHistory(prior => [...prior, text].slice(-4)); setReply(result); setQuery('');
        } catch {
            if (attempt === serial.current) { clear(); setQuery(text); setError('Could not complete the search. Check your session and try again.'); }
        } finally { if (attempt === serial.current) setBusy(false); }
    }
    return <section className="space-y-3 rounded-xl border bg-white p-4" aria-label="Student Copilot">
        <h2 className="font-semibold">Student Copilot</h2><p className="text-sm">Fictional resource library · Local preview</p>
        {import.meta.env.VITE_QUESTION_PREVIEW_ENABLED === 'true' && <ApprovedPractice slug={slug} />}
        {!!history.length && <ol aria-label="Recent questions">{history.map((q,i) => <li key={i}>{q}</li>)}</ol>}
        <form onSubmit={event => { event.preventDefault(); void ask(query.trim()); }}>
            <label htmlFor="copilot-query">Ask about a lesson or exercise</label>
            <input id="copilot-query" className="block w-full min-h-11 rounded border px-3" maxLength={280} value={query}
                onChange={e => setQuery(e.target.value)} />
            <button disabled={busy || query.trim().length < 2} className="min-h-11 underline">Find resources</button>
            <button type="button" onClick={clear} className="ml-5 min-h-11 underline">Reset conversation</button>
        </form>
        {busy && <p role="status">Searching your library…</p>}{error && <p role="alert">{error}</p>}
        {reply && <><p role="status">{words[reply.status]}</p>{reply.groups.map(g => <div key={g.tool}>
            {words[g.status] && g.status !== 'FOUND' && <p>{words[g.status]}</p>}
            {g.choices.map(ch => <button className="block min-h-11 underline" key={[ch.context.id,ch.chapter,ch.exercise].join('/')}
                onClick={() => void ask(history[history.length-1],ch)}>{ch.context.textbook} · {ch.context.edition} · Chapter {ch.chapter} · Exercise {ch.exercise}</button>)}
            {g.items.map(item => <article key={item.revisionId} className="my-2 rounded border p-3"><h3>{item.title}</h3>
                <p>{g.tool === 'findApprovedPracticeQuestions' ? 'Approved practice' : kindLabels[item.kind]} · {item.context.textbook} · {item.context.edition}</p>
                <p>{[item.chapter && 'Chapter '+item.chapter,item.exercise && 'Exercise '+item.exercise,item.question && 'Question '+item.question].filter(Boolean).join(' · ')}</p>
                {item.evidence.page != null && <p>Source page {item.evidence.page}</p>}
                {item.media?.timing && <p>Teacher-verified cue · {item.media.timing.startSeconds}–{item.media.timing.endSeconds} seconds</p>}
                {item.evidence.excerpt && <blockquote className="border-l pl-2">{item.evidence.excerpt}</blockquote>}
            </article>)}</div>)}
            <div aria-label="Local feedback">{feedback || <>Was this helpful? {['Yes','No'].map(v => <button key={v} className="min-h-11 px-2 underline"
                onClick={() => setFeedback(v === 'Yes' ? 'Marked helpful for this turn.' : 'Marked unhelpful for this turn.')}>{v}</button>)}</>}</div></>}
    </section>;
}
