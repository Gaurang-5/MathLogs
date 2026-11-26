import { z } from 'zod';
import { LibraryError } from '../learning/contract';

export const videoIdPattern = /^[A-Za-z0-9_-]{11}$/;
export const channelId = z.string().regex(/^UC[A-Za-z0-9_-]{22}$/);
export const playlistId = z.string().regex(/^[A-Za-z0-9_-]{12,96}$/);
const handle = /^@[\p{L}\p{M}\p{N}_.-]{3,30}$/u;
export type ChannelRef = { type: 'id' | 'handle' | 'username'; value: string };

export function parseChannelRef(input: string): ChannelRef {
    const value = input.trim();
    if (channelId.safeParse(value).success) return { type: 'id', value };
    if (handle.test(value)) return { type: 'handle', value };
    try {
        const url = new URL(value);
        if (url.protocol !== 'https:' || url.username || url.password || url.port ||
            !['www.youtube.com', 'youtube.com', 'm.youtube.com'].includes(url.hostname)) throw new Error();
        const [first, second, extra] = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
        if (extra) throw new Error();
        if (first === 'channel' && channelId.safeParse(second).success) return { type: 'id', value: second };
        if (first === 'user' && /^[A-Za-z0-9_-]{3,40}$/.test(second ?? '')) return { type: 'username', value: second };
        if (!second && handle.test(first ?? '')) return { type: 'handle', value: first };
    } catch { /* Use a single public validation error. */ }
    throw new LibraryError(422, 'Enter a YouTube channel ID, handle or supported HTTPS channel URL.');
}

export const channelSnapshot = z.object({
    id: channelId,
    title: z.string().max(200),
    uploadsId: playlistId,
});
export const playlistSnapshot = z.object({ id: playlistId, title: z.string().max(200) });
export const playlistVideo = z.object({ id: z.string().regex(videoIdPattern), position: z.number().int().min(0).max(1_000_000) });
export const videoSnapshot = z.object({
    id: z.string().regex(videoIdPattern), channelId, title: z.string().max(200), description: z.string().max(5000),
    durationSeconds: z.number().int().min(0).max(3_600_000).nullable(),
    publicVideo: z.boolean(), embeddable: z.boolean(), madeForKids: z.boolean().nullable(),
});

export type ChannelSnapshot = z.infer<typeof channelSnapshot>;
export type PlaylistSnapshot = z.infer<typeof playlistSnapshot>;
export type ChannelVideo = z.infer<typeof videoSnapshot>;
export type PlaylistVideo = z.infer<typeof playlistVideo>;
export type Page<T> = { items: T[]; next?: string };
export type ProviderErrorCode = 'TRANSIENT' | 'RATE_LIMIT' | 'PROVIDER_QUOTA' | 'DAILY_QUOTA' | 'AUTH_REVOKED' | 'NOT_FOUND' | 'INVALID_RESPONSE' | 'LIMIT' | 'TIMEOUT';

export class YouTubeError extends Error {
    constructor(readonly code: ProviderErrorCode, readonly retryAfterSeconds?: number) { super(code); }
}

export interface YouTubeProvider {
    mode: 'FIXTURE' | 'OFFICIAL';
    channel(ref: ChannelRef, signal: AbortSignal): Promise<ChannelSnapshot | null>;
    playlists(id: string, next: string | undefined, signal: AbortSignal): Promise<Page<PlaylistSnapshot>>;
    entries(playlist: string, next: string | undefined, signal: AbortSignal): Promise<Page<PlaylistVideo>>;
    videos(ids: string[], signal: AbortSignal): Promise<ChannelVideo[]>;
}
