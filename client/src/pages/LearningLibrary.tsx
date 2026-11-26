import { useEffect, useState, type FormEvent } from 'react';
import Layout from '../components/Layout';
import { TeacherButton, TeacherFeedback, TeacherPage, TeacherSection, TeacherSurface } from '../components/teacher-ui';
import { api } from '../utils/api';
import YouTubeChannels from '../features/learning-library/YouTubeChannels';
import VideoPlayback from '../features/learning-library/VideoPlayback';
import { youtubeLibraryEnabled } from '../features/learning-library/api';
import { ContextEditor, ResourceEditor, control } from '../features/learning-library/ResourceEditor';
import {
    audienceLabels, downloadLearningFile, emptySearch, kindLabels, processingLabels, teacherLibrary, teacherSearch,
    versionHeader, type Audience, type Detail, type Options, type Search, type SearchResult,
} from '../features/learning-library/api';

const errorText = (error: unknown) => error instanceof Error ? error.message : 'Try again.';

function Publication({ detail, options, onChanged }: { detail: Detail; options: Options; onChanged: () => void }) {
    const [audience, setAudience] = useState<Audience>(detail.audience);
    const [selected, setSelected] = useState(detail.batchIds ?? []);
    const [reviewed, setReviewed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    async function publish(event: FormEvent) {
        event.preventDefault();
        setBusy(true);
        setError('');
        try {
            await api.post(`${teacherLibrary}/resources/${detail.id}/publish`, {
                audience, batchIds: audience === 'BATCH' ? selected : [], reviewed,
            }, { headers: versionHeader(detail.version) });
            onChanged();
        } catch (reason) { setError(errorText(reason)); }
        finally { setBusy(false); }
    }
    return <form className="space-y-3" onSubmit={publish}>
        <label className="block text-sm">Audience
            <select className={control} value={audience} onChange={event => { setAudience(event.target.value as Audience); setReviewed(false); }}>
                <option value="STAFF">{audienceLabels.STAFF}</option>
                <option value="BATCH">{audienceLabels.BATCH}</option>
                {options.canPublishInstitute && <option value="INSTITUTE">{audienceLabels.INSTITUTE}</option>}
            </select>
        </label>
        {audience === 'BATCH' && <fieldset className="space-y-1">
            <legend className="text-sm font-medium">Authorized batches</legend>
            {options.batches.map(batch => <label key={batch.id} className="flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" checked={selected.includes(batch.id)} onChange={event => setSelected(current =>
                    event.target.checked ? [...current, batch.id] : current.filter(id => id !== batch.id))} />{batch.name}
            </label>)}
        </fieldset>}
        {audience !== 'STAFF' && <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" required checked={reviewed} onChange={event => setReviewed(event.target.checked)} />
            I reviewed the original and have permission to share it with these students.
        </label>}
        {error && <TeacherFeedback kind="error" title="Visibility could not be updated" description={error} />}
        <TeacherButton type="submit" variant="secondary" loading={busy} disabled={audience === 'BATCH' && !selected.length}>
            {audience === 'STAFF' ? 'Keep staff only' : 'Publish current revision'}
        </TeacherButton>
    </form>;
}

export default function LearningLibrary() {
    const [options, setOptions] = useState<Options>();
    const [filters, setFilters] = useState<Search>(emptySearch);
    const [submitted, setSubmitted] = useState<Search>(emptySearch);
    const [results, setResults] = useState<SearchResult>({ items: [], nextCursor: null });
    const [detail, setDetail] = useState<Detail>();
    const [mode, setMode] = useState<'list' | 'create' | 'edit' | 'context' | 'youtube'>('list');
    const [managedVideoId, setManagedVideoId] = useState<string>();
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [remove, setRemove] = useState(false);
    async function initialize() {
        setLoading(true);
        setError('');
        try {
            const [settings, entries] = await Promise.all([api.get<Options>(`${teacherLibrary}/options`), teacherSearch(emptySearch)]);
            setOptions(settings);
            setResults(entries);
        } catch (reason) { setError(errorText(reason)); }
        finally { setLoading(false); }
    }

    useEffect(() => { if (import.meta.env.VITE_LEARNING_LIBRARY_ENABLED === 'true') void initialize(); else setLoading(false); }, []);

    async function search(active: Search, cursor?: string | null) {
        setBusy(true);
        setError('');
        try {
            const data = await teacherSearch(active, cursor);
            setResults(current => ({ ...data, items: cursor ? [...current.items, ...data.items] : data.items }));
            setSubmitted(active);
        } catch (reason) { setError(errorText(reason)); }
        finally { setBusy(false); }
    }

    async function load(id: string) {
        setBusy(true);
        setRemove(false);
        setError('');
        try { setDetail(await api.get<Detail>(`${teacherLibrary}/resources/${id}`)); setMode('list'); }
        catch (reason) { setDetail(undefined); setError(errorText(reason)); }
        finally { setBusy(false); }
    }

    async function withdraw() {
        if (!detail || !remove) return;
        setBusy(true);
        try {
            await api.delete(`${teacherLibrary}/resources/${detail.id}`, undefined, { headers: versionHeader(detail.version) });
            setDetail(undefined);
            setResults(current => ({ ...current, items: current.items.filter(item => item.id !== detail.id) }));
            setOptions(await api.get<Options>(`${teacherLibrary}/options`));
        } catch (reason) { setError(errorText(reason)); }
        finally { setBusy(false); setRemove(false); }
    }

    async function saved(id: string) {
        await load(id);
        await search(submitted);
        try { setOptions(await api.get<Options>(`${teacherLibrary}/options`)); }
        catch (reason) { setError(errorText(reason)); }
    }

    const searchFields = { grade: 'Class', subject: 'Subject', chapter: 'Chapter', exercise: 'Exercise', question: 'Question number', concept: 'Concept', ...(youtubeLibraryEnabled() ? { playlist: 'Teacher-authored playlist' } : {}) } as const;
    return <Layout><TeacherPage title="Content library" actions={options && <>
        {youtubeLibraryEnabled() && <TeacherButton variant="secondary" onClick={() => { setDetail(undefined); setMode(mode === 'youtube' ? 'list' : 'youtube'); }}>YouTube channels</TeacherButton>}
        <TeacherButton variant="secondary" onClick={() => { setDetail(undefined); setManagedVideoId(undefined); setMode(mode === 'context' ? 'list' : 'context'); }}>Add syllabus context</TeacherButton>
        <TeacherButton disabled={!options.contexts.length} onClick={() => { setDetail(undefined); setManagedVideoId(undefined); setMode(mode === 'create' ? 'list' : 'create'); }}>Add resource</TeacherButton>
    </>}>
        {loading && <TeacherFeedback kind="loading" title="Loading the library" />}
        {!loading && !options && <TeacherFeedback kind="empty" title="Library unavailable" description={error} />}
        {options && error && <TeacherFeedback kind="error" title="Library request failed" description={error} />}
        {options && <>
            <p className="text-sm text-app-text-secondary">{(options.usedBytes / 1048576).toFixed(1)} of {(options.quotaBytes / 1048576).toFixed(0)} MiB used</p>
            {mode === 'context' && <TeacherSection title="Syllabus context"><TeacherSurface className="p-4">
                <ContextEditor onSaved={context => {
                    setOptions({ ...options, contexts: [...options.contexts.filter(item => item.id !== context.id), context] });
                    setMode('create');
                }} />
            </TeacherSurface></TeacherSection>}
            {mode === 'youtube' && <YouTubeChannels admin={options.canPublishInstitute} canMap={!!options.contexts.length}
                onBack={() => setMode('list')} onMap={id => { setManagedVideoId(id); setMode('create'); }} />}
            {mode === 'create' && <TeacherSection title="New resource">
                <ResourceEditor managedVideoId={managedVideoId} contexts={options.contexts} onSaved={saved} />
            </TeacherSection>}
            {detail && <TeacherSection title={detail.title}
                description={`${detail.grade} · ${detail.subject} · ${detail.textbook} · ${kindLabels[detail.kind]}`}
                actions={<TeacherButton variant="quiet" onClick={() => { setDetail(undefined); setMode('list'); }}>Back to resources</TeacherButton>}>
                <TeacherSurface className="space-y-4 p-4">
                    <p className="text-sm text-app-text-secondary">{processingLabels[detail.processing]} · {audienceLabels[detail.audience]}</p>
                    {detail.warning && <p className="text-sm text-app-text-secondary">{detail.warning}</p>}
                    {detail.processing === 'PENDING' && <TeacherButton variant="quiet" onClick={() => load(detail.id)}>Refresh status</TeacherButton>}
                    {detail.description && <p className="whitespace-pre-wrap text-sm">{detail.description}</p>}
                    {detail.inlineText && <p className="max-h-72 overflow-auto whitespace-pre-wrap text-sm">{detail.inlineText}</p>}
                    {detail.quizQuestion && <p className="whitespace-pre-wrap text-sm">{detail.quizQuestion.questionText}</p>}
                    {!!detail.segments.length && <details>
                        <summary className="min-h-11 cursor-pointer py-2 text-sm">Review extracted text and pages</summary>
                        <div className="max-h-72 space-y-3 overflow-auto">
                            {detail.segments.map((segment, index) => <div key={index} className="text-sm">
                                <p className="text-app-text-secondary">{segment.page ? `Page ${segment.page}` : 'Text excerpt'}{segment.needsReview ? ' · Review original' : ''}</p>
                                <p className="whitespace-pre-wrap">{segment.text || 'No searchable text for this section.'}</p>
                            </div>)}
                        </div>
                    </details>}
                    <VideoPlayback video={detail} key={detail.id} />
                    <div className="flex flex-wrap gap-2">
                        {detail.hasFile && <TeacherButton variant="secondary" onClick={() => {
                            void downloadLearningFile(detail.id, detail.kind).catch(reason => setError(errorText(reason)));
                        }}>Download original</TeacherButton>}
                        <TeacherButton variant="quiet" disabled={detail.processing === 'PENDING'} onClick={() => setMode(mode === 'edit' ? 'list' : 'edit')}>Edit classification</TeacherButton>
                        <TeacherButton variant="destructive" onClick={() => setRemove(!remove)}>Remove resource</TeacherButton>
                    </div>
                    {remove && <TeacherFeedback kind="warning" title="Remove this resource and revoke student access"
                        action={<TeacherButton variant="destructive" onClick={withdraw} loading={busy}>Confirm removal</TeacherButton>} />}
                </TeacherSurface>
                {mode === 'edit'
                    ? <ResourceEditor key={detail.version} initial={detail} contexts={options.contexts} onSaved={saved} />
                    : detail.kind !== 'QUIZ_QUESTION' && <TeacherSurface className="p-4">
                        <Publication key={detail.version} detail={detail} options={options} onChanged={() => saved(detail.id)} />
                    </TeacherSurface>}
            </TeacherSection>}
            {!detail && mode === 'list' && <TeacherSection title="Resources">
                <TeacherSurface className="space-y-3 p-4">
                    <form className="space-y-3" onSubmit={event => { event.preventDefault(); void search(filters); }}>
                        <div className="flex flex-wrap items-end gap-2">
                            <label className="min-w-48 flex-1 text-sm">Search materials
                                <input className={control} value={filters.q} onChange={event => setFilters({ ...filters, q: event.target.value })} maxLength={200} />
                            </label>
                            <TeacherButton type="submit" loading={busy}>Search</TeacherButton>
                        </div>
                        <details>
                            <summary className="min-h-11 cursor-pointer py-2 text-sm">Filter by syllabus or exercise</summary>
                            <div className="grid gap-3 sm:grid-cols-3">
                                <label className="text-sm">Syllabus context
                                    <select className={control} value={filters.contextId} onChange={event => setFilters({ ...filters, contextId: event.target.value })}>
                                        <option value="">All contexts</option>
                                        {options.contexts.map(item => <option key={item.id} value={item.id}>{item.grade} · {item.subject} · {item.textbook} · {item.edition}</option>)}
                                    </select>
                                </label>
                                {Object.entries(searchFields).map(([key, label]) => {
                                    const field = key as keyof typeof searchFields;
                                    return <label className="text-sm" key={field}>{label}<input className={control} value={filters[field]}
                                        onChange={event => setFilters({ ...filters, [field]: event.target.value })} /></label>;
                                })}
                            </div>
                        </details>
                    </form>
                </TeacherSurface>
                {results.items.map(item => <TeacherSurface as="button" key={item.id} interactive type="button"
                    className="min-h-11 w-full p-4 text-left" onClick={() => load(item.id)}>
                    <p className="font-semibold">{item.title}</p>
                    <p className="text-sm text-app-text-secondary">{item.publishedRevision == null ? 'Draft' : item.publishedRevision === item.currentRevision ? 'Published' : 'Published · draft revision'}</p>
                    <p className="text-sm text-app-text-secondary">{item.subject} · {item.grade} · {kindLabels[item.kind]} · {processingLabels[item.processing]}</p>
                </TeacherSurface>)}
                {!results.items.length && <TeacherFeedback kind="empty" title="No resources found" />}
                {results.nextCursor && <TeacherButton variant="secondary" loading={busy} onClick={() => search(submitted, results.nextCursor)}>Load more</TeacherButton>}
            </TeacherSection>}
        </>}
    </TeacherPage></Layout>;
}
