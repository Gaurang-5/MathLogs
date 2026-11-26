import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import supertest from 'supertest';
import { prisma } from '../src/prisma';
import { createLearningRoutes } from '../src/routes/learningLibraryRoutes';
import { createContext, createResource, publishResource } from '../src/services/learning/library';
import { resourceInput, searchInput } from '../src/services/learning/contract';
import { createLexicalRetriever } from '../src/services/learning/retrieval';
import { fixtureVideoId, fixtureYouTube } from '../src/services/youtube/fixture';
import { YouTubeError, type YouTubeProvider } from '../src/services/youtube/provider';
import { enqueueChannelSync, runSyncJob, sweepYouTube } from '../src/services/youtube/sync';
import { getJwtSecret } from '../src/utils/env';

const url = process.env.YOUTUBE_TEST_DATABASE_URL;
const teacherBase = '/api/intelligence/v1';
const studentBase = '/api/student-portal/intelligence/v1';
const channelsPath = `${teacherBase}/youtube/channels`;
const signed = (claims: object) => `Bearer ${jwt.sign(claims, getJwtSecret(), { algorithm: 'HS256', expiresIn: '10m' })}`;

test('YouTube connector, publishing and benchmark on private synthetic PostgreSQL data', { skip: !url }, async t => {
    assert.equal(process.env.DATABASE_URL, url);
    const parsed = new URL(url!);
    assert.equal(parsed.pathname, '/phase4b_fixture');
    assert.equal(parsed.hostname, 'localhost');
    assert.match(parsed.searchParams.get('host') ?? '', /^\/(private\/)?tmp\/mathlogs-4b\.[A-Za-z0-9]+\/socket$/);
    t.after(() => prisma.$disconnect());
    const network = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected external network'); });
    const a = await prisma.institute.create({ data: { name: 'Synthetic coaching institute North' } });
    const b = await prisma.institute.create({ data: { name: 'Synthetic coaching institute South' } });
    process.env.LEARNING_LIBRARY_ENABLED = 'true';
    process.env.LEARNING_LIBRARY_ALLOWED_INSTITUTES = `${a.id},${b.id}`;
    process.env.LEARNING_YOUTUBE_MODE = 'fixture';
    const account = (instituteId: string, role: 'TEACHER' | 'INSTITUTE_ADMIN') =>
        prisma.admin.create({ data: { username: randomUUID(), password: 'fictional', instituteId, role } });
    const [admin, teacher, colleague, foreignAdmin] = await Promise.all([
        account(a.id, 'INSTITUTE_ADMIN'), account(a.id, 'TEACHER'), account(a.id, 'TEACHER'), account(b.id, 'INSTITUTE_ADMIN'),
    ]);
    const teacherActor = { kind: 'teacher' as const, id: teacher.id, instituteId: a.id, admin: false };
    const adminActor = { ...teacherActor, id: admin.id, admin: true };
    const active = await prisma.batch.create({ data: { instituteId: a.id, teacherId: teacher.id, name: 'Synthetic batch A' } });
    const other = await prisma.batch.create({ data: { instituteId: a.id, teacherId: colleague.id, name: 'Synthetic batch B' } });
    const foreign = await prisma.batch.create({ data: { instituteId: b.id, teacherId: foreignAdmin.id, name: 'Synthetic batch C' } });
    async function student(instituteId: string, batchId?: string) {
        const row = await prisma.student.create({ data: { instituteId, name: 'Synthetic student', parentName: 'Synthetic', parentWhatsapp: '0000000000' } });
        if (batchId) await prisma.enrollment.create({ data: { instituteId, batchId, studentId: row.id, startedAt: new Date() } });
        return { id: row.id, kind: 'student' as const, instituteId };
    }
    const [reader, otherReader, guest, foreignReader] = await Promise.all([
        student(a.id, active.id), student(a.id, other.id), student(a.id), student(b.id, foreign.id),
    ]);
    const studentAuth = ({ id, instituteId }: typeof reader) => signed({ role: 'STUDENT', instituteId, studentId: id, sessionPurpose: 'STUDENT_PORTAL' });
    const auth = { admin: signed({ id: admin.id }), teacher: signed({ id: teacher.id }), colleague: signed({ id: colleague.id }),
        foreignAdmin: signed({ id: foreignAdmin.id }), student: studentAuth(reader) };
    const app = express().use(express.json());
    const routes = createLearningRoutes();
    app.use(teacherBase, routes.teacher);
    app.use(studentBase, routes.student);
    const http = supertest(app);
    const provider = fixtureYouTube();
    const register = (letter: string, authorization = auth.admin, attestation?: string) =>
        http.post(channelsPath).set('Authorization', authorization)
            .send({ reference: `https://youtube.com/@mathlogs-fixture-${letter.toLowerCase()}`, label: `Fictional channel ${letter}`, attestation });
    const sync = (id: string, authorization = auth.admin, key = randomUUID()) =>
        http.post(`${channelsPath}/${id}/sync`).set('Authorization', authorization).set('Idempotency-Key', key).send({});
    const content = (id: string, authorization = auth.teacher) =>
        http.get(`${channelsPath}/${id}/content`).set('Authorization', authorization);
    const disconnect = (id: string, authorization = auth.admin) =>
        http.delete(`${channelsPath}/${id}`).set('Authorization', authorization);
    const status = (id: string) => prisma.learningVideoSyncJob.findUniqueOrThrow({ where: { id } });
    const snapshots = (channelId: string) => prisma.learningVideo.findMany({ where: { channelId }, select: {
        id: true, platformId: true, label: true, description: true, disabledAt: true,
    } });
    async function drain(jobId: string, backend = provider, clock?: () => Date) {
        let batches = 0;
        while (batches < 8 && (await status(jobId)).state === 'QUEUED') {
            assert.equal(await runSyncJob(jobId, backend, prisma, { clock: clock ?? (() => new Date()) }), true);
            batches++;
        }
        assert.equal((await status(jobId)).state, 'SUCCEEDED');
        return batches;
    }
    const initialContext = { board: 'Fictional syllabus', grade: '10', academicYear: '2026–27', subject: 'Mathematics', textbook: 'Fictional textbook', edition: '2026' };
    const first = await createContext(teacherActor, initialContext);
    const second = await createContext(teacherActor, { ...initialContext, edition: '2027' });
    const science = await createContext(teacherActor, { ...initialContext, subject: 'Science' });
    const wrong = await createContext({ ...adminActor, instituteId: b.id, id: foreignAdmin.id }, initialContext);

    let channelA: string;
    let channelB: string;
    let channelC: string;
    let firstSync: { ms: number; batches: number; returned: number; units: number } | undefined;
    let updatedSync: { ms: number; returned: number; units: number } | undefined;
    let storage: object | undefined;
    let recovery: { error: string; retryAfterSeconds: number; preservedPhase: string; ms: number } | undefined;
    let timings: { independentCases: number; correctCases: number; exerciseCases: number; correctExerciseCases: number; runs: number; p50Ms: number; p95Ms: number } | undefined;
    const videoByIndex = new Map<number, string>();
    const resources = new Map<string, string>();
    const metadata = (managedVideoId: string, contextId = first.id, extra: Record<string, unknown> = {}) => ({
        kind: 'VIDEO', revision: { managedVideoId, contextId, title: 'Independent algebra session', description: 'Fictional technique',
            chapter: '8', exercise: '13.2', question: '5', concept: 'Differentiation', playlistLabel: 'Teacher calculus collection',
            source: 'TEACHER_REFERENCE', language: 'en', permissionRef: 'Synthetic source approval',
            searchable: true, publishable: true, ...extra },
    });
    const add = (body: object, authorization = auth.teacher) =>
        http.post(`${teacherBase}/resources`).set('Authorization', authorization).set('Idempotency-Key', randomUUID()).send(body);
    const publish = (id: string, version = 1, audience = 'BATCH', batchIds = [active.id], authorization = auth.teacher) =>
        http.post(`${teacherBase}/resources/${id}/publish`).set('Authorization', authorization).set('If-Match', `"${version}"`)
            .send({ audience, batchIds, reviewed: true });
    const open = (id: string, authorization = auth.student) =>
        http.get(`${studentBase}/resources/${id}`).set('Authorization', authorization);

    await t.test('registration, authorization, scope and runtime gates', async () => {
        await http.get(channelsPath).expect(401);
        await register('A', auth.teacher).expect(403);
        await register('A', auth.student).expect(401);
        await register('Z').expect(404);
        channelA = (await register('A').expect(201)).body.id;
        const unverified = (await http.get(channelsPath).set('Authorization', auth.admin).expect(200)).body[0];
        assert.equal(unverified.authority, 'PUBLIC_REGISTERED');
        assert.equal((await register('A', auth.admin, 'Fictional institute approval').expect(200)).body.id, channelA);
        channelB = (await register('B').expect(201)).body.id;
        channelC = (await register('C', auth.foreignAdmin, 'Fictional foreign authorization').expect(201)).body.id;
        assert.deepEqual((await http.get(channelsPath).set('Authorization', auth.teacher).expect(200)).body
            .map((channel: { id: string }) => channel.id).sort(), [channelA, channelB].sort());
        await sync(channelA, auth.teacher).expect(403);
        await sync(channelA, auth.foreignAdmin).expect(404);
        await content(channelC, auth.teacher).expect(404);
        await disconnect(channelC).expect(404);
        process.env.LEARNING_YOUTUBE_MODE = 'official';
        await http.get(channelsPath).set('Authorization', auth.admin).expect(404);
        process.env.LEARNING_YOUTUBE_MODE = 'fixture';
        const suggested = await http.post(`${teacherBase}/youtube/curriculum-suggestions`).set('Authorization', auth.teacher)
            .send({ text: 'Class 10 अध्याय 8 Ex 13.10 Q5' }).expect(200);
        assert.deepEqual(suggested.body.values, { grade: '10', chapter: '8', exercise: '13.10', question: '5' });
    });

    await t.test('multiple channels, pagination, idempotency, availability and interrupted execution', async () => {
        const key = randomUUID();
        const job = (await sync(channelA, auth.admin, key).expect(202)).body;
        assert.equal((await sync(channelA, auth.admin, key).expect(202)).body.id, job.id);
        await sync(channelA).expect(409);
        const started = performance.now();
        assert.equal(await runSyncJob(job.id, provider), true);
        const partial = await status(job.id);
        assert.equal(partial.state, 'QUEUED');
        assert.ok(Object.hasOwn(partial.checkpoint as object, 'phase'));
        assert.equal((await snapshots(channelA)).length, 0);
        const batches = 1 + await drain(job.id);
        const records = await snapshots(channelA);
        firstSync = { ms: performance.now() - started, batches, returned: records.length, units: (await status(job.id)).units };
        assert.equal(records.length, 131);
        assert.equal(new Set(records.map(video => video.platformId)).size, 131);
        assert.equal(records.filter(video => video.disabledAt != null).length, 3);
        assert.equal(records.some(video => video.platformId === fixtureVideoId('B', 4)), false);
        for (let n = 1; n <= 133; n++) {
            const row = records.find(video => video.platformId === fixtureVideoId('A', n));
            if (row) videoByIndex.set(n, row.id);
        }
        const page = (await content(channelA).expect(200)).body;
        assert.equal(page.videos.length, 50);
        assert.equal(page.nextOffset, 50);
        assert.equal(page.playlists.length, 2);
        const filter = (await content(channelA).query({ playlist: page.playlists.find((item: { displayTitle: string }) => item.displayTitle.includes('exercises')).id }).expect(200)).body;
        assert.equal(filter.nextOffset, 50);
        assert.equal((await content(channelA).query({ q: 'description 100' }).expect(200)).body.videos.length, 1);
        assert.equal(await prisma.learningResource.count({ where: { instituteId: a.id } }), 0);
        const teacherStatus = (await http.get(channelsPath).set('Authorization', auth.teacher).expect(200)).body
            .find((channel: { id: string }) => channel.id === channelA).job;
        assert.deepEqual(teacherStatus, { state: 'SUCCEEDED', errorCode: null });
        const bJob = (await sync(channelB).expect(202)).body;
        const cJob = (await sync(channelC, auth.foreignAdmin).expect(202)).body;
        await drain(bJob.id);
        await drain(cJob.id);
        assert.equal((await snapshots(channelB)).length, 14);
        assert.equal((await snapshots(channelC)).length, 14);
        const unverifiedVideo = (await snapshots(channelB))[0];
        await add(metadata(unverifiedVideo.id)).expect(404);
        await add(metadata((await snapshots(channelC))[0].id)).expect(404);
        await add(metadata(videoByIndex.get(126)!)).expect(404);
        await add(metadata(videoByIndex.get(125)!)).expect(404);
        await add(metadata(videoByIndex.get(128)!)).expect(404);
    });

    await t.test('teachers verify cues and explicitly publish against enrollment and permissions', async () => {
        const id = videoByIndex.get(1)!;
        await add(metadata(id, wrong.id)).expect(404);
        await add(metadata(id, first.id, { videoPlatformId: 'abcDEF12345' })).expect(422);
        await add(metadata(id, first.id, { startSeconds: 60, endSeconds: 65 })).expect(422);
        await add(metadata(id, first.id, { startSeconds: 75, endSeconds: 65, checkedTiming: true })).expect(422);
        await add(metadata(id, first.id, { startSeconds: 60, endSeconds: 600, checkedTiming: true })).expect(422);
        const result = await add(metadata(id, first.id, { startSeconds: 60, endSeconds: 65, checkedTiming: true })).expect(201);
        const resourceId = result.body.id;
        resources.set('primary', resourceId);
        await open(resourceId).expect(404);
        await publish(resourceId, 1, 'BATCH', [other.id]).expect(404);
        await publish(resourceId, 1, 'INSTITUTE', []).expect(403);
        await publish(resourceId, 1, 'BATCH', [active.id], auth.colleague).expect(404);
        await publish(resourceId).expect(200);
        const expiry = await prisma.learningVideo.findUniqueOrThrow({ where: { id }, select: { availabilityUntil: true } });
        await prisma.learningVideo.update({ where: { id }, data: { availabilityUntil: new Date(Date.now() - 5_000) } });
        await open(resourceId).expect(404);
        await prisma.learningVideo.update({ where: { id }, data: expiry });
        const visible = (await open(resourceId).expect(200)).body;
        assert.equal(visible.startSeconds, 60);
        assert.equal(visible.endSeconds, 65);
        assert.equal(visible.videoCanEmbed, false);
        assert.equal(visible.videoPlatformId, null);
        assert.equal(visible.managedVideoId, undefined);
        assert.match(visible.videoDisplayTitle, /Class 10/);
        assert.equal(visible.permissionRef, undefined);
        for (const student of [otherReader, foreignReader, guest]) await open(resourceId, studentAuth(student)).expect(404);
        assert.deepEqual((await http.get(`${studentBase}/contexts`).set('Authorization', auth.student).expect(200)).body.map((item: { id: string }) => item.id), [first.id]);
        await prisma.enrollment.updateMany({ where: { studentId: reader.id }, data: { status: 'ENDED', endedAt: new Date() } });
        await open(resourceId).expect(404);
        assert.deepEqual((await http.get(`${studentBase}/contexts`).set('Authorization', auth.student).expect(200)).body, []);
        await prisma.enrollment.updateMany({ where: { studentId: reader.id }, data: { status: 'ACTIVE', endedAt: null } });
        process.env.LEARNING_YOUTUBE_MODE = 'disabled';
        await open(resourceId).expect(404);
        process.env.LEARNING_YOUTUBE_MODE = 'fixture';

        const annotation = { ...metadata(videoByIndex.get(3)!, first.id, { title: 'Original teacher cue', source: 'INSTITUTE_CREATED',
            body: 'Teacher-authored explanation of tangent bounds', startSeconds: 100, endSeconds: 120, checkedTiming: true }), kind: 'ANNOTATION' };
        const cue = (await add(annotation).expect(201)).body.id;
        await publish(cue).expect(200);
        assert.equal((await open(cue).expect(200)).body.inlineText, annotation.revision.body);
        resources.set('annotation', cue);
        const transcript = { ...metadata(videoByIndex.get(4)!, first.id, { title: 'Original teacher transcript', source: 'INSTITUTE_CREATED',
            body: 'Fictional transcript about monomials', question: '19' }), kind: 'TRANSCRIPT' };
        const { id: transcriptId } = await createResource(teacherActor, resourceInput.parse(transcript), randomUUID(), undefined, undefined);
        await publish(transcriptId).expect(200);
        resources.set('transcript', transcriptId);
        assert.equal((await open(transcriptId).expect(200)).body.inlineText, transcript.revision.body);
    });

    await t.test('independent 16-case lexical and edition-aware benchmark', async () => {
        const examples = [
            { name: 'dotted-short', context: first, exercise: '13.1', chapter: '8', question: '5', title: 'Short decimal monomial', video: 2 },
            { name: 'dotted-long', context: first, exercise: '13.10', chapter: '8', question: '5', title: 'Long decimal monomial', video: 5 },
            { name: 'next-edition', context: second, exercise: '13.10', chapter: '8', question: '5', title: 'Edition two matrix', video: 6 },
            { name: 'same-id-science', context: science, exercise: '13.10', chapter: '8', question: '5', title: 'Science resonance', video: 7 },
            { name: 'fracture', context: first, exercise: '13.10', chapter: '9', question: '5', title: 'Chapter nine factorisation', video: 8 },
            { name: 'hindi', context: second, exercise: '13.2', chapter: '8', question: '12', title: 'बहुपद अभ्यास', video: 9 },
            { name: 'part', context: first, exercise: '13.10', chapter: '8', question: '5(a)', title: 'First subpart derivation', video: 10 },
        ];
        for (const row of examples) {
            const body = metadata(videoByIndex.get(row.video)!, row.context.id, {
                title: row.title, question: row.question, chapter: row.chapter, exercise: row.exercise, concept: row.name,
                playlistLabel: row.name === 'next-edition' ? 'Instructor matrices collection' : '',
            });
            const { id } = await createResource(teacherActor, resourceInput.parse(body), randomUUID(), undefined, undefined);
            await publishResource(teacherActor, id, 1, { audience: 'BATCH', batchIds: [active.id], reviewed: true });
            resources.set(row.name, id);
        }
        const names = (...items: string[]) => items.map(name => resources.get(name)!);
        const cases: { query: Record<string, string>; expected: string[] }[] = [
            ...examples.map(row => ({ query: { contextId: row.context.id, exercise: row.exercise, chapter: row.chapter, question: row.question }, expected: names(row.name) })),
            { query: { contextId: second.id, chapter: '8', exercise: '13.1' }, expected: [] },
            { query: { contextId: first.id, chapter: '8', exercise: '13.2', question: '42' }, expected: [] },
            { query: { contextId: wrong.id, chapter: '8', exercise: '13.2' }, expected: [] },
            { query: { contextId: first.id, chapter: '8', exercise: '１３.１０' }, expected: names('dotted-long', 'part') },
            { query: { q: 'matrix', subject: 'Mathematics', chapter: '8' }, expected: names('next-edition') },
            { query: { q: 'बहुपद' }, expected: names('hindi') },
            { query: { playlist: 'Instructor matrices collection' }, expected: names('next-edition') },
            { query: { q: 'tangent bounds' }, expected: names('annotation') },
            { query: { q: 'Display-only fixture description' }, expected: [] },
        ];
        const retriever = createLexicalRetriever();
        let correctCases = 0;
        let exerciseCases = 0;
        let correctExerciseCases = 0;
        const samples: number[] = [];
        for (let iteration = 0; iteration < 6; iteration++) {
            for (const row of cases) {
                const input = searchInput.parse(row.query);
                const start = performance.now();
                const response = await retriever.search(reader, input);
                if (iteration) samples.push(performance.now() - start);
                else {
                    const actual = response.items.map(item => item.id).sort();
                    assert.deepEqual(actual, [...row.expected].sort(), JSON.stringify(row.query));
                    correctCases++;
                    if (input.exercise) {
                        exerciseCases++;
                        correctExerciseCases++;
                    }
                }
            }
        }
        samples.sort((left, right) => left - right);
        timings = { independentCases: cases.length, correctCases, exerciseCases, correctExerciseCases, runs: samples.length,
            p50Ms: samples[Math.ceil(samples.length * .50) - 1], p95Ms: samples[Math.ceil(samples.length * .95) - 1] };
        const [bytes] = await prisma.$queryRaw<{ videos: number; playlists: number; memberships: number; jobs: number }[]>`
            SELECT (SELECT sum(pg_column_size(v))::int FROM "LearningVideo" v WHERE v."channelId" = ${channelA}) AS videos,
                (SELECT sum(pg_column_size(p))::int FROM "LearningPlaylist" p WHERE p."channelId" = ${channelA}) AS playlists,
                (SELECT sum(pg_column_size(m))::int FROM "LearningPlaylistVideo" m JOIN "LearningPlaylist" p ON p.id=m."playlistId"
                    WHERE p."channelId" = ${channelA}) AS memberships,
                (SELECT sum(pg_column_size(j))::int FROM "LearningVideoSyncJob" j WHERE j."channelId" = ${channelA}) AS jobs
        `;
        storage = bytes;
    });

    await t.test('incremental update preserves mapped IDs and removes availability for deleted videos', async () => {
        const before = await snapshots(channelA);
        const job = (await sync(channelA).expect(202)).body;
        const started = performance.now();
        await drain(job.id, fixtureYouTube(2));
        const updated = await snapshots(channelA);
        updatedSync = { ms: performance.now() - started, returned: updated.length, units: (await status(job.id)).units };
        assert.equal(updated.length, before.length);
        assert.equal(new Set(updated.map(video => video.platformId)).size, updated.length);
        const revised = updated.find(video => video.platformId === fixtureVideoId('A', 2));
        assert.equal(revised?.id, videoByIndex.get(2));
        assert.match(revised?.label ?? '', /revised/);
        assert.match(revised?.description ?? '', /revision 2/);
        assert.ok(updated.some(video => video.platformId === fixtureVideoId('A', 133)));
        assert.ok(!updated.some(video => video.platformId === fixtureVideoId('A', 1)));
        assert.equal(await prisma.learningPlaylistVideo.count({ where: {
            videoId: videoByIndex.get(2), playlist: { channelId: channelA, displayTitle: { contains: 'exercises' } },
        } }), 0);
        const tombstone = await prisma.learningVideo.findUniqueOrThrow({ where: { id: videoByIndex.get(1)! } });
        assert.equal(tombstone.label, '');
        assert.equal(tombstone.description, null);
        assert.equal(tombstone.channelId, null);
        await open(resources.get('primary')!).expect(404);
        const teacherView = await http.get(`${teacherBase}/resources/${resources.get('primary')}`).set('Authorization', auth.teacher).expect(200);
        assert.equal(teacherView.body.videoDisplayTitle, null);
        assert.equal(teacherView.body.startSeconds, 60);
    });

    await t.test('rate limits, timeout, quota accounting and lease recovery', async () => {
        const job = await enqueueChannelSync(adminActor, channelA, randomUUID(), 'FIXTURE');
        assert.equal(await runSyncJob(job.id, provider), true);
        const first = await status(job.id);
        const rateLimited: YouTubeProvider = { ...provider, async videos() { throw new YouTubeError('RATE_LIMIT', 5); } };
        assert.equal(await runSyncJob(job.id, rateLimited), false);
        const delayed = await status(job.id);
        assert.equal(delayed.state, 'QUEUED');
        assert.equal(delayed.errorCode, 'RATE_LIMIT');
        assert.deepEqual(delayed.checkpoint, first.checkpoint);
        assert.equal(await runSyncJob(job.id, provider), false);
        const clock = () => new Date(delayed.nextAttemptAt.getTime() + 100);
        const started = performance.now();
        await drain(job.id, fixtureYouTube(2), clock);
        recovery = { error: 'RATE_LIMIT', retryAfterSeconds: 5, preservedPhase: (first.checkpoint as { phase: string }).phase,
            ms: performance.now() - started };

        const timed = await enqueueChannelSync(adminActor, channelA, randomUUID(), 'FIXTURE');
        let aborted = false;
        const stalled = { ...provider, channel(_reference: unknown, signal: AbortSignal) {
            signal.addEventListener('abort', () => { aborted = true; });
            return new Promise<never>(() => {});
        } };
        assert.equal(await runSyncJob(timed.id, stalled, prisma, { timeout: 10 }), false);
        assert.equal(aborted, true);
        assert.equal((await status(timed.id)).errorCode, 'TIMEOUT');
        const clockAfter = () => new Date(Date.now() + 2_000);
        const ledger = await prisma.learningVideoQuota.findFirstOrThrow({ where: { mode: 'FIXTURE' }, orderBy: { day: 'desc' } });
        let hits = 0;
        const probe = { ...provider, async channel(...args: Parameters<YouTubeProvider['channel']>) { hits++; return provider.channel(...args); } };
        assert.equal(await runSyncJob(timed.id, probe, prisma, { clock: clockAfter, quota: ledger.units }), false);
        assert.equal((await status(timed.id)).errorCode, 'DAILY_QUOTA');
        assert.equal(hits, 0);
        const abandoned = await enqueueChannelSync(adminActor, channelA, randomUUID(), 'FIXTURE');
        await prisma.learningVideoSyncJob.update({ where: { id: abandoned.id }, data: { state: 'RUNNING', leaseToken: randomUUID(), leaseUntil: new Date(Date.now() - 10) } });
        assert.equal(await runSyncJob(abandoned.id, provider), true);
        await drain(abandoned.id);
    });

    await t.test('provider revocation, disconnection and retention remove data and access', async () => {
        const bJob = (await sync(channelB).expect(202)).body;
        const revoked = { ...provider, async channel() { throw new YouTubeError('AUTH_REVOKED'); } };
        assert.equal(await runSyncJob(bJob.id, revoked), false);
        assert.equal((await status(bJob.id)).state, 'FAILED');
        const bChannel = await prisma.learningChannel.findUniqueOrThrow({ where: { id: channelB } });
        assert.equal(bChannel.state, 'REVOKED');
        assert.equal(bChannel.displayTitle, null);
        assert.equal((await snapshots(channelB)).length, 0);
        await content(channelB).expect(404);

        const newJob = (await sync(channelA).expect(202)).body;
        assert.equal(await runSyncJob(newJob.id, provider), true);
        await disconnect(channelA, auth.teacher).expect(403);
        await disconnect(channelA).expect(200);
        assert.equal(await runSyncJob(newJob.id, provider), false);
        const cancelled = await status(newJob.id);
        assert.equal(cancelled.state, 'CANCELLED');
        assert.deepEqual(cancelled.checkpoint, {});
        assert.equal((await snapshots(channelA)).length, 0);
        assert.equal(await prisma.learningPlaylist.count({ where: { channelId: channelA } }), 0);
        const channel = await prisma.learningChannel.findUniqueOrThrow({ where: { id: channelA } });
        assert.equal(channel.uploadsId, null);
        assert.equal(channel.platformId, `retired:${channelA}`);
        await open(resources.get('dotted-long')!).expect(404);

        const expiry = new Date(Date.now() - 10_000);
        await prisma.learningChannel.update({ where: { id: channelC }, data: { snapshotExpiresAt: expiry } });
        await prisma.learningVideo.updateMany({ where: { channelId: channelC }, data: { expiresAt: expiry } });
        await prisma.learningPlaylist.updateMany({ where: { channelId: channelC }, data: { expiresAt: expiry } });
        await sweepYouTube(new Date());
        assert.equal((await snapshots(channelC)).length, 0);
        assert.equal(await prisma.learningPlaylist.count({ where: { channelId: channelC } }), 0);
        const swept = await prisma.learningChannel.findUniqueOrThrow({ where: { id: channelC } });
        assert.equal(swept.uploadsId, null);
        assert.equal(swept.displayTitle, null);
        assert.equal(swept.state, 'EXPIRED');
        assert.equal(swept.platformId, `retired:${channelC}`);
        assert.equal(swept.attestation, '');
        const actions = await prisma.systemLog.findMany({ where: { instituteId: a.id, entityId: channelA }, select: { action: true } });
        assert.ok(actions.some(record => record.action === 'YOUTUBE_CHANNEL_DISCONNECTED'));
    });

    assert.equal(network.mock.callCount(), 0);
    assert.ok(firstSync && updatedSync && timings && storage && recovery);
    const quota = await prisma.learningVideoQuota.aggregate({ where: { mode: 'FIXTURE' }, _sum: { units: true } });
    t.diagnostic(`PHASE4B ${JSON.stringify({ initialSync: firstSync, incrementalSync: updatedSync, search: timings, rowPayloadBytes: storage,
        failureRecovery: recovery, fixtureQuotaUnits: quota._sum.units, actualYouTubeRequests: network.mock.callCount(),
        authorization: 'passed', duplicateVideoRecords: 0 })}`);
});
