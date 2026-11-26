import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import StudentCopilot from '../features/learning-library/StudentCopilot';
import StudentQuestionSearch from '../features/learning-library/StudentQuestionSearch';
import VideoPlayback from '../features/learning-library/VideoPlayback';
import {
    downloadLearningFile, educationalSearchEnabled, emptySearch, kindLabels, searchQuery, studentRequest, youtubeLibraryEnabled, type Context, type Detail, type Search, type SearchResult,
} from '../features/learning-library/api';

export default function StudentResources() {
    const { instituteSlug = '' } = useParams();
    return <StudentResourceLibrary key={instituteSlug} instituteSlug={instituteSlug} />;
}

function StudentResourceLibrary({ instituteSlug }: { instituteSlug: string }) {
    const [filters, setFilters] = useState<Search>(emptySearch);
    const [lastQuery, setLastQuery] = useState<Search>(emptySearch);
    const [contexts, setContexts] = useState<Context[]>([]);
    const patch = (key: keyof Search, value: string) => setFilters(current => ({ ...current, [key]: value }));
    const [results, setResults] = useState<SearchResult>({ items: [], nextCursor: null });
    const [detail, setDetail] = useState<Detail>();
    const [busy, setBusy] = useState(true);
    const [error, setError] = useState('');
    const enabled = import.meta.env.VITE_LEARNING_LIBRARY_ENABLED === 'true';

    useEffect(() => {
        let active = true;
        if (enabled) void studentRequest<SearchResult>('/search', instituteSlug)
            .then(data => { if (active) setResults(data); })
            .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : 'Could not load resources.'); })
            .finally(() => { if (active) setBusy(false); });
        else setBusy(false);
        if (enabled && youtubeLibraryEnabled()) void studentRequest<Context[]>('/contexts', instituteSlug)
            .then(data => { if (active) setContexts(data); })
            .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : 'Could not load syllabus filters.'); });
        return () => { active = false; };
    }, [enabled, instituteSlug]);

    async function search(value: Search, cursor?: string | null) {
        setBusy(true);
        setError('');
        try {
            const data = await studentRequest<SearchResult>(`/search?${searchQuery(value, cursor)}`, instituteSlug);
            setResults(prior => ({ ...data, items: cursor ? [...prior.items, ...data.items] : data.items }));
            setLastQuery(value);
        } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not search resources.'); }
        finally { setBusy(false); }
    }

    async function open(id: string) {
        setBusy(true);
        setError('');
        try { setDetail(await studentRequest<Detail>(`/resources/${encodeURIComponent(id)}`, instituteSlug)); }
        catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not load the resource.'); }
        finally { setBusy(false); }
    }

    const link = `/${encodeURIComponent(instituteSlug)}/student`;
    return <main className="min-h-screen bg-gray-50 px-4 py-7 text-gray-900">
        <div className="mx-auto max-w-2xl space-y-4">
            <Link className="inline-flex min-h-11 items-center text-sm underline" to={`${link}/dashboard`}>Student dashboard</Link>
            <h1 className="text-2xl font-semibold">Learning resources</h1>
            {error && <p role="alert" className="rounded-lg bg-white p-4">{error} <Link className="underline" to={link}>Sign in</Link></p>}
            {busy && <p role="status">Loading resources…</p>}
            {!enabled && <p>The resource library is unavailable.</p>}
            {enabled && (detail
                ? <article className="space-y-3 rounded-2xl bg-white p-4">
                    <button type="button" className="min-h-11 underline" onClick={() => setDetail(undefined)}>Back to resources</button>
                    <h2 className="text-lg font-semibold">{detail.title}</h2>
                    <p className="text-sm text-gray-600">{detail.grade} · {detail.subject} · {detail.textbook} · {detail.edition} · {kindLabels[detail.kind]}</p>
                    {detail.description && <p className="whitespace-pre-wrap">{detail.description}</p>}
                    {detail.inlineText && <p className="whitespace-pre-wrap">{detail.inlineText}</p>}
                    {detail.warning && <p className="text-sm text-gray-600">{detail.warning}</p>}
                    {detail.hasFile && <button className="min-h-11 rounded-xl bg-gray-900 px-4 text-white" type="button"
                        onClick={() => { void downloadLearningFile(detail.id, detail.kind, instituteSlug).catch(reason => setError(reason.message)); }}>Download original</button>}
                    <VideoPlayback video={detail} key={detail.id} />
                </article>
                : <>
                    {educationalSearchEnabled() && import.meta.env.VITE_COPILOT_FIXTURE_ENABLED === 'true' &&
                        <StudentCopilot slug={instituteSlug} />}
                    {educationalSearchEnabled() && <StudentQuestionSearch slug={instituteSlug} onOpen={open} />}
                    <form className="flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); void search(filters); }}>
                        <input aria-label="Search resources" value={filters.q} onChange={event => patch('q', event.target.value)}
                            maxLength={200} className="min-h-11 min-w-48 flex-1 rounded-lg border border-gray-300 bg-white px-3" placeholder="Search resources" />
                        <button type="submit" className="min-h-11 rounded-xl bg-gray-900 px-4 text-white" disabled={busy}>Search</button>
                        {youtubeLibraryEnabled() && <details className="basis-full">
                            <summary className="min-h-11 cursor-pointer py-2">Filter by syllabus or exercise</summary>
                            <div className="grid gap-2 sm:grid-cols-2">
                                <label className="text-sm">Syllabus and edition
                                    <select className="block min-h-11 w-full rounded-lg border bg-white px-2" value={filters.contextId}
                                        onChange={event => patch('contextId', event.target.value)}>
                                        <option value="">All available syllabi</option>
                                        {contexts.map(item => <option key={item.id} value={item.id}>{item.grade} · {item.subject} · {item.textbook} · {item.edition}</option>)}
                                    </select>
                                </label>
                                {([{ key: 'subject', label: 'Subject' }, { key: 'chapter', label: 'Chapter' },
                                    { key: 'exercise', label: 'Exercise' }, { key: 'question', label: 'Question number' },
                                    { key: 'playlist', label: 'Playlist label' }] as const).map(({ key, label }) =>
                                    <label key={key} className="text-sm">{label}<input className="block min-h-11 w-full rounded-lg border bg-white px-2"
                                        maxLength={100} value={filters[key]} onChange={event => patch(key, event.target.value)} /></label>)}
                            </div>
                        </details>}
                    </form>
                    {results.items.map(item => <button type="button" key={item.id} className="block min-h-11 w-full rounded-xl bg-white p-4 text-left"
                        onClick={() => open(item.id)}><span className="block font-medium">{item.title}</span>
                        <span className="text-sm text-gray-600">{item.subject} · {kindLabels[item.kind]}</span></button>)}
                    {!busy && !results.items.length && !error && <p>No published resources found.</p>}
                    {results.nextCursor && <button type="button" className="min-h-11 underline" disabled={busy}
                        onClick={() => search(lastQuery, results.nextCursor)}>Load more</button>}
                </>)}
        </div>
    </main>;
}
