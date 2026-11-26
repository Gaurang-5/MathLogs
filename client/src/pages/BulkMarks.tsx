import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { ArrowLeft, Printer, Upload } from 'lucide-react';
import { useNavigate, useParams } from 'react-router-dom';
import Layout from '../components/Layout';
import { TeacherButton, TeacherFeedback, TeacherPage, TeacherSection, TeacherSurface } from '../components/teacher-ui';
import { api } from '../utils/api';
import { REGISTER } from '../features/bulk-marks/registerLayout';
import { loadRegisterPhoto, printableRegister, readRegisterPhoto } from '../features/bulk-marks/registerImage';
import { rankRegisterStudents, type MatchStudent } from '../features/bulk-marks/rosterMatching';
import './bulkMarksPrint.css';

type Student = MatchStudent & { batches: string[]; priorScore: number | null; snapshot: string };
type Review = {
    exam: { id: string; name: string; className: string | null; maxMarks: number };
    roster: Student[]; review: string; scoreOcrEnabled: boolean;
};
type Outcome = { row: number; status: 'saved' | 'already_saved' | 'conflict' | 'failed'; message?: string };
type Row = {
    row: number; name: string; identifier: string; studentId: string; score: string;
    overwrite: boolean; approved: boolean; removed: boolean; state?: 'read' | 'blank' | 'uncertain'; outcome?: Outcome;
};
const emptyRows = () => Array.from({ length: REGISTER.rows }, (_, n): Row => ({
    row: n + 1, name: '', identifier: '', studentId: '', score: '', overwrite: false, approved: false, removed: false,
}));
const field = 'min-h-11 w-full rounded-xl border border-app-border bg-app-surface-opaque px-3 text-sm text-app-text';
const messageOf = (error: unknown) => error instanceof Error ? error.message : 'Try again.';
const isSaved = (row: Row) => row.outcome?.status === 'saved' || row.outcome?.status === 'already_saved';
const scoreValid = (score: string, max: number) => /^\d+(\.\d+)?$/.test(score.trim()) && Number(score) <= max;

export default function BulkMarks() {
    const { id } = useParams();
    const navigate = useNavigate();
    const endpoint = `/tests/${encodeURIComponent(id ?? '')}/bulk-marks`;
    const enabled = import.meta.env.VITE_BULK_MARKS_ENABLED === 'true';
    const [review, setReview] = useState<Review>();
    const [rows, setRows] = useState(emptyRows);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');
    const [summary, setSummary] = useState('');
    const [readyToImport, setReadyToImport] = useState(false);
    const [photo, setPhoto] = useState<Awaited<ReturnType<typeof loadRegisterPhoto>>>();
    const [scan, setScan] = useState<Awaited<ReturnType<typeof readRegisterPhoto>>>();
    const [anchors, setAnchors] = useState<Array<{ x: number; y: number }>>([]);
    const upload = useRef<HTMLInputElement>(null);
    const camera = useRef<HTMLInputElement>(null);
    const accessGeneration = useRef(0);
    const [printImage, setPrintImage] = useState('');

    useEffect(() => {
        if (printImage) {
            const timer = window.setTimeout(() => window.print(), 200);
            return () => window.clearTimeout(timer);
        }
    }, [printImage]);

    useEffect(() => {
        if (!id || !enabled) {
            setError('Bulk marks are unavailable.');
            setLoading(false);
            return;
        }
        let active = true;
        api.get<Review>(endpoint).then(value => { if (active) setReview(value); })
            .catch(reason => { if (active) setError(messageOf(reason)); })
            .finally(() => { if (active) setLoading(false); });
        return () => { active = false; accessGeneration.current++; };
    }, [enabled, endpoint, id]);

    const byId = useMemo(() => new Map(review?.roster.map(student => [student.id, student])), [review]);
    const selectedCounts = new Map<string, number>();
    for (const row of rows) {
        if (!row.removed && row.studentId) selectedCounts.set(row.studentId, (selectedCounts.get(row.studentId) ?? 0) + 1);
    }
    const approved = rows.filter(row => row.approved && !row.removed && !isSaved(row));
    const canImport = Boolean(approved.length && approved.every(row =>
        byId.has(row.studentId) && selectedCounts.get(row.studentId) === 1 && scoreValid(row.score, review?.exam.maxMarks ?? 0) &&
        (byId.get(row.studentId)?.priorScore == null || row.overwrite),
    ));

    function update(rowNumber: number, patch: Partial<Row>) {
        setReadyToImport(false);
        setRows(current => current.map(row => row.row === rowNumber ? { ...row, ...patch } : row));
    }

    async function refresh() {
        setBusy('Refreshing roster');
        setError('');
        try {
            const value = await api.get<Review>(endpoint);
            setReview(value);
            setRows(current => current.map(row => isSaved(row) ? row : { ...row, overwrite: false, approved: false, outcome: undefined }));
            setReadyToImport(false);
        } catch (reason) { setError(messageOf(reason)); }
        finally { setBusy(''); }
    }

    async function preparePhoto(file: File) {
        const generation = ++accessGeneration.current;
        setBusy('Preparing register');
        setError('');
        try {
            const [image, currentReview] = await Promise.all([loadRegisterPhoto(file), api.get<Review>(endpoint)]);
            if (generation !== accessGeneration.current) return;
            setReview(currentReview);
            setScan(undefined);
            setAnchors([]);
            setRows(emptyRows());
            setReadyToImport(false);
            setSummary('');
            setPhoto(image);
            await alignPhoto(image.raster, undefined, generation);
        } catch (reason) {
            if (generation === accessGeneration.current) setError(messageOf(reason));
        } finally {
            if (generation === accessGeneration.current) setBusy('');
        }
    }

    async function alignPhoto(raster: ImageData, points?: typeof anchors, generation = accessGeneration.current) {
        const result = await readRegisterPhoto(raster, points);
        if (generation !== accessGeneration.current) return;
        setScan(result);
        if (result) {
            setRows(current => current.map((row, index) => !row.studentId && !isSaved(row) ?
                { ...row, name: row.name || result.identity[index].name, identifier: row.identifier || result.identity[index].identifier }
                : row,
            ));
        }
    }

    async function placeAnchor(event: MouseEvent<HTMLImageElement>) {
        if (!photo || busy || scan) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        const points = [...anchors, {
            x: (event.clientX - bounds.left) * photo.raster.width / bounds.width,
            y: (event.clientY - bounds.top) * photo.raster.height / bounds.height,
        }];
        setAnchors(points);
        if (points.length === 4) {
            setBusy('Aligning register');
            try { await alignPhoto(photo.raster, points); setError(''); }
            catch (reason) { setError(messageOf(reason)); setAnchors([]); }
            finally { setBusy(''); }
        }
    }

    async function readScores() {
        if (!review || !scan) return;
        setBusy('Reading score cells');
        setError('');
        try {
            const data = await api.post<{ rows: Array<{ row: number; score: number | null; state: 'read' | 'blank' | 'uncertain' }> }>(
                `${endpoint}/extract`, { review: review.review, scoreStrip: scan.scoreStrip.split(',')[1] }, { timeoutMs: 17_000 },
            );
            setRows(current => current.map(row => {
                if (isSaved(row) || row.score) return row;
                const result = data.rows.find(cell => cell.row === row.row);
                return result ? { ...row, score: result.score === null ? '' : String(result.score), state: result.state, approved: false } : row;
            }));
            setReadyToImport(false);
        } catch (reason) { setError(messageOf(reason)); }
        finally { setBusy(''); }
    }

    async function save() {
        if (!canImport || !review || !readyToImport || busy) return;
        setBusy('Saving reviewed marks');
        setError('');
        setSummary('');
        try {
            const data = await api.post<{ results: Outcome[] }>(`${endpoint}/commit`, {
                review: review.review, confirmed: true,
                rows: approved.map(row => ({
                    row: row.row, studentId: row.studentId, score: Number(row.score),
                    snapshot: byId.get(row.studentId)?.snapshot, overwrite: row.overwrite,
                })),
            }, { timeoutMs: 28_000 });
            const outcomes = new Map(data.results.map(value => [value.row, value]));
            setRows(current => current.map(row => outcomes.has(row.row) ? { ...row, outcome: outcomes.get(row.row) } : row));
            const saved = data.results.filter(result => ['saved', 'already_saved'].includes(result.status)).length;
            setSummary(`${saved} of ${data.results.length} selected marks saved.`);
        } catch (reason) {
            setError(`${messageOf(reason)} Retry the same selection if the import status is unknown.`);
        } finally {
            setReadyToImport(false);
            setBusy('');
        }
    }

    return <Layout>
        <TeacherPage title="Bulk marks" description={review?.exam.name} actions={
            <TeacherButton variant="quiet" icon={<ArrowLeft size={16} />} onClick={() => navigate(`/tests/${id ?? ''}`)}>Exam results</TeacherButton>
        }>
            {loading && <TeacherFeedback kind="loading" title="Loading exam roster" />}
            {error && <TeacherFeedback kind="error" title="Bulk marks need attention" description={error}
                action={!review && enabled && id && <TeacherButton variant="secondary" onClick={refresh} loading={Boolean(busy)}>Retry</TeacherButton>} />}
            {review && <fieldset disabled={Boolean(busy)} className="min-w-0 space-y-6">
                <TeacherSection title="Register" actions={<>
                    <TeacherButton variant="secondary" icon={<Printer size={16} />} onClick={() => {
                        if (printImage) window.print();
                        else setPrintImage(printableRegister(review.exam));
                    }}>Print template</TeacherButton>
                    <TeacherButton variant="secondary" icon={<Upload size={16} />} onClick={() => upload.current?.click()}>Upload photo</TeacherButton>
                    <TeacherButton variant="quiet" onClick={() => camera.current?.click()}>Take photo</TeacherButton>
                    <input ref={upload} hidden type="file" accept="image/jpeg,image/png,image/webp" onChange={event => {
                        const image = event.target.files?.[0];
                        event.target.value = '';
                        if (image) void preparePhoto(image);
                    }} />
                    <input ref={camera} hidden type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={event => {
                        const image = event.target.files?.[0];
                        event.target.value = '';
                        if (image) void preparePhoto(image);
                    }} />
                </>}>
                    <TeacherSurface className="space-y-3 p-4">
                        <p className="text-sm text-app-text-secondary">Use the printed 10-row template and photograph all four markers. A new photo starts a fresh review.</p>
                        {photo && <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                            <div>
                                {!scan && !busy && <p className="mb-2 text-sm text-app-text">Select the printed markers in order from largest to smallest. {anchors.length} of 4 selected.</p>}
                                <img className="max-h-96 rounded-lg border border-app-border object-contain" src={photo.preview}
                                    alt="Original register photo. Use Upload photo to retake if automatic alignment fails."
                                    onClick={placeAnchor} />
                                {!scan && !busy && anchors.length > 0 && <TeacherButton variant="quiet" onClick={() => setAnchors([])}>Reset markers</TeacherButton>}
                            </div>
                            {scan && <div className="space-y-2">
                                <img className="max-h-96 rounded-lg border border-app-border object-contain" src={scan.page} alt="Aligned register" />
                                {scan.warning && <p className="text-sm text-app-text-secondary">{scan.warning}</p>}
                                {!scan.nameOcrAvailable && <p className="text-sm text-app-text-secondary">This browser could not read names on device. Type the names or select students from the roster.</p>}
                                {review.scoreOcrEnabled && !scan.warning && <details className="text-sm">
                                    <summary className="min-h-11 cursor-pointer py-3">Preview score crop for Gemini</summary>
                                    <img className="max-h-52" src={scan.scoreStrip} alt="Only the score cells that will be sent" />
                                    <TeacherButton variant="secondary" onClick={readScores}>Read score cells</TeacherButton>
                                </details>}
                            </div>}
                        </div>}
                    </TeacherSurface>
                </TeacherSection>
                <TeacherSection title="Review marks" description={`Maximum ${review.exam.maxMarks}. Select a student and approve each row you want to import.`}
                    actions={<TeacherButton variant="quiet" onClick={refresh}>Refresh roster</TeacherButton>}>
                    <div className="space-y-2">
                        {rows.map(row => {
                            const match = rankRegisterStudents(row.name, row.identifier, review.roster);
                            const selected = byId.get(row.studentId);
                            const duplicate = (selectedCounts.get(row.studentId) ?? 0) > 1;
                            const invalid = Boolean(row.score) && !scoreValid(row.score, review.exam.maxMarks);
                            const locked = isSaved(row);
                            const suggested = new Set(match.candidates.map(candidate => candidate.student.id));
                            return <TeacherSurface key={row.row} className="p-3">
                                <div className="flex items-center justify-between gap-2">
                                    <p className="text-sm font-semibold">Row {row.row}</p>
                                    {!locked && <TeacherButton variant="quiet" size="sm" onClick={() => update(row.row, { removed: !row.removed, approved: false })}>{row.removed ? 'Restore' : 'Skip'}</TeacherButton>}
                                </div>
                                {!row.removed && <fieldset disabled={locked || Boolean(busy)} className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1.35fr_6rem]">
                                    <label className="text-xs text-app-text-secondary">Register name
                                        <input className={field} value={row.name} maxLength={100} onChange={event => update(row.row, { name: event.target.value, studentId: '', approved: false, overwrite: false })} />
                                    </label>
                                    <label className="text-xs text-app-text-secondary">Roll / student ID
                                        <input className={field} value={row.identifier} maxLength={100} onChange={event => update(row.row, { identifier: event.target.value, studentId: '', approved: false, overwrite: false })} />
                                    </label>
                                    <label className="min-w-0 text-xs text-app-text-secondary">Student match
                                        <select className={field} value={row.studentId} aria-invalid={duplicate || undefined} onChange={event => update(row.row, { studentId: event.target.value, overwrite: false, approved: false })}>
                                            <option value="">Select student</option>
                                            {match.candidates.length > 0 && <optgroup label={match.ambiguous ? 'Ambiguous matches' : 'Suggested matches'}>
                                                {match.candidates.map(({ student, evidence }) => <option value={student.id} key={student.id}>
                                                    {student.name} · {student.identifier || student.batches.join(', ') || 'Prior result'} · {evidence.join(', ')}
                                                </option>)}
                                            </optgroup>}
                                            <optgroup label="Exam roster">
                                                {review.roster.filter(student => !suggested.has(student.id)).map(student => <option value={student.id} key={student.id}>
                                                    {student.name} · {student.identifier || student.batches.join(', ') || 'Prior result'}
                                                </option>)}
                                            </optgroup>
                                        </select>
                                    </label>
                                    <label className="text-xs text-app-text-secondary">Score
                                        <input className={field} inputMode="decimal" value={row.score} maxLength={15} aria-invalid={invalid || undefined}
                                            onChange={event => update(row.row, { score: event.target.value, state: undefined, approved: false })} />
                                    </label>
                                    {match.ambiguous && !selected && <p className="text-sm text-app-text-secondary sm:col-span-full">Several students match. Choose the student after checking the register.</p>}
                                    {duplicate && <p className="text-sm text-danger sm:col-span-full">This student is selected on more than one row.</p>}
                                    {invalid && <p className="text-sm text-danger sm:col-span-full">Enter a score from 0 to {review.exam.maxMarks}.</p>}
                                    {!row.score && row.state === 'uncertain' && <p className="text-sm text-app-text-secondary sm:col-span-full">Score unclear. Enter it after checking the photo.</p>}
                                    {selected?.priorScore != null && <label className="flex min-h-11 items-center gap-2 text-sm sm:col-span-full">
                                        <input type="checkbox" checked={row.overwrite} onChange={event => update(row.row, { overwrite: event.target.checked, approved: false })} />
                                        Replace existing score of {selected.priorScore}
                                    </label>}
                                    {!locked && <label className="flex min-h-11 items-center gap-2 text-sm sm:col-span-full">
                                        <input type="checkbox" checked={row.approved} disabled={!selected || duplicate || !scoreValid(row.score, review.exam.maxMarks) || (selected.priorScore != null && !row.overwrite)}
                                            onChange={event => update(row.row, { approved: event.target.checked })} /> Approve row
                                    </label>}
                                </fieldset>}
                                {row.outcome && <p role="status" className={`mt-2 text-sm ${locked ? 'text-success' : 'text-danger'}`}>
                                    {locked ? 'Saved' : row.outcome.message}
                                </p>}
                            </TeacherSurface>;
                        })}
                    </div>
                </TeacherSection>
                {busy && <TeacherFeedback kind="loading" title={busy} />}
                {summary && <TeacherFeedback kind={rows.some(row => ['conflict', 'failed'].includes(row.outcome?.status ?? '')) ? 'warning' : 'success'} title={summary} />}
                <TeacherSurface className="flex flex-wrap items-center justify-between gap-3 p-4">
                    <p className="text-sm text-app-text-secondary">{approved.length} rows selected</p>
                    {readyToImport ? <div className="flex flex-wrap gap-2">
                        <TeacherButton variant="quiet" onClick={() => setReadyToImport(false)}>Back to review</TeacherButton>
                        <TeacherButton onClick={save} disabled={!canImport}>Confirm and import {approved.length} {approved.length === 1 ? 'row' : 'rows'}</TeacherButton>
                    </div> : <TeacherButton onClick={() => setReadyToImport(true)} disabled={!canImport}>Review import</TeacherButton>}
                </TeacherSurface>
            </fieldset>}
            {printImage && <img className="bulk-marks-print" src={printImage} alt="" />}
        </TeacherPage>
    </Layout>;
}
