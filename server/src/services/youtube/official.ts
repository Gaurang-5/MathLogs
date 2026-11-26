import { z } from 'zod';
import { channelSnapshot, playlistSnapshot, playlistVideo, videoSnapshot, YouTubeError, type YouTubeProvider } from './provider';

// The application runtime supplies no transport. An approved future assembly must inject one.
type ApprovedReadTransport = (url: URL, signal: AbortSignal) => Promise<Response>;
const root = 'https://www.googleapis.com/youtube/v3/';
const page = z.object({ nextPageToken: z.string().min(1).max(1000).optional(), items: z.array(z.unknown()).max(50) });
const labelled = z.object({ id: z.string(), snippet: z.object({ title: z.string() }) });

export function durationInSeconds(value: unknown) {
    if (typeof value !== 'string') return null;
    const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value);
    if (!match || !match.slice(1).some(Boolean)) return null;
    const [days, hours, minutes, seconds] = match.slice(1).map(part => Number(part ?? 0));
    const total = days * 86400 + hours * 3600 + minutes * 60 + seconds;
    return Number.isSafeInteger(total) && total <= 3_600_000 ? total : null;
}

export function prepareOfficialYouTube(transport: ApprovedReadTransport): YouTubeProvider {
    async function call(resource: 'channels' | 'playlists' | 'playlistItems' | 'videos', query: Record<string, string>, signal: AbortSignal) {
        const url = new URL(resource, root);
        url.search = new URLSearchParams({ ...query, ...(['playlists', 'playlistItems'].includes(resource) ? { maxResults: '50' } : {}) }).toString();
        const result = await transport(url, signal);
        if (!result.ok) {
            const body = await result.json().catch(() => null) as { error?: { errors?: Array<{ reason?: string }> } } | null;
            const reason = body?.error?.errors?.[0]?.reason;
            const retryAfter = Number(result.headers.get('retry-after') ?? NaN);
            if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') throw new YouTubeError('PROVIDER_QUOTA');
            if (result.status === 429 || reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded') {
                throw new YouTubeError('RATE_LIMIT', Number.isFinite(retryAfter) ? Math.max(1, Math.ceil(retryAfter)) : undefined);
            }
            if (result.status >= 500) throw new YouTubeError('TRANSIENT');
            if (result.status === 401 || result.status === 403) throw new YouTubeError('AUTH_REVOKED');
            if (result.status === 404) throw new YouTubeError('NOT_FOUND');
            throw new YouTubeError('INVALID_RESPONSE');
        }
        try { return page.parse(await result.json()); } catch { throw new YouTubeError('INVALID_RESPONSE'); }
    }
    const pageQuery = (next?: string): Record<string, string> => next ? { pageToken: next } : {};
    return {
        mode: 'OFFICIAL',
        async channel(ref, signal) {
            const field = { id: 'id', handle: 'forHandle', username: 'forUsername' }[ref.type];
            const result = await call('channels', { part: 'snippet,contentDetails', [field]: ref.value,
                fields: 'items(id,snippet/title,contentDetails/relatedPlaylists/uploads)' }, signal);
            if (result.items.length !== 1) return null;
            const item = labelled.extend({ contentDetails: z.object({ relatedPlaylists: z.object({ uploads: z.string() }) }) }).parse(result.items[0]);
            return channelSnapshot.parse({ id: item.id, title: item.snippet.title.slice(0, 200), uploadsId: item.contentDetails.relatedPlaylists.uploads });
        },
        async playlists(id, next, signal) {
            const result = await call('playlists', { channelId: id, part: 'snippet', ...pageQuery(next),
                fields: 'nextPageToken,items(id,snippet/title)' }, signal);
            return { next: result.nextPageToken, items: result.items.map(raw => {
                const item = labelled.parse(raw);
                return playlistSnapshot.parse({ id: item.id, title: item.snippet.title.slice(0, 200) });
            }) };
        },
        async entries(id, next, signal) {
            const result = await call('playlistItems', { playlistId: id, part: 'snippet,contentDetails', ...pageQuery(next),
                fields: 'nextPageToken,items(snippet/position,contentDetails/videoId)' }, signal);
            return { next: result.nextPageToken, items: result.items.flatMap(raw => {
                const item = z.object({
                    snippet: z.object({ position: z.number() }), contentDetails: z.object({ videoId: z.string() }).optional(),
                }).parse(raw);
                return item.contentDetails ? [playlistVideo.parse({ id: item.contentDetails.videoId, position: item.snippet.position })] : [];
            }) };
        },
        async videos(ids, signal) {
            if (!ids.length || ids.length > 50) throw new YouTubeError('LIMIT');
            const result = await call('videos', { id: ids.join(','), part: 'snippet,status,contentDetails',
                fields: 'items(id,snippet(channelId,title,description),status(privacyStatus,embeddable,madeForKids),contentDetails(duration,regionRestriction))' }, signal);
            return result.items.map(raw => {
                const item = z.object({ id: z.string(), snippet: z.object({ channelId: z.string(), title: z.string(), description: z.string().optional() }),
                    status: z.object({ privacyStatus: z.string(), embeddable: z.boolean().optional(), madeForKids: z.boolean().optional() }),
                    contentDetails: z.object({ duration: z.string().optional(), regionRestriction: z.unknown().optional() }),
                }).parse(raw);
                return videoSnapshot.parse({ id: item.id, channelId: item.snippet.channelId, title: item.snippet.title.slice(0, 200),
                    description: item.snippet.description?.slice(0, 5000) ?? '', durationSeconds: durationInSeconds(item.contentDetails.duration),
                    publicVideo: item.status.privacyStatus === 'public', embeddable: item.status.embeddable === true && !item.contentDetails.regionRestriction,
                    madeForKids: item.status.madeForKids ?? null });
            });
        },
    };
}
