import { Prisma } from '@prisma/client';

export const displaySource = 'YOUTUBE_API_DISPLAY_ONLY';

export function fixtureEnabled(env = process.env) {
    return env.NODE_ENV !== 'production' && env.LEARNING_YOUTUBE_MODE === 'fixture';
}

export function managedVideoFilter(instituteId: string, now: Date): Prisma.LearningVideoWhereInput {
    return {
        instituteId, source: displaySource, disabledAt: null, expiresAt: { gt: now }, availabilityUntil: { gt: now },
        publicVideo: true, embeddable: true, madeForKids: false,
        channel: { instituteId, state: 'CONNECTED', authority: 'ADMIN_ATTESTED', providerMode: 'FIXTURE', snapshotExpiresAt: { gt: now } },
    };
}

// The student read gate is evaluated with the enrollment and edition filters in one query.
export function availableManagedVideo() {
    if (!fixtureEnabled()) return Prisma.sql`FALSE`;
    return Prisma.sql`video.source = ${displaySource} AND video."disabledAt" IS NULL
        AND video."expiresAt" > CURRENT_TIMESTAMP AND video."availabilityUntil" > CURRENT_TIMESTAMP
        AND video."publicVideo" AND video.embeddable AND video."madeForKids" = FALSE
        AND EXISTS (SELECT 1 FROM "LearningChannel" ch WHERE ch.id = video."channelId"
            AND ch."instituteId" = video."instituteId" AND ch.state = 'CONNECTED'
            AND ch.authority = 'ADMIN_ATTESTED' AND ch."providerMode" = 'FIXTURE' AND ch."snapshotExpiresAt" > CURRENT_TIMESTAMP)
        AND (rev."endSeconds" IS NULL OR video."durationSeconds" IS NULL OR rev."endSeconds" <= video."durationSeconds")`;
}
