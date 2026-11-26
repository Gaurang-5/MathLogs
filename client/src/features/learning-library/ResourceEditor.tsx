import { useState, type FormEvent } from 'react';
import { TeacherButton, TeacherFeedback, TeacherSurface } from '../../components/teacher-ui';
import { api } from '../../utils/api';
import { emptyRevision, kinds, kindLabels, teacherLibrary, versionHeader, youtubeLibraryEnabled, type Context, type Detail, type Kind, type Revision } from './api';

export const control = 'mt-1 min-h-11 w-full rounded-xl border border-app-border bg-app-surface-opaque px-3 py-2 text-sm text-app-text';
const textFields = {
    title: 'Title', description: 'Description', language: 'Language code', chapter: 'Chapter', exercise: 'Exercise',
    question: 'Question number', concept: 'Concept', permissionRef: 'Permission or provenance reference',
} as const;
const contextLabels = { board: 'Board or syllabus', grade: 'Class', academicYear: 'Academic year', subject: 'Subject', textbook: 'Textbook or syllabus name', edition: 'Edition' };
const fileKinds = ['PDF', 'IMAGE', 'TEXT'];
const inlineKinds = ['NOTE', 'TRANSCRIPT', 'ANNOTATION'];
const videoKinds = ['VIDEO', 'TRANSCRIPT', 'ANNOTATION'];

export function ContextEditor({ onSaved }: { onSaved: (context: Context) => void }) {
    const [status, setStatus] = useState('');
    const [saving, setSaving] = useState(false);
    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const data = Object.fromEntries(new FormData(event.currentTarget));
        setSaving(true);
        setStatus('');
        try { onSaved(await api.post<Context>(`${teacherLibrary}/contexts`, data)); }
        catch (error) { setStatus(error instanceof Error ? error.message : 'Could not save the syllabus context.'); }
        finally { setSaving(false); }
    }
    return <form className="space-y-3" onSubmit={submit}>
        <div className="grid gap-3 sm:grid-cols-3">
            {Object.entries(contextLabels).map(([key, label]) => <label key={key} className="text-sm">{label}
                <input className={control} name={key} required maxLength={100} />
            </label>)}
        </div>
        {status && <TeacherFeedback kind="error" title="Syllabus context could not be saved" description={status} />}
        <TeacherButton type="submit" loading={saving}>Add syllabus context</TeacherButton>
    </form>;
}

function initialRevision(initial?: Detail, managedVideoId?: string): Revision {
    if (!initial) return { ...emptyRevision, managedVideoId };
    return {
        ...emptyRevision, contextId: initial.contextId, title: initial.title, description: initial.description,
        language: initial.language, chapter: initial.chapter, exercise: initial.exercise, question: initial.question, concept: initial.concept,
        permissionRef: initial.permissionRef ?? '', source: initial.source ?? 'INSTITUTE_CREATED',
        searchable: initial.searchable ?? false, publishable: initial.publishable ?? false,
        playlistLabel: initial.playlistLabel, body: initial.inlineText ?? undefined,
        managedVideoId: initial.managedVideoId ?? undefined, videoPlatformId: initial.videoPlatformId ?? undefined,
        checkedTiming: Boolean(initial.managedVideoId && initial.startSeconds != null),
        startSeconds: initial.startSeconds ?? undefined, endSeconds: initial.endSeconds ?? undefined,
    };
}

export function ResourceEditor({ initial, managedVideoId, contexts, onSaved }: {
    initial?: Detail; managedVideoId?: string; contexts: Context[]; onSaved: (id: string) => void;
}) {
    const [kind, setKind] = useState<Kind>(initial?.kind ?? (managedVideoId ? 'VIDEO' : 'PDF'));
    const [revision, setRevision] = useState(() => initialRevision(initial, managedVideoId));
    const [suggestion, setSuggestion] = useState<{ values: Partial<Record<'grade' | 'chapter' | 'exercise' | 'question', string>>; ambiguous: string[] }>();
    const [suggesting, setSuggesting] = useState(false);
    const [file, setFile] = useState<File>();
    const [status, setStatus] = useState('');
    const [busy, setBusy] = useState(false);
    const [key, setKey] = useState(() => crypto.randomUUID());
    const [quizzes, setQuizzes] = useState<Array<{ id: string; title: string; questions: Array<{ id: string; questionText: string }> }>>([]);
    const [quizId, setQuizId] = useState('');
    const [quizQuery, setQuizQuery] = useState('');
    const [loadingQuizzes, setLoadingQuizzes] = useState(false);
    const patch = (value: Partial<Revision>) => { setRevision(current => ({ ...current, ...value })); setKey(crypto.randomUUID()); };

    async function suggest() {
        setStatus('');
        setSuggestion(undefined);
        setSuggesting(true);
        try {
            setSuggestion(await api.post<NonNullable<typeof suggestion>>(`${teacherLibrary}/youtube/curriculum-suggestions`,
                { text: [revision.title, revision.description, revision.playlistLabel].filter(Boolean).join(' · ') }));
        } catch (error) {
            setStatus(error instanceof Error ? error.message : 'Could not find classification suggestions.');
        } finally { setSuggesting(false); }
    }

    async function loadQuizzes(q: string) {
        setLoadingQuizzes(true);
        setStatus('');
        try {
            const data = await api.get<{ items: typeof quizzes }>(`${teacherLibrary}/quiz-sources?q=${encodeURIComponent(q)}`);
            setQuizzes(data.items);
        } catch (error) { setStatus(error instanceof Error ? error.message : 'Could not load quizzes.'); }
        finally { setLoadingQuizzes(false); }
    }

    async function save(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        setBusy(true);
        setStatus('');
        try {
            const data = {
                ...revision,
                source: kind === 'QUIZ_QUESTION' ? 'QUIZ_REFERENCE' : kind === 'VIDEO' ? 'TEACHER_REFERENCE' : revision.source,
                publishable: kind === 'QUIZ_QUESTION' ? false : revision.publishable,
                body: inlineKinds.includes(kind) ? revision.body : undefined,
                videoPlatformId: videoKinds.includes(kind) ? revision.videoPlatformId : undefined,
                managedVideoId: videoKinds.includes(kind) ? revision.managedVideoId : undefined,
                checkedTiming: videoKinds.includes(kind) ? revision.checkedTiming : undefined,
                startSeconds: videoKinds.includes(kind) ? revision.startSeconds : undefined,
                endSeconds: videoKinds.includes(kind) ? revision.endSeconds : undefined,
            };
            if (initial) {
                await api.post(`${teacherLibrary}/resources/${initial.id}/revisions`, data, { headers: versionHeader(initial.version) });
                onSaved(initial.id);
                return;
            }
            const metadata = {
                kind, revision: data, retentionDays: Number(values.get('retentionDays')),
                quizId: kind === 'QUIZ_QUESTION' ? values.get('quizId') : undefined,
                quizQuestionId: kind === 'QUIZ_QUESTION' ? values.get('quizQuestionId') : undefined,
            };
            let body: unknown = metadata;
            if (fileKinds.includes(kind) && file) {
                const form = new FormData();
                form.append('metadata', JSON.stringify(metadata));
                form.append('file', file);
                body = form;
            }
            const result = await api.post<{ id: string }>(`${teacherLibrary}/resources`, body, { headers: { 'Idempotency-Key': key } });
            onSaved(result.id);
        } catch (error) { setStatus(error instanceof Error ? error.message : 'Could not save the resource.'); }
        finally { setBusy(false); }
    }

    return <TeacherSurface className="p-4">
        <form onSubmit={save} className="space-y-4">
            <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
                {!initial && <label className="text-sm">Resource type
                    <select className={control} value={kind} onChange={event => {
                        setKind(event.target.value as Kind); setFile(undefined); setKey(crypto.randomUUID());
                        if (event.target.value === 'QUIZ_QUESTION') void loadQuizzes('');
                    }}>{(managedVideoId ? kinds.filter(item => videoKinds.includes(item)) : kinds).map(item => <option key={item} value={item}>{kindLabels[item]}</option>)}</select>
                </label>}
                <label className="text-sm">Syllabus context
                    <select className={control} required value={revision.contextId} onChange={event => patch({ contextId: event.target.value })}>
                        <option value="">Select syllabus context</option>
                        {contexts.map(item => <option key={item.id} value={item.id}>{item.grade} · {item.subject} · {item.textbook} · {item.edition} · {item.academicYear}</option>)}
                    </select>
                </label>
                {Object.entries(textFields).map(([field, label]) => {
                    const name = field as keyof typeof textFields;
                    return <label key={name} className="text-sm">{label}<input className={control} value={revision[name]}
                        onChange={event => patch({ [name]: event.target.value })} required={['title', 'language', 'permissionRef'].includes(name)}
                        maxLength={name === 'description' ? 2000 : name === 'permissionRef' ? 300 : 160} /></label>;
                })}
                {youtubeLibraryEnabled() && videoKinds.includes(kind) && <label className="text-sm">Teacher-authored playlist label
                    <input className={control} value={revision.playlistLabel ?? ''} maxLength={100}
                        onChange={event => patch({ playlistLabel: event.target.value })} />
                </label>}
                {!['QUIZ_QUESTION', 'VIDEO'].includes(kind) && <label className="text-sm">Source rights
                    <select className={control} value={revision.source} onChange={event => patch({ source: event.target.value })}>
                        <option value="INSTITUTE_CREATED">Institute-created or teacher-supplied</option><option value="LICENSED">Licensed material</option>
                    </select>
                </label>}
                {!initial && <label className="text-sm">Retain for days<input name="retentionDays" type="number" className={control} min={1} max={3650} defaultValue={365} required /></label>}
                {!initial && fileKinds.includes(kind) && <label className="text-sm sm:col-span-2">Source file
                    <input className={control} key={kind} type="file" required
                        accept={kind === 'PDF' ? 'application/pdf' : kind === 'TEXT' ? 'text/plain' : 'image/png,image/jpeg'}
                        onChange={event => { setFile(event.target.files?.[0]); setKey(crypto.randomUUID()); }} />
                </label>}
                {!initial && kind === 'QUIZ_QUESTION' && <>
                    <label className="text-sm">Find a quiz by title<input className={control} maxLength={100} value={quizQuery}
                        onChange={event => setQuizQuery(event.target.value)} /></label>
                    <TeacherButton className="self-end" variant="quiet" loading={loadingQuizzes}
                        onClick={() => loadQuizzes(quizQuery)}>Find quizzes</TeacherButton>
                    <label className="text-sm">Quiz
                        <select className={control} name="quizId" value={quizId} required onChange={event => {
                            setQuizId(event.target.value); setKey(crypto.randomUUID());
                        }}>
                            <option value="">Select quiz</option>
                            {quizzes.map(quiz => <option key={quiz.id} value={quiz.id}>{quiz.title}</option>)}
                        </select>
                    </label>
                    <label className="text-sm">Existing question
                        <select className={control} name="quizQuestionId" key={quizId} required onChange={() => setKey(crypto.randomUUID())}>
                            <option value="">Select question</option>
                            {quizzes.find(quiz => quiz.id === quizId)?.questions.map(question => <option key={question.id} value={question.id}>
                                {question.questionText.slice(0, 180)}
                            </option>)}
                        </select>
                    </label>
                </>}
                {inlineKinds.includes(kind) && <label className="text-sm sm:col-span-2">Content
                    <textarea className={control} rows={6} maxLength={24000} required value={revision.body ?? ''} onChange={event => patch({ body: event.target.value })} />
                </label>}
                {videoKinds.includes(kind) && <>
                    {revision.managedVideoId
                        ? <p className="self-center text-sm">Linked to the synchronized video. Use your own title, description and transcript.</p>
                        : <label className="text-sm">YouTube video ID<input className={control} maxLength={11} required value={revision.videoPlatformId ?? ''}
                            onChange={event => patch({ videoPlatformId: event.target.value })} /></label>}
                    {(['startSeconds', 'endSeconds'] as const).map(field => <label key={field} className="text-sm">{field === 'startSeconds' ? 'Checked start, seconds' : 'Checked end, seconds'}
                        <input className={control} type="number" min={0} value={revision[field] ?? ''} required={kind === 'ANNOTATION'}
                            onChange={event => patch({ [field]: event.target.value === '' ? undefined : Number(event.target.value), checkedTiming: false })} />
                    </label>)}
                    {revision.managedVideoId && (revision.startSeconds != null || revision.endSeconds != null) &&
                        <label className="flex min-h-11 items-center gap-2 text-sm sm:col-span-2">
                            <input type="checkbox" checked={revision.checkedTiming ?? false} required
                                onChange={event => patch({ checkedTiming: event.target.checked })} /> I checked this time range against the lecture
                        </label>}
                </>}
                <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={revision.searchable}
                    onChange={event => patch({ searchable: event.target.checked })} /> Authorize keyword indexing</label>
                {kind !== 'QUIZ_QUESTION' && <label className="flex min-h-11 items-center gap-2 text-sm">
                    <input type="checkbox" checked={revision.publishable} onChange={event => patch({ publishable: event.target.checked })} />
                    Authorize student distribution</label>}
            </fieldset>
            {youtubeLibraryEnabled() && videoKinds.includes(kind) && <div className="space-y-2">
                <TeacherButton variant="secondary" onClick={suggest} loading={suggesting}
                    disabled={!revision.title.trim() && !revision.description.trim() && !revision.playlistLabel?.trim()}>Suggest from my text</TeacherButton>
                {suggestion && <div className="space-y-2 text-sm" aria-live="polite">
                    {Object.keys(suggestion.values).length ? <p>{Object.entries(suggestion.values).map(([key, value]) => `${key} ${value}`).join(' · ')}</p>
                        : <p>No unambiguous identifiers found.</p>}
                    {!!suggestion.ambiguous.length && <p>Review conflicting values for {suggestion.ambiguous.join(', ')}.</p>}
                    {(suggestion.values.chapter || suggestion.values.exercise || suggestion.values.question) &&
                        <TeacherButton variant="quiet" onClick={() => {
                            const { chapter, exercise, question } = suggestion.values;
                            patch({ chapter: chapter ?? revision.chapter, exercise: exercise ?? revision.exercise, question: question ?? revision.question });
                            setSuggestion(undefined);
                        }}>Use suggested identifiers</TeacherButton>}
                </div>}
            </div>}
            {status && <TeacherFeedback kind="error" title="Resource could not be saved" description={status} />}
            <TeacherButton type="submit" loading={busy}>{initial ? 'Save new revision' : 'Save resource'}</TeacherButton>
        </form>
    </TeacherSurface>;
}
