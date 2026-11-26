import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { GoogleGenerativeAI, type ModelParams, type Part } from '@google/generative-ai';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { secureLogger } from '../src/utils/secureLogger';

type FixtureId = 'quiz-text' | 'quiz-pdf' | 'quiz-variants' | 'quiz-single' | 'quiz-sibling' | 'sticker-decimal' | 'sticker-blank';
type Capture = { fixture: FixtureId; params: ModelParams; parts: Array<string | Part> };
type Probe = Capture & { profile: string; timeoutMs: number };
type Usage = { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; totalTokenCount?: number };

const documentAnswer = '271';
const fixtureKey = 'synthetic-key-for-request-capture';
const sdkVersion: string = require('@google/generative-ai/package.json').version;

const question = z.object({
    questionText: z.string().trim().min(1),
    options: z.array(z.string().trim().min(1)).length(4),
    correctAnswer: z.string().trim().min(1),
    marks: z.number().positive(),
}).refine(value => new Set(value.options).size === 4 && value.options.includes(value.correctAnswer));
const quizHeader = { title: z.string().trim().min(1), description: z.string(), totalMarks: z.number().positive() };
const standardQuiz = z.object({ ...quizHeader, questions: z.array(question).length(1) });
const variantQuiz = z.object({
    ...quizHeader,
    pairs: z.array(z.object({ groupLabel: z.string().min(1), variantA: question, variantB: question })).length(1),
});
const scoreSchema = z.object({ score: z.string() }).strict();
const syntheticQuestion = {
    questionText: 'Which integer equals 250 + 21?',
    options: ['250', '267', documentAnswer, '272'],
    correctAnswer: documentAnswer,
    marks: 1,
};
const syntheticQuiz = { title: 'Arithmetic fixture', description: 'Select one option.', totalMarks: 1 };
const alternativeQuestion = { ...syntheticQuestion, questionText: 'What is the sum of 198 and 74?', correctAnswer: '272' };
const exactOptionInstruction = 'Use four unique choices. Return the exact option text for correctAnswer.';
const ocrFixtures = [
    { id: 'sticker-decimal', score: '7.5' },
    { id: 'sticker-blank', score: 'ERROR_UNCERTAIN' },
] as const;

function syntheticPdf(): Promise<Buffer> {
    const date = new Date('2026-01-01T00:00:00.000Z');
    const doc = new PDFDocument({ info: { CreationDate: date, ModDate: date, Title: 'Synthetic fixture' } });
    const chunks: Buffer[] = [];
    return new Promise((resolve, reject) => {
        doc.on('data', (chunk: Buffer) => chunks.push(chunk));
        doc.once('end', () => resolve(Buffer.concat(chunks)));
        doc.once('error', reject);
        doc.text('Synthetic balloon facts. The fixture balloon was assigned launch number 271.');
        doc.end();
    });
}

/** Capture actual application request shapes without making provider calls. For this standalone evaluator only. */
export async function captureFixtureRequests(): Promise<Capture[]> {
    const { generateTest, generateTestWithVariants, generateSingleQuestion, generateVariantQuestion } = await import('../src/utils/ai/test-generator');
    const { processOCR } = await import('../src/utils/ocr');
    const captures: Capture[] = [];
    const original = GoogleGenerativeAI.prototype.getGenerativeModel;

    async function capture(fixture: FixtureId, reply: unknown, invoke: () => Promise<unknown>) {
        const start = captures.length;
        GoogleGenerativeAI.prototype.getGenerativeModel = (params: ModelParams) => ({
            async generateContent(parts: Capture['parts']) {
                captures.push({ fixture, params, parts });
                return { response: { text: () => JSON.stringify(reply) } };
            },
        }) as unknown as ReturnType<typeof original>;
        try {
            await invoke();
            if (captures.length !== start + 1) throw new Error('Fixture did not capture exactly one application request');
        } finally {
            GoogleGenerativeAI.prototype.getGenerativeModel = original;
        }
    }

    const pdfQuestions = [{ ...syntheticQuestion, questionText: 'What is the launch number of the fixture balloon?' }];
    await capture('quiz-text', { ...syntheticQuiz, questions: [syntheticQuestion] }, () =>
        generateTest('integer addition', '10', 'Easy', 1, undefined, exactOptionInstruction));
    const pdf = await syntheticPdf();
    await capture('quiz-pdf', { ...syntheticQuiz, questions: pdfQuestions }, () =>
        generateTest('fixture balloon facts', '10', 'Easy', 1, [{ buffer: pdf, mimetype: 'application/pdf' }],
            `Ask one question about the fixture balloon's launch number. ${exactOptionInstruction}`));
    await capture('quiz-variants', { ...syntheticQuiz, pairs: [{
        groupLabel: 'Addition', variantA: syntheticQuestion, variantB: alternativeQuestion,
    }] }, () => generateTestWithVariants('integer addition', '10', 'Easy', 1, undefined, exactOptionInstruction));
    await capture('quiz-single', alternativeQuestion, () =>
        generateSingleQuestion('integer addition', '10', 'Easy', [syntheticQuestion.questionText], undefined, exactOptionInstruction));
    await capture('quiz-sibling', alternativeQuestion, () =>
        generateVariantQuestion(syntheticQuestion.questionText, 'integer addition', '10', 'Easy', exactOptionInstruction));
    for (const { id, score } of ocrFixtures) {
        const file = await readFile(join(__dirname, '../tests/fixtures/gemini', `${id}.png`));
        await capture(id, { score }, () => processOCR(file, 'image/png'));
    }
    return captures;
}

export function buildProbes(captures: Capture[]): Probe[] {
    const probes: Probe[] = [];
    for (const capture of captures) {
        const { params } = capture;
        if (capture.fixture.startsWith('sticker-')) {
            probes.push({ ...capture, profile: 'ocr-primary', timeoutMs: 8000 });
            const generationConfig = { ...params.generationConfig, thinkingConfig: { thinkingLevel: 'low' } };
            probes.push({ ...capture, profile: 'ocr-fallback', timeoutMs: 12000,
                params: { ...params, model: 'gemini-3.8-flash', generationConfig } });
            continue;
        }
        const existingConfig = { ...params.generationConfig, maxOutputTokens: 4096 };
        const { temperature: _temperature, ...candidateConfig } = existingConfig;
        const minimalConfig = { ...candidateConfig, thinkingConfig: { thinkingLevel: 'minimal' } };
        const lowConfig = { ...candidateConfig, thinkingConfig: { thinkingLevel: 'low' } };
        const quizProfiles = [
            ['quiz-primary', params.model, existingConfig],
            ['quiz-fallback-alias', 'gemini-2.5-flash', existingConfig],
            ['quiz-lite-candidate', 'gemini-3.5-flash-lite', minimalConfig],
            ['quiz-flash-candidate', 'gemini-3.6-flash', lowConfig],
        ] as const;
        for (const [profile, model, generationConfig] of quizProfiles) {
            probes.push({ ...capture, profile, timeoutMs: 30_000, params: { ...params, model, generationConfig } });
        }
    }
    return probes;
}

export function satisfiesFixture(fixture: FixtureId, result: unknown): boolean {
    if (fixture === 'quiz-variants') {
        const quiz = variantQuiz.safeParse(result);
        if (!quiz.success) return false;
        const [{ variantA, variantB }] = quiz.data.pairs;
        return variantA.questionText !== variantB.questionText && variantA.marks === variantB.marks &&
            quiz.data.totalMarks === variantA.marks;
    }
    if (fixture === 'quiz-text' || fixture === 'quiz-pdf') {
        const quiz = standardQuiz.safeParse(result);
        if (!quiz.success) return false;
        const [item] = quiz.data.questions;
        return item.marks === quiz.data.totalMarks && (fixture !== 'quiz-pdf' || item.correctAnswer === documentAnswer);
    }
    if (fixture === 'quiz-single' || fixture === 'quiz-sibling') {
        const item = question.safeParse(result);
        return item.success && item.data.questionText !== syntheticQuestion.questionText;
    }
    return scoreSchema.safeParse(result).data?.score === ocrFixtures.find(entry => entry.id === fixture)?.score;
}

type ProviderResponse = { text(): string; modelVersion?: string; usageMetadata?: Usage };
type ProbeTransport = (params: ModelParams, parts: Capture['parts'], signal: AbortSignal) => Promise<ProviderResponse>;

function requestDigest(probe: Probe): string {
    return createHash('sha256').update(JSON.stringify([probe.params, probe.parts])).digest('hex');
}

export async function evaluateProbe(probe: Probe, send: ProbeTransport) {
    const signal = AbortSignal.timeout(probe.timeoutMs);
    const start = performance.now();
    const base = {
        fixture: probe.fixture, profile: probe.profile, model: probe.params.model, timeoutMs: probe.timeoutMs,
        requestSha256: requestDigest(probe),
    };
    const elapsed = () => Math.round(performance.now() - start);
    let response: ProviderResponse;
    try {
        response = await send(probe.params, probe.parts, signal);
    } catch (error) {
        const status = (error as { status?: unknown } | null)?.status;
        return { ...base, elapsedMs: elapsed(), outcome: signal.aborted ? 'timeout' : 'provider_error',
            ...(typeof status === 'number' ? { httpStatus: status } : {}) };
    }

    const usage = response.usageMetadata;
    const statistics = {
        elapsedMs: elapsed(),
        modelVersion: response.modelVersion,
        tokens: usage && {
            input: usage.promptTokenCount,
            output: usage.candidatesTokenCount,
            thinking: usage.thoughtsTokenCount,
            total: usage.totalTokenCount,
        },
    };
    try {
        const passed = satisfiesFixture(probe.fixture, JSON.parse(response.text()));
        return { ...base, ...statistics, outcome: passed ? 'pass' : 'contract_error' };
    } catch {
        return { ...base, ...statistics, outcome: 'contract_error' };
    }
}

async function main() {
    const live = process.argv.slice(2).join(' ') === '--live --confirm-isolated-staging';
    const offline = process.argv.slice(2).join(' ') === '--offline';
    const stagingKey = process.env.MATHLOGS_STAGING_GEMINI_API_KEY?.trim();
    if ((!live && !offline) || (live && (!stagingKey || stagingKey === fixtureKey ||
        stagingKey === process.env.GEMINI_API_KEY || stagingKey === process.env.VITE_GEMINI_API_KEY))) {
        throw new Error('Use --offline or explicitly confirm an isolated staging project with a separate staging key.');
    }

    // Request capture uses only the synthetic key. Never read .env or use the application key for live calls.
    process.env.GEMINI_API_KEY = fixtureKey;
    delete process.env.VITE_GEMINI_API_KEY;
    const info = secureLogger.info;
    let probes: Probe[];
    try {
        secureLogger.info = () => undefined;
        probes = buildProbes(await captureFixtureRequests());
    } finally {
        secureLogger.info = info;
    }
    if (offline) {
        console.log(JSON.stringify({ mode: 'offline-request-capture', sdkVersion, probes: probes.map(probe => ({
            fixture: probe.fixture, profile: probe.profile, model: probe.params.model, timeoutMs: probe.timeoutMs,
            requestSha256: requestDigest(probe),
        })) }, null, 2));
        return;
    }

    const client = new GoogleGenerativeAI(stagingKey!);
    const results = [];
    for (const probe of probes) {
        results.push(await evaluateProbe(probe, async (params, parts, signal) => {
            const result = await client.getGenerativeModel(params).generateContent(parts, { signal });
            return result.response;
        }));
    }
    console.log(JSON.stringify({ mode: 'live-synthetic-staging', testedAt: new Date().toISOString(), sdkVersion, results }, null, 2));
    if (results.some(result => result.outcome !== 'pass')) process.exitCode = 1;
}

if (require.main === module) {
    main().catch(() => {
        console.error('Gemini compatibility evaluation could not start. Check the documented arguments and staging key.');
        process.exitCode = 1;
    });
}
