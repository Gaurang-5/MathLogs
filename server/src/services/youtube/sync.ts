import { randomUUID } from 'node:crypto';
import { type Prisma } from '@prisma/client';
import { prisma } from '../../prisma';
import type { Teacher } from '../learning/access';
import { LibraryError } from '../learning/contract';
import { serializable } from '../learning/library';
import { displaySource } from './videoPolicy';
import { configuredYouTube } from './fixture';
import {
    channelSnapshot, playlistSnapshot, playlistVideo, videoSnapshot, parseChannelRef, YouTubeError,
    type ChannelSnapshot, type ChannelVideo, type Page, type PlaylistSnapshot, type PlaylistVideo, type YouTubeProvider,
} from './provider';

const day = 86_400_000;
const maxPlaylists = 24;
const maxVideos = 500;
const maxEntries = 1200;
const maxCheckpointSteps = 120;
const leaseMillis = 35_000;
const publicJob = { id: true, channelId: true, ownerId: true, state: true, attempts: true, units: true, errorCode: true,
    createdAt: true, updatedAt: true, nextAttemptAt: true, expiresAt: true } as const;

export async function requireConnectorAdmin(tx: Prisma.TransactionClient, actor: Teacher) {
    if (!actor.admin || !await tx.admin.findFirst({ where: { id: actor.id, instituteId: actor.instituteId, role: 'INSTITUTE_ADMIN',
        institute: { status: 'ACTIVE' } }, select: { id: true } })) throw new LibraryError(403, 'An active institute administrator is required.');
}

async function audit(tx: Prisma.TransactionClient, instituteId: string, id: string, action: string,
    details: Prisma.InputJsonObject = {}) {
    await tx.systemLog.create({ data: { instituteId, entityId: id, action, details } });
}

function pacificDay(now: Date) {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
    return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)?.value).join('-');
}

async function reserve(tx: Prisma.TransactionClient, mode: YouTubeProvider['mode'], now: Date, limit: number) {
    const day = pacificDay(now);
    if (!Number.isInteger(limit) || limit < 1 || limit > 10_000) throw new YouTubeError('DAILY_QUOTA');
    await tx.learningVideoQuota.upsert({ where: { day_mode: { day, mode } }, update: {}, create: { day, mode } });
    const reserved = await tx.learningVideoQuota.updateMany({ where: { day, mode, units: { lt: limit } }, data: { units: { increment: 1 } } });
    if (!reserved.count) throw new YouTubeError('DAILY_QUOTA');
}

async function bounded<T>(work: (signal: AbortSignal) => Promise<T>, timeout = 4500) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            work(controller.signal),
            new Promise<never>((_resolve, reject) => { timer = setTimeout(() => {
                reject(new YouTubeError('TIMEOUT'));
                controller.abort();
            }, timeout); }),
        ]);
    } finally { clearTimeout(timer); }
}

type Config = { clock?: () => Date; quota?: number; timeout?: number };
const defaults = { clock: () => new Date(), quota: 400, timeout: 4500 };

export async function registerChannel(actor: Teacher, input: { reference: string; label: string; attestation?: string },
    provider: YouTubeProvider, db = prisma, config: Config = {}) {
    const { clock, quota, timeout } = { ...defaults, ...config };
    const ref = parseChannelRef(input.reference);
    await serializable(db, async tx => { await requireConnectorAdmin(tx, actor); await reserve(tx, provider.mode, clock(), quota); });
    const response = await bounded(signal => provider.channel(ref, signal), timeout);
    if (!response) throw new LibraryError(404, 'Channel not found.');
    const channel = channelSnapshot.parse(response);
    if (ref.type === 'id' && channel.id !== ref.value) throw new YouTubeError('INVALID_RESPONSE');
    const now = clock();
    return serializable(db, async tx => {
        await requireConnectorAdmin(tx, actor);
        const found = await tx.learningChannel.findFirst({ where: { instituteId: actor.instituteId, platformId: channel.id } });
        if (found && found.state !== 'CONNECTED') throw new LibraryError(409, 'A legacy channel with that ID already exists.');
        if (found && found.providerMode !== provider.mode) throw new LibraryError(409, 'The channel belongs to a different connector mode.');
        if (found) {
            if (input.attestation && found.authority === 'PUBLIC_REGISTERED') {
                await tx.learningChannel.update({ where: { id: found.id }, data: { attestation: input.attestation, authority: 'ADMIN_ATTESTED' } });
                await audit(tx, actor.instituteId, found.id, 'YOUTUBE_CHANNEL_ATTESTED', { actorId: actor.id, mode: provider.mode });
            }
            return { id: found.id, replay: true };
        }
        if (await tx.learningChannel.count({ where: { instituteId: actor.instituteId, state: 'CONNECTED', providerMode: provider.mode } }) >= 25) {
            throw new LibraryError(409, 'Disconnect a channel before adding another.');
        }
        const created = await tx.learningChannel.create({ data: {
            instituteId: actor.instituteId, createdById: actor.id, platformId: channel.id, label: input.label,
            attestation: input.attestation ?? '', authority: input.attestation ? 'ADMIN_ATTESTED' : 'PUBLIC_REGISTERED',
            displayTitle: channel.title, uploadsId: channel.uploadsId, snapshotExpiresAt: new Date(now.getTime() + 7 * day),
            state: 'CONNECTED', providerMode: provider.mode,
        }, select: { id: true } });
        await audit(tx, actor.instituteId, created.id, 'YOUTUBE_CHANNEL_REGISTERED',
            { actorId: actor.id, mode: provider.mode, assertedAuthority: Boolean(input.attestation) });
        return { ...created, replay: false };
    });
}

export async function enqueueChannelSync(actor: Teacher, channelId: string, requestKey: string, mode: YouTubeProvider['mode'], db = prisma, now = new Date()) {
    return serializable(db, async tx => {
        await requireConnectorAdmin(tx, actor);
        const channel = await tx.learningChannel.findFirst({ where: { id: channelId, instituteId: actor.instituteId,
            state: 'CONNECTED', providerMode: mode }, select: { id: true } });
        if (!channel) throw new LibraryError(404, 'Channel not found.');
        const prior = await tx.learningVideoSyncJob.findFirst({ where: { instituteId: actor.instituteId, channelId, requestKey }, select: publicJob });
        if (prior) {
            if (prior.ownerId !== actor.id) throw new LibraryError(409, 'That request key is already in use.');
            return prior;
        }
        await tx.learningVideoSyncJob.updateMany({ where: { activeChannel: channelId, expiresAt: { lte: now } },
            data: { state: 'FAILED', errorCode: 'LIMIT', activeChannel: null, checkpoint: {}, leaseToken: null, leaseUntil: null } });
        if (await tx.learningVideoSyncJob.findUnique({ where: { activeChannel: channelId }, select: { id: true } })) {
            throw new LibraryError(409, 'A synchronization is already active.');
        }
        const job = await tx.learningVideoSyncJob.create({ data: { instituteId: actor.instituteId, channelId, ownerId: actor.id, requestKey,
            activeChannel: channelId, expiresAt: new Date(now.getTime() + 2 * 60 * 60_000), nextAttemptAt: now }, select: publicJob });
        await audit(tx, actor.instituteId, channelId, 'YOUTUBE_SYNC_QUEUED', { jobId: job.id, actorId: actor.id, mode });
        return job;
    });
}

export async function listChannels(actor: Teacher, mode: YouTubeProvider['mode'], db = prisma, now = new Date()) {
    const channels = await db.learningChannel.findMany({ where: { instituteId: actor.instituteId, providerMode: mode },
        orderBy: [{ state: 'asc' }, { disconnectedAt: 'desc' }, { label: 'asc' }], take: 50,
        select: { id: true, label: true, authority: true, platformId: true, state: true, syncedAt: true,
            displayTitle: true, snapshotExpiresAt: true, syncJobs: {
                select: publicJob, orderBy: { createdAt: 'desc' }, take: 1,
            } } });
    return channels.map(({ snapshotExpiresAt, platformId, displayTitle, syncJobs, ...record }) => ({
        ...record, platformId: record.state === 'CONNECTED' && snapshotExpiresAt && snapshotExpiresAt > now ? platformId : null,
        displayTitle: snapshotExpiresAt && snapshotExpiresAt > now ? displayTitle : null,
        job: syncJobs[0] ? (actor.admin ? { ...syncJobs[0], ownerId: undefined }
            : { state: syncJobs[0].state, errorCode: syncJobs[0].errorCode }) : null,
    }));
}

export async function listChannelContent(actor: Teacher, channelId: string, input: { q: string; playlist?: string; offset: number },
    mode: YouTubeProvider['mode'], db = prisma, now = new Date()) {
    const channel = await db.learningChannel.findFirst({ where: { id: channelId, instituteId: actor.instituteId, providerMode: mode, state: 'CONNECTED' },
        select: { id: true, authority: true } });
    if (!channel) throw new LibraryError(404, 'Channel not found.');
    const where: Prisma.LearningVideoWhereInput = { instituteId: actor.instituteId, channelId, source: displaySource, expiresAt: { gt: now },
        ...(input.q ? { OR: [{ label: { contains: input.q, mode: 'insensitive' } }, { description: { contains: input.q, mode: 'insensitive' } }] } : {}),
        ...(input.playlist ? { playlists: { some: { playlist: { id: input.playlist, channelId, instituteId: actor.instituteId, expiresAt: { gt: now } } } } } : {}) };
    const [playlists, videos] = await Promise.all([
        db.learningPlaylist.findMany({ where: { instituteId: actor.instituteId, channelId, expiresAt: { gt: now } },
            select: { id: true, displayTitle: true }, orderBy: { displayTitle: 'asc' }, take: maxPlaylists + 1 }),
        db.learningVideo.findMany({ where, orderBy: [{ label: 'asc' }, { id: 'asc' }], take: 51, skip: input.offset,
            select: { id: true, label: true, description: true, durationSeconds: true, publicVideo: true, embeddable: true,
                madeForKids: true, disabledAt: true, availabilityUntil: true } }),
    ]);
    return { playlists, videos: videos.slice(0, 50).map(({ disabledAt, availabilityUntil, ...video }) => ({
        ...video, available: Boolean(video.publicVideo && video.embeddable && video.madeForKids === false &&
            !disabledAt && availabilityUntil && availabilityUntil > now),
    })), nextOffset: videos.length > 50 ? input.offset + 50 : null };
}

async function retireVideos(tx: Prisma.TransactionClient, where: Prisma.LearningVideoWhereInput, at: Date) {
    await tx.learningPlaylistVideo.deleteMany({ where: { video: where } });
    await tx.learningVideo.deleteMany({ where: { ...where, revisions: { none: {} } } });
    const referenced = await tx.learningVideo.findMany({ where, select: { id: true } });
    for (const video of referenced) await tx.learningVideo.update({ where: { id: video.id }, data: {
        platformId: `retired:${video.id}`, label: '', description: null, durationSeconds: null, publicVideo: null, embeddable: null,
        madeForKids: null, disabledAt: at, expiresAt: at, availabilityUntil: null, channelId: null,
    } });
}

async function disableChannel(tx: Prisma.TransactionClient, instituteId: string, id: string, now: Date, state: 'DISCONNECTED' | 'REVOKED' | 'EXPIRED') {
    const changed = await tx.learningChannel.updateMany({ where: { instituteId, id, state: 'CONNECTED' }, data: {
        state, disconnectedAt: now, platformId: `retired:${id}`, attestation: '', displayTitle: null, uploadsId: null, snapshotExpiresAt: null,
    } });
    if (!changed.count) return false;
    await tx.learningVideoSyncJob.updateMany({ where: { instituteId, channelId: id, activeChannel: id }, data: {
        state: 'CANCELLED', activeChannel: null, checkpoint: {}, leaseToken: null, leaseUntil: null,
        errorCode: state === 'REVOKED' ? 'AUTH_REVOKED' : null,
    } });
    await tx.learningPlaylist.deleteMany({ where: { instituteId, channelId: id } });
    await retireVideos(tx, { instituteId, channelId: id, source: displaySource }, now);
    return true;
}

export async function disconnectChannel(actor: Teacher, id: string, mode: YouTubeProvider['mode'], db = prisma, now = new Date()) {
    return serializable(db, async tx => {
        await requireConnectorAdmin(tx, actor);
        if (!await tx.learningChannel.findFirst({ where: { instituteId: actor.instituteId, id, providerMode: mode }, select: { id: true } }) ||
            !await disableChannel(tx, actor.instituteId, id, now, 'DISCONNECTED')) throw new LibraryError(404, 'Channel not found.');
        await audit(tx, actor.instituteId, id, 'YOUTUBE_CHANNEL_DISCONNECTED', { actorId: actor.id, mode });
    });
}

type Checkpoint = {
    phase: 'channel' | 'playlists' | 'entries' | 'videos' | 'apply';
    channel?: ChannelSnapshot;
    playlists: Array<PlaylistSnapshot & { entries: PlaylistVideo[] }>;
    index: number;
    next?: string;
    requested?: number;
    videos: ChannelVideo[];
    steps: number;
};
const freshCheckpoint = (): Checkpoint => ({ phase: 'channel', playlists: [], index: 0, videos: [], steps: 0 });
const checkpointJson = (value: Checkpoint) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

function readPage<T>(page: Page<unknown>, parse: (data: unknown) => T, previous?: string): Page<T> {
    if (!Array.isArray(page.items) || page.items.length > 50 ||
        (page.next !== undefined && (typeof page.next !== 'string' || !page.next || page.next.length > 1000 || page.next === previous))) {
        throw new YouTubeError('INVALID_RESPONSE');
    }
    return { next: page.next, items: page.items.map(parse) };
}

async function advance(cp: Checkpoint, channelId: string, provider: YouTubeProvider, signal: AbortSignal) {
    cp.steps++;
    if (cp.steps > maxCheckpointSteps) throw new YouTubeError('LIMIT');
    if (cp.phase === 'channel') {
        const channel = await provider.channel({ type: 'id', value: channelId }, signal);
        if (!channel) throw new YouTubeError('NOT_FOUND');
        cp.channel = channelSnapshot.parse(channel);
        if (cp.channel.id !== channelId) throw new YouTubeError('INVALID_RESPONSE');
        cp.playlists = [{ id: cp.channel.uploadsId, title: 'Uploads', entries: [] }];
        cp.phase = 'playlists';
    } else if (cp.phase === 'playlists') {
        const found = readPage(await provider.playlists(channelId, cp.next, signal), raw => playlistSnapshot.parse(raw), cp.next);
        const known = new Set(cp.playlists.map(list => list.id));
        for (const item of found.items) {
            if (!known.has(item.id)) { cp.playlists.push({ ...item, entries: [] }); known.add(item.id); }
        }
        if (cp.playlists.length > maxPlaylists) throw new YouTubeError('LIMIT');
        cp.next = found.next;
        if (!found.next) cp.phase = 'entries';
    } else if (cp.phase === 'entries') {
        const list = cp.playlists[cp.index];
        const found = readPage(await provider.entries(list.id, cp.next, signal), raw => playlistVideo.parse(raw), cp.next);
        const seen = new Set(list.entries.map(entry => entry.id));
        for (const entry of found.items) if (!seen.has(entry.id)) { list.entries.push(entry); seen.add(entry.id); }
        if (cp.playlists.reduce((total, item) => total + item.entries.length, 0) > maxEntries) throw new YouTubeError('LIMIT');
        cp.next = found.next;
        if (!found.next && ++cp.index === cp.playlists.length) cp.phase = 'videos';
    } else if (cp.phase === 'videos') {
        const ids = [...new Set(cp.playlists.flatMap(list => list.entries.map(entry => entry.id)))];
        if (ids.length > maxVideos) throw new YouTubeError('LIMIT');
        const batch = ids.slice(cp.requested ?? 0, (cp.requested ?? 0) + 50);
        const requestedIds = new Set(batch);
        if (batch.length) {
            const result = await provider.videos(batch, signal);
            if (!Array.isArray(result) || result.length > batch.length) throw new YouTubeError('INVALID_RESPONSE');
            for (const raw of result) {
                const item = videoSnapshot.parse(raw);
                if (requestedIds.has(item.id) && item.channelId === channelId) {
                    cp.videos.push(item);
                    requestedIds.delete(item.id);
                }
            }
        }
        cp.requested = (cp.requested ?? 0) + batch.length;
        if (cp.requested >= ids.length) cp.phase = 'apply';
    }
}

async function storeSnapshot(tx: Prisma.TransactionClient, cp: Checkpoint, instituteId: string, ownerChannel: string, now: Date) {
    if (!cp.channel) throw new YouTubeError('INVALID_RESPONSE');
    const expiresAt = new Date(now.getTime() + 7 * day);
    const availabilityUntil = new Date(now.getTime() + day);
    const knownVideos = new Map<string, string>();
    await retireVideos(tx, { instituteId, channelId: ownerChannel, source: displaySource, platformId: { notIn: cp.videos.map(video => video.id) } }, now);
    for (const item of cp.videos) {
        const { id: platformId, durationSeconds, publicVideo, embeddable, madeForKids, description } = item;
        const snapshot = { channelId: ownerChannel, label: item.title, description, durationSeconds, publicVideo, embeddable,
            madeForKids, refreshedAt: now, expiresAt, availabilityUntil, disabledAt: publicVideo && embeddable && madeForKids === false ? null : now };
        const saved = await tx.learningVideo.upsert({
            where: { instituteId_platformId_source: { instituteId, platformId, source: displaySource } },
            update: snapshot, create: { ...snapshot, platformId, instituteId, source: displaySource }, select: { id: true },
        });
        knownVideos.set(platformId, saved.id);
    }
    await tx.learningPlaylist.deleteMany({ where: { instituteId, channelId: ownerChannel, platformId: { notIn: cp.playlists.map(list => list.id) } } });
    for (const item of cp.playlists) {
        const source = { instituteId, channelId: ownerChannel, platformId: item.id };
        const playlist = await tx.learningPlaylist.upsert({
            where: { instituteId_channelId_platformId: source },
            update: { displayTitle: item.title, expiresAt }, create: { ...source, displayTitle: item.title, expiresAt }, select: { id: true },
        });
        await tx.learningPlaylistVideo.deleteMany({ where: { instituteId, playlistId: playlist.id } });
        const entries = item.entries.flatMap(entry => {
            const videoId = knownVideos.get(entry.id);
            return videoId ? [{ instituteId, playlistId: playlist.id, videoId, position: entry.position }] : [];
        });
        if (entries.length) await tx.learningPlaylistVideo.createMany({ data: entries });
    }
    await tx.learningChannel.update({ where: { id: ownerChannel }, data: {
        displayTitle: cp.channel.title, uploadsId: cp.channel.uploadsId, snapshotExpiresAt: expiresAt, syncedAt: now,
    } });
}

export async function runSyncJob(id: string, provider: YouTubeProvider, db = prisma, config: Config = {}) {
    const { clock, quota, timeout } = { ...defaults, ...config };
    const leaseToken = randomUUID();
    const now = clock();
    const claimed = await db.learningVideoSyncJob.updateMany({ where: { id, expiresAt: { gt: now }, activeChannel: { not: null },
        channel: { state: 'CONNECTED', providerMode: provider.mode, institute: { status: 'ACTIVE' } },
        OR: [{ state: 'QUEUED', nextAttemptAt: { lte: now } }, { state: 'RUNNING', leaseUntil: { lte: now } }],
    }, data: { state: 'RUNNING', leaseToken, leaseUntil: new Date(now.getTime() + leaseMillis) } });
    if (!claimed.count) return false;
    const job = await db.learningVideoSyncJob.findUniqueOrThrow({ where: { id }, include: { channel: true } });
    const lease = () => ({ id, leaseToken, state: 'RUNNING', leaseUntil: { gt: clock() }, expiresAt: { gt: clock() },
        channel: { state: 'CONNECTED', providerMode: provider.mode } });
    const owner: Teacher = { id: job.ownerId, instituteId: job.instituteId, kind: 'teacher', admin: true };
    const cp = job.checkpoint && typeof job.checkpoint === 'object' && 'phase' in job.checkpoint
        ? job.checkpoint as unknown as Checkpoint : freshCheckpoint();
    let calls = 0;
    try {
        while (cp.phase !== 'apply' && calls < 7) {
            await serializable(db, async tx => {
                await requireConnectorAdmin(tx, owner);
                const changed = await tx.learningVideoSyncJob.updateMany({ where: lease(), data: { units: { increment: 1 },
                    leaseUntil: new Date(clock().getTime() + leaseMillis) } });
                if (!changed.count) throw new LibraryError(409, 'Synchronization lease expired.');
                await reserve(tx, provider.mode, clock(), quota);
            });
            await bounded(signal => advance(cp, job.channel.platformId, provider, signal), timeout);
            const updated = await db.learningVideoSyncJob.updateMany({ where: lease(), data: { checkpoint: checkpointJson(cp), attempts: 0 } });
            if (!updated.count) return false;
            calls++;
        }
        if (cp.phase === 'apply') {
            await serializable(db, async tx => {
                await requireConnectorAdmin(tx, owner);
                const changed = await tx.learningVideoSyncJob.updateMany({ where: lease(), data: {
                    state: 'SUCCEEDED', leaseToken: null, leaseUntil: null, activeChannel: null, checkpoint: {}, errorCode: null,
                } });
                if (!changed.count) return;
                await storeSnapshot(tx, cp, job.instituteId, job.channelId, clock());
                await audit(tx, job.instituteId, job.channelId, 'YOUTUBE_SYNC_COMPLETE', { jobId: id, mode: provider.mode, videos: cp.videos.length });
            });
        } else {
            await db.learningVideoSyncJob.updateMany({ where: lease(), data: { state: 'QUEUED', leaseToken: null, leaseUntil: null, nextAttemptAt: clock() } });
        }
        return true;
    } catch (error) {
        const code = error instanceof YouTubeError ? error.code : error instanceof LibraryError ? 'AUTH_REVOKED' : 'INVALID_RESPONSE';
        await serializable(db, async tx => {
            const current = await tx.learningVideoSyncJob.findFirst({ where: lease(), select: { attempts: true } });
            if (!current) return;
            const retry = ['RATE_LIMIT', 'TRANSIENT', 'TIMEOUT'].includes(code) && current.attempts < 3;
            const wait = Math.min(900, Math.max(2 ** current.attempts, error instanceof YouTubeError ? error.retryAfterSeconds ?? 0 : 0));
            await tx.learningVideoSyncJob.updateMany({ where: lease(), data: {
                state: retry ? 'QUEUED' : 'FAILED', attempts: { increment: 1 }, errorCode: code,
                leaseToken: null, leaseUntil: null, ...(retry ? { nextAttemptAt: new Date(clock().getTime() + wait * 1000) }
                    : { checkpoint: {}, activeChannel: null }),
            } });
            if (error instanceof YouTubeError && ['AUTH_REVOKED', 'NOT_FOUND'].includes(code)) {
                await disableChannel(tx, job.instituteId, job.channelId, clock(), 'REVOKED');
            }
            await audit(tx, job.instituteId, job.channelId, retry ? 'YOUTUBE_SYNC_RETRY' : 'YOUTUBE_SYNC_FAILED',
                { jobId: id, mode: provider.mode, code });
        });
        return false;
    }
}

export async function sweepYouTube(now: Date, db = prisma) {
    await serializable(db, async tx => {
        // Release abandoned executions and remove expiring API metadata/checkpoints.
        await tx.learningVideoSyncJob.updateMany({ where: { expiresAt: { lte: now }, activeChannel: { not: null } },
            data: { state: 'FAILED', errorCode: 'LIMIT', checkpoint: {}, activeChannel: null, leaseToken: null, leaseUntil: null } });
        const expiredChannels = await tx.learningChannel.findMany({
            where: { state: 'CONNECTED', snapshotExpiresAt: { lte: now } }, select: { instituteId: true, id: true },
        });
        for (const channel of expiredChannels) {
            if (await disableChannel(tx, channel.instituteId, channel.id, now, 'EXPIRED')) {
                await audit(tx, channel.instituteId, channel.id, 'YOUTUBE_CHANNEL_EXPIRED');
            }
        }
        await tx.learningPlaylist.deleteMany({ where: { expiresAt: { lte: now } } });
        await retireVideos(tx, { source: displaySource, channelId: { not: null }, expiresAt: { lte: now } }, now);
        await tx.learningVideo.deleteMany({ where: { source: displaySource, channelId: null, platformId: { startsWith: 'retired:' }, revisions: { none: {} } } });
        const historyCutoff = new Date(now.getTime() - 30 * day);
        await tx.learningVideoSyncJob.deleteMany({ where: { updatedAt: { lt: historyCutoff }, activeChannel: null } });
        await tx.learningChannel.deleteMany({ where: { disconnectedAt: { lt: historyCutoff }, state: { in: ['DISCONNECTED', 'REVOKED', 'EXPIRED'] } } });
        await tx.learningVideoQuota.deleteMany({ where: { day: { lt: pacificDay(historyCutoff) } } });
    });
}

export function startYouTubeFixtureWorker() {
    if (process.env.LEARNING_YOUTUBE_WORKER !== 'true' || process.env.NODE_ENV === 'test') return;
    let provider: YouTubeProvider;
    try { provider = configuredYouTube(); } catch { return; }
    let running = false;
    let lastSweep = 0;
    setInterval(async () => {
        if (running) return;
        running = true;
        try {
            const now = new Date();
            if (now.getTime() - lastSweep > 60_000) { await sweepYouTube(now); lastSweep = now.getTime(); }
            const jobs = await prisma.learningVideoSyncJob.findMany({ where: { channel: { state: 'CONNECTED', providerMode: provider.mode },
                expiresAt: { gt: now }, OR: [{ state: 'QUEUED', nextAttemptAt: { lte: now } }, { state: 'RUNNING', leaseUntil: { lte: now } }] },
                orderBy: { nextAttemptAt: 'asc' }, take: 3, select: { id: true } });
            for (const job of jobs) await runSyncJob(job.id, provider);
        } catch { console.warn('[youtube] Fixture synchronization did not complete.'); }
        finally { running = false; }
    }, 1500).unref();
}
