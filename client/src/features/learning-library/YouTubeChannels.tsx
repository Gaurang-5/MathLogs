import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { TeacherButton, TeacherFeedback, TeacherSection, TeacherSurface } from '../../components/teacher-ui';
import { api } from '../../utils/api';
import { teacherLibrary } from './api';
import { control } from './ResourceEditor';

const base = `${teacherLibrary}/youtube/channels`;
type Channel = {
    id: string; label: string; displayTitle: string | null; authority: 'PUBLIC_REGISTERED' | 'ADMIN_ATTESTED';
    state: 'CONNECTED' | 'REVOKED' | 'DISCONNECTED' | 'EXPIRED'; syncedAt: string | null;
    job: { state: string; errorCode: string | null } | null;
};
type ImportedVideo = { id: string; label: string; description: string | null; durationSeconds: number | null; available: boolean };
type Content = { videos: ImportedVideo[]; playlists: Array<{ id: string; displayTitle: string }>; nextOffset: number | null };
const jobLabels: Record<string, string> = {
    QUEUED: 'Queued', RUNNING: 'Synchronizing', SUCCEEDED: 'Synchronized', FAILED: 'Failed', CANCELLED: 'Cancelled',
};
const errorLabels: Record<string, string> = {
    DAILY_QUOTA: 'Daily fixture quota reached', PROVIDER_QUOTA: 'Provider quota reached', RATE_LIMIT: 'Provider rate limit',
    TIMEOUT: 'Provider timed out', TRANSIENT: 'Provider temporarily unavailable', AUTH_REVOKED: 'Authorization revoked',
    INVALID_RESPONSE: 'Invalid provider response', LIMIT: 'Synchronization limit reached', NOT_FOUND: 'Channel unavailable',
};

export default function YouTubeChannels({ admin, canMap, onMap, onBack }: {
    admin: boolean; canMap: boolean; onMap: (id: string) => void; onBack: () => void;
}) {
    const [channels, setChannels] = useState<Channel[]>([]);
    const [selected, setSelected] = useState('');
    const [content, setContent] = useState<Content>();
    const [query, setQuery] = useState('');
    const [playlist, setPlaylist] = useState('');
    const [applied, setApplied] = useState({ query: '', playlist: '' });
    const [preview, setPreview] = useState('');
    const [confirm, setConfirm] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const channel = channels.find(item => item.id === selected);

    const request = useCallback(async (task: () => Promise<void>) => {
        setBusy(true);
        setError('');
        try { await task(); }
        catch (reason) { setError(reason instanceof Error ? reason.message : 'The YouTube request could not be completed.'); }
        finally { setBusy(false); }
    }, []);

    const list = useCallback(async () => { setChannels(await api.get<Channel[]>(base)); }, []);
    useEffect(() => { void request(list); }, [request, list]);

    async function load(id: string, q = '', playlistId = '', offset = 0) {
        const params = new URLSearchParams({ q, offset: String(offset) });
        if (playlistId) params.set('playlist', playlistId);
        const next = await api.get<Content>(`${base}/${id}/content?${params}`);
        setApplied({ query: q, playlist: playlistId });
        setContent(previous => ({ ...next, videos: offset ? [...(previous?.videos ?? []), ...next.videos] : next.videos }));
    }

    function register(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const form = event.currentTarget;
        const input = new FormData(form);
        void request(async () => {
            const attestation = String(input.get('attestation') ?? '').trim();
            await api.post(base, { reference: input.get('reference'), label: input.get('label'), ...(attestation ? { attestation } : {}) });
            await list();
            form.reset();
        });
    }

    return <TeacherSection title="YouTube channels" actions={<TeacherButton variant="quiet" onClick={onBack}>Back to resources</TeacherButton>}>
        <p className="text-sm text-app-text-secondary">This connector uses sample data. Public registration leaves ownership and publishing permission unverified.</p>
        {error && <TeacherFeedback kind="error" title="Channel request failed" description={error} />}
        {admin && <TeacherSurface className="p-4">
            <form onSubmit={register} className="grid items-end gap-3 sm:grid-cols-2">
                <label className="text-sm">Channel URL, ID or handle<input name="reference" className={control} placeholder="@mathlogs-fixture-a" maxLength={220} required /></label>
                <label className="text-sm">Institute channel label<input name="label" className={control} maxLength={100} required /></label>
                <label className="text-sm sm:col-span-2">Channel permission reference, if confirmed
                    <input name="attestation" className={control} minLength={3} maxLength={300} />
                </label>
                <TeacherButton type="submit" loading={busy}>Register channel</TeacherButton>
            </form>
        </TeacherSurface>}
        <TeacherSurface className="space-y-3 p-4">
            <label className="block text-sm">Registered channel
                <select className={control} value={selected} disabled={busy} onChange={event => {
                    const id = event.target.value;
                    setSelected(id); setContent(undefined); setPlaylist(''); setQuery(''); setPreview(''); setConfirm(false);
                    if (channels.find(item => item.id === id)?.state === 'CONNECTED') void request(() => load(id));
                }}>
                    <option value="">Select a channel</option>
                    {channels.map(item => <option key={item.id} value={item.id}>{item.label}{item.state === 'CONNECTED' ? '' : ` · ${item.state.toLowerCase()}`}</option>)}
                </select>
            </label>
            {channel && <>
                <p className="text-sm">{channel.authority === 'PUBLIC_REGISTERED' ? 'Public registration · authorization unconfirmed' : 'Permission attested by an institute administrator · ownership unverified'}</p>
                {channel.displayTitle && <p className="text-sm">YouTube display data (synthetic) · {channel.displayTitle}</p>}
                <p className="text-sm" aria-live="polite">{channel.state !== 'CONNECTED' ? channel.state.toLowerCase() : channel.job ? jobLabels[channel.job.state] ?? channel.job.state : channel.syncedAt ? 'Synchronized' : 'Awaiting first synchronization'}
                    {channel.job?.errorCode && ` · ${errorLabels[channel.job.errorCode] ?? 'Provider error'}`}
                    {channel.syncedAt && ` · ${new Date(channel.syncedAt).toLocaleString()}`}</p>
                <div className="flex flex-wrap gap-2">
                    <TeacherButton variant="secondary" disabled={busy} onClick={() => request(async () => {
                        await list();
                        if (channel.state === 'CONNECTED') await load(selected, query, playlist);
                    })}>Refresh status</TeacherButton>
                    {admin && channel.state === 'CONNECTED' && <>
                        <TeacherButton loading={busy} disabled={['QUEUED', 'RUNNING'].includes(channel.job?.state ?? '')} onClick={() => request(async () => {
                            await api.post(`${base}/${selected}/sync`, {}, { headers: { 'Idempotency-Key': crypto.randomUUID() } });
                            await list();
                        })}>Synchronize</TeacherButton>
                        <TeacherButton variant="destructive" disabled={busy} onClick={() => setConfirm(!confirm)}>Disconnect</TeacherButton>
                    </>}
                </div>
                {confirm && <TeacherFeedback kind="warning" title="Disconnect this channel and remove its synchronized data"
                    action={<TeacherButton variant="destructive" loading={busy} onClick={() => request(async () => {
                        await api.delete(`${base}/${selected}`);
                        setContent(undefined); setConfirm(false);
                        await list();
                    })}>Confirm disconnection</TeacherButton>} />}
            </>}
        </TeacherSurface>
        {channel?.state === 'CONNECTED' && content && <>
            <TeacherSurface className="p-4">
                <form className="grid items-end gap-3 sm:grid-cols-3" onSubmit={event => {
                    event.preventDefault(); void request(() => load(selected, query, playlist));
                }}>
                    <label className="text-sm">Search YouTube display data<input className={control} value={query} maxLength={100}
                        onChange={event => setQuery(event.target.value)} /></label>
                    <label className="text-sm">YouTube playlists<select className={control} value={playlist} onChange={event => setPlaylist(event.target.value)}>
                        <option value="">All playlists</option>{content.playlists.map(item => <option value={item.id} key={item.id}>{item.displayTitle}</option>)}
                    </select></label>
                    <TeacherButton type="submit" variant="secondary" loading={busy}>Search imports</TeacherButton>
                </form>
            </TeacherSurface>
            {!content.videos.length && <TeacherFeedback kind="empty" title="No matching imports" />}
            {content.videos.map(item => <TeacherSurface key={item.id} className="space-y-2 p-4">
                <p className="font-semibold">{item.label}</p>
                <p className="text-sm text-app-text-secondary">YouTube display data (synthetic){item.durationSeconds != null && ` · ${item.durationSeconds} seconds`}</p>
                <div className="flex flex-wrap gap-2">
                    <TeacherButton variant="quiet" onClick={() => setPreview(preview === item.id ? '' : item.id)}>Preview</TeacherButton>
                    <TeacherButton variant="secondary" disabled={!item.available || !canMap || channel.authority !== 'ADMIN_ATTESTED'}
                        onClick={() => onMap(item.id)}>Map to syllabus</TeacherButton>
                </div>
                {preview === item.id && <div className="space-y-1 text-sm">
                    <p>{item.description}</p>
                    <p>{item.available ? 'Sample preview. Playback is disabled for fixtures.' : 'This video is unavailable for student access.'}</p>
                </div>}
            </TeacherSurface>)}
            {content.nextOffset != null && <TeacherButton variant="secondary" loading={busy}
                onClick={() => request(() => load(selected, applied.query, applied.playlist, content.nextOffset ?? 0))}>Load more</TeacherButton>}
        </>}
    </TeacherSection>;
}
