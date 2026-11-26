import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import type { Request, Response } from 'express';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { generateAITest, getAITestJobStatus } from '../src/controllers/testController';
import { prisma } from '../src/prisma';
import { FINISHED_QUIZ_JOB_TTL_MS, PENDING_QUIZ_JOB_TTL_MS, QuizGenerationJobs } from '../src/services/quizGenerationJobs';
import { mockPrismaDelegate } from './helpers/mockPrismaDelegate';

const owner = { id: 'teacher-a', instituteId: 'institute-a' };

async function call(handler: (req: Request, res: Response) => Promise<unknown>, req: Partial<Request>) {
    let body: any;
    let status = 200;
    const headers = new Map<string, string>();
    await handler(req as Request, {
        setHeader(name: string, value: string) { headers.set(name, value); },
        status(value: number) { status = value; return this; },
        json(value: unknown) { body = value; return this; },
    } as unknown as Response);
    return { body, status, headers };
}

test('quiz generation handlers keep pending status and results private to the authenticated owner', async t => {
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    let activeInstitute = owner.instituteId;
    const member = mockPrismaDelegate(t, prisma.admin, 'findFirst', async ({ where }) =>
        where.id === owner.id && where.instituteId === activeInstitute ? { id: owner.id } : null);
    const quiz = { title: 'Fixture quiz', description: '', questions: [], totalMarks: 0 };
    let complete!: (value: unknown) => void;
    const providerResponse = new Promise(resolve => { complete = resolve; });
    const provider = t.mock.method(GoogleGenerativeAI.prototype, 'getGenerativeModel', () => ({
        generateContent: () => providerResponse,
    }));
    const body = { topic: 'Algebra', grade: '10', difficulty: 'Easy', questionCount: 1 };
    const user = { ...owner, username: 'teacher-a', role: 'INSTITUTE_ADMIN' };
    assert.equal((await call(generateAITest, { body })).status, 401);
    assert.equal(provider.mock.callCount(), 0);

    const created = await call(generateAITest, { user, body });
    assert.equal(created.status, 200);
    assert.equal(created.headers.get('Cache-Control'), 'no-store');
    const { jobId } = created.body;
    assert.match(jobId, /^[a-f0-9-]{36}$/);
    const get = (principal = user, id = jobId) => call(getAITestJobStatus, { user: principal, params: { jobId: id } });
    assert.deepEqual((await get()).body, { status: 'pending' });
    assert.equal((await get({ ...user, id: 'teacher-b' })).status, 404);

    complete({ response: { text: () => JSON.stringify(quiz) } });
    await nextTurn();
    const authorized = await get();
    assert.equal(authorized.status, 200);
    assert.equal(authorized.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(authorized.body, { status: 'completed', result: { ...quiz, warnings: [] } });
    const missing = await get(user, 'missing');
    assert.equal(missing.status, 404);
    for (const principal of [
        { ...user, id: 'teacher-b' },
        { ...user, instituteId: 'institute-b' },
        { ...user, supportSessionId: 'support-session' },
    ]) {
        const unauthorized = await get(principal);
        assert.equal(unauthorized.status, missing.status);
        assert.deepEqual(unauthorized.body, missing.body);
        assert.equal(unauthorized.headers.get('Cache-Control'), 'no-store');
    }
    activeInstitute = 'institute-b';
    assert.deepEqual((await get()).body, missing.body);
    assert.equal((await call(generateAITest, { user, body })).status, 403);
    assert.equal(provider.mock.callCount(), 1);
    activeInstitute = owner.instituteId;
    now += FINISHED_QUIZ_JOB_TTL_MS;
    const membershipReadsBeforeExpiryCheck = member.mock.callCount();
    const expired = await get();
    assert.equal(expired.status, 404);
    assert.deepEqual(expired.body, missing.body);
    assert.equal(expired.headers.get('Cache-Control'), 'no-store');
    assert.equal(member.mock.callCount(), membershipReadsBeforeExpiryCheck);
    assert.equal((await call(getAITestJobStatus, { params: { jobId } })).status, 401);
});

test('a support job belongs to its initiating support session', () => {
    const jobs = new QuizGenerationJobs<string>();
    const supportOwner = { ...owner, supportSessionId: 'support-a' };
    const id = jobs.start(supportOwner);
    assert.deepEqual(jobs.get(id, supportOwner), { status: 'pending' });
    assert.equal(jobs.get(id, owner), undefined);
    assert.equal(jobs.get(id, { ...owner, supportSessionId: 'support-b' }), undefined);
});

test('pending and completed jobs expire without extending retention on polls', () => {
    let now = 0;
    const jobs = new QuizGenerationJobs<string>(() => now);
    const pending = jobs.start(owner);
    const finished = jobs.start(owner);
    now = 100;
    jobs.finish(finished, { status: 'completed', result: 'fixture result' });
    now = FINISHED_QUIZ_JOB_TTL_MS + 99;
    assert.deepEqual(jobs.get(finished, owner), { status: 'completed', result: 'fixture result' });
    now++;
    assert.equal(jobs.get(finished, owner), undefined);

    now = PENDING_QUIZ_JOB_TTL_MS;
    jobs.finish(pending, { status: 'completed', result: 'late result' });
    assert.equal(jobs.get(pending, owner), undefined);
    assert.equal(jobs.get('missing', owner), undefined);
    assert.equal(jobs.get(jobs.start(owner), owner)?.status, 'pending');
});
