import assert from 'node:assert/strict';
import test from 'node:test';
import { configuredYouTube, fixtureChannelId, fixtureVideoId } from '../src/services/youtube/fixture';
import { suggestCurriculum } from '../src/services/youtube/mapping';
import { durationInSeconds, prepareOfficialYouTube } from '../src/services/youtube/official';
import { parseChannelRef } from '../src/services/youtube/provider';

test('channel references are parsed locally and unsupported hosts and paths are rejected', () => {
    const id = fixtureChannelId('A');
    const handle = { type: 'handle', value: '@mathlogs-fixture-a' };
    assert.deepEqual(parseChannelRef(id), { type: 'id', value: id });
    assert.deepEqual(parseChannelRef(`https://www.youtube.com/channel/${id}`), { type: 'id', value: id });
    assert.deepEqual(parseChannelRef('https://m.youtube.com/@mathlogs-fixture-a?si=abc'), handle);
    assert.deepEqual(parseChannelRef(' @mathlogs-fixture-a '), handle);
    assert.deepEqual(parseChannelRef('https://youtube.com/user/aValidName'), { type: 'username', value: 'aValidName' });
    for (const value of ['http://youtube.com/@mathlogs-fixture-a', 'https://youtube.com.evil.test/@a123',
        'https://a123@youtube.com/@mathlogs-fixture-a', 'https://youtu.be/abcdefghijkl', 'https://youtube.com/watch?v=123',
        'https://youtube.com:81/@mathlogs-fixture-a', 'https://youtube.com/channel/not-an-id', 'https://youtube.com/@mathlogs-fixture-a/videos']) {
        assert.throws(() => parseChannelRef(value), { status: 422 });
    }
});

test('teacher-authored classifications handle English and Hindi and retain conflicting exercise values', () => {
    assert.deepEqual(suggestCurriculum('Class 10 Chapter 8 Exercise 13.2 Question 5').values,
        { grade: '10', chapter: '8', exercise: '13.2', question: '5' });
    assert.deepEqual(suggestCurriculum('कक्षा १० अध्याय ८ EX-१३.१० Q५').values,
        { grade: '10', chapter: '8', exercise: '13.10', question: '5' });
    assert.deepEqual(suggestCurriculum('Ex 13.1; EX-13.10; Q5; Question 8'),
        { values: {}, ambiguous: ['exercise', 'question'] });
    assert.equal(suggestCurriculum('Ex 13.10 ka solution dikhao').values.exercise, '13.10');
    assert.equal(suggestCurriculum('Practice derivatives').values.exercise, undefined);
});

test('runtime stays offline in disabled, official and production fixture modes', async t => {
    const remote = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network'); });
    for (const env of [{}, { LEARNING_YOUTUBE_MODE: 'official' }, { NODE_ENV: 'production', LEARNING_YOUTUBE_MODE: 'fixture' }]) {
        assert.throws(() => configuredYouTube(env), { status: 404 });
    }
    const local = configuredYouTube({ NODE_ENV: 'test', LEARNING_YOUTUBE_MODE: 'fixture' });
    assert.equal((await local.channel(parseChannelRef('@mathlogs-fixture-a'), new AbortController().signal))?.id, fixtureChannelId('A'));
    assert.equal(remote.mock.callCount(), 0);
});

test('official adapter uses fixed read endpoints with injected mock, parses restrictive defaults and maps errors', async t => {
    const remote = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network'); });
    const id = fixtureChannelId('A');
    const video = fixtureVideoId('A', 1);
    const uploads = 'UUFixtureUploadsA';
    const calls: URL[] = [];
    const signal = new AbortController().signal;
    const provider = prepareOfficialYouTube(async (url, received) => {
        calls.push(url);
        assert.equal(received, signal);
        if (url.pathname.endsWith('/channels')) return Response.json({ items: [
            { id, snippet: { title: 'Fixture channel' }, contentDetails: { relatedPlaylists: { uploads } } },
        ] });
        if (url.pathname.endsWith('/playlists')) return Response.json({ items: [{ id: uploads, snippet: { title: 'Sample playlist' } }], nextPageToken: 'cursor' });
        if (url.pathname.endsWith('/playlistItems')) return Response.json({ items: [{ snippet: { position: 0 }, contentDetails: { videoId: video } }] });
        return Response.json({ items: [{ id: video, snippet: { channelId: id, title: 'Sample video' },
            status: { privacyStatus: 'public', embeddable: true }, contentDetails: { duration: 'PT9M2S', regionRestriction: { allowed: ['IN'] } } }] });
    });
    assert.deepEqual(await provider.channel(parseChannelRef('@mathlogs-fixture-a'), signal), { id, title: 'Fixture channel', uploadsId: uploads });
    assert.equal((await provider.playlists(id, 'prior', signal)).next, 'cursor');
    assert.deepEqual((await provider.entries(uploads, 'cursor', signal)).items, [{ id: video, position: 0 }]);
    const [item] = await provider.videos([video], signal);
    assert.equal(item.durationSeconds, 542);
    assert.equal(item.embeddable, false);
    assert.equal(item.madeForKids, null);
    assert.equal(calls.length, 4);
    assert.ok(calls.every(url => url.origin === 'https://www.googleapis.com' && !url.searchParams.has('key')));
    assert.equal(calls[0].searchParams.get('forHandle'), '@mathlogs-fixture-a');
    assert.equal(calls[1].searchParams.get('pageToken'), 'prior');
    assert.equal(calls[3].searchParams.has('maxResults'), false);
    assert.equal(durationInSeconds('P1DT3H4M'), 97440);
    for (const invalid of ['', 'seven', 'P', 'PT', 'PT99999999S']) assert.equal(durationInSeconds(invalid), null);

    for (const [status, reason, code] of [[429, '', 'RATE_LIMIT'], [403, 'quotaExceeded', 'PROVIDER_QUOTA'], [401, '', 'AUTH_REVOKED'],
        [503, '', 'TRANSIENT'], [404, '', 'NOT_FOUND'], [200, '', 'INVALID_RESPONSE']] as const) {
        const mock = prepareOfficialYouTube(async () => Response.json({ error: { errors: [{ reason }] } }, { status, headers: { 'Retry-After': '7' } }));
        await assert.rejects(mock.channel({ type: 'id', value: id }, signal), status === 429 ? { code, retryAfterSeconds: 7 } : { code });
    }
    assert.equal(remote.mock.callCount(), 0);
});
