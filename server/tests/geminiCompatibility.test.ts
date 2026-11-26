import assert from 'node:assert/strict';
import test from 'node:test';
import { GoogleGenerativeAI, type ModelParams } from '@google/generative-ai';
import { buildProbes, captureFixtureRequests, evaluateProbe, satisfiesFixture } from '../scripts/geminiCompatibility';

test('captures application schemas with synthetic text, PDF and sticker inputs', async t => {
    t.mock.method(console, 'warn', () => undefined);
    const savedKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'fixture-only';
    try {
        const probes = buildProbes(await captureFixtureRequests());
        assert.equal(probes.length, 24);
        const pdf = probes.find(probe => probe.fixture === 'quiz-pdf' && probe.profile === 'quiz-fallback-alias')!;
        assert.equal(pdf.params.model, 'gemini-2.5-flash');
        assert.equal(pdf.params.generationConfig?.temperature, 0.7);
        assert.equal(pdf.params.generationConfig?.responseMimeType, 'application/json');
        const file = pdf.parts[0];
        assert.ok(typeof file !== 'string' && 'inlineData' in file && file.inlineData);
        assert.equal(file.inlineData.mimeType, 'application/pdf');
        assert.equal(Buffer.from(file.inlineData.data, 'base64').subarray(0, 5).toString(), '%PDF-');
        const candidate = probes.find(probe => probe.fixture === 'quiz-pdf' && probe.profile === 'quiz-lite-candidate')!;
        assert.equal(candidate.params.model, 'gemini-3.5-flash-lite');
        assert.equal(candidate.params.generationConfig?.temperature, undefined);
        assert.deepEqual(candidate.params.generationConfig?.responseSchema, pdf.params.generationConfig?.responseSchema);
        assert.ok(pdf.params.generationConfig?.responseSchema);
        const ocr = probes.find(probe => probe.fixture === 'sticker-decimal' && probe.profile === 'ocr-fallback')!;
        assert.equal(ocr.params.model, 'gemini-3.8-flash');
        assert.deepEqual((ocr.params.generationConfig as Record<string, unknown>).thinkingConfig, { thinkingLevel: 'low' });
        const sticker = ocr.parts[1];
        assert.ok(typeof sticker !== 'string' && 'inlineData' in sticker && sticker.inlineData);
        assert.equal(sticker.inlineData.mimeType, 'image/png');

        const usage = { promptTokenCount: 20, candidatesTokenCount: 7, thoughtsTokenCount: 2, totalTokenCount: 29 };
        const pass = await evaluateProbe(ocr, async () => ({
            text: () => '{"score":"7.5"}', usageMetadata: usage, modelVersion: 'synthetic-provider',
        }));
        assert.equal(pass.outcome, 'pass');
        assert.deepEqual('tokens' in pass && pass.tokens, { input: 20, output: 7, thinking: 2, total: 29 });
        assert.match(pass.requestSha256, /^[a-f0-9]{64}$/);
        assert.equal((await evaluateProbe(ocr, async () => ({ text: () => 'not JSON' }))).outcome, 'contract_error');
        assert.equal((await evaluateProbe(ocr, async () => ({ text: () => '{"score":"29"}' }))).outcome, 'contract_error');
        const failure = await evaluateProbe(ocr, async () => { throw { status: 429, message: 'must not appear' }; });
        assert.equal(failure.outcome, 'provider_error');
        assert.equal('httpStatus' in failure && failure.httpStatus, 429);
        assert.doesNotMatch(JSON.stringify(failure), /must not appear/);
        const timeout = await evaluateProbe({ ...ocr, timeoutMs: 5 }, async (_params, _parts, signal) => {
            await new Promise((_resolve, reject) => {
                const keepAlive = setTimeout(() => reject(new Error('Abort did not arrive')), 1000);
                signal.addEventListener('abort', () => { clearTimeout(keepAlive); reject(signal.reason); }, { once: true });
            });
            throw new Error('Unreachable');
        });
        assert.equal(timeout.outcome, 'timeout');
    } finally {
        if (savedKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = savedKey;
    }
});

test('quiz contracts require count, document grounding, distinct variants and matching marks', () => {
    const item = { questionText: 'Fixture balloon launch number?', options: ['10', '20', '30', '271'], correctAnswer: '271', marks: 2 };
    const base = { title: 'Fixture', description: '', totalMarks: 2 };
    assert.equal(satisfiesFixture('quiz-pdf', { ...base, questions: [item] }), true);
    assert.equal(satisfiesFixture('quiz-pdf', { ...base, questions: [{ ...item, correctAnswer: '10' }] }), false);
    assert.equal(satisfiesFixture('quiz-text', { ...base, questions: [item, item] }), false);
    const variant = { questionText: 'A second synthetic question', options: ['20', '30', '50', '60'], correctAnswer: '50', marks: 2 };
    assert.equal(satisfiesFixture('quiz-variants', { ...base, pairs: [{ groupLabel: 'Fixture', variantA: item, variantB: variant }] }), true);
    assert.equal(satisfiesFixture('quiz-variants', { ...base, pairs: [{ groupLabel: 'Fixture', variantA: item, variantB: item }] }), false);
    assert.equal(satisfiesFixture('quiz-variants', { ...base, pairs: [{ groupLabel: 'Fixture', variantA: item, variantB: { ...variant, marks: 3 } }] }), false);
    assert.equal(satisfiesFixture('sticker-blank', { score: 'ERROR_UNCERTAIN' }), true);
    assert.equal(satisfiesFixture('sticker-blank', { score: '29' }), false);
});

test('the current quiz path tries the fallback model with the same payload after invalid primary JSON', async t => {
    const savedKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'fixture-only';
    try {
        const { generateTest } = await import('../src/utils/ai/test-generator');
        const calls: Array<{ params: ModelParams; parts: unknown }> = [];
        const quiz = { title: 'Fixture quiz', description: '', totalMarks: 0, questions: [] };
        t.mock.method(GoogleGenerativeAI.prototype, 'getGenerativeModel', (params: ModelParams) => ({
            async generateContent(parts: unknown) {
                calls.push({ params, parts });
                return { response: { text: () => calls.length === 1 ? 'malformed' : JSON.stringify(quiz) } };
            },
        }));
        assert.deepEqual(await generateTest('fixture algebra', '10', 'Easy', 1), quiz);
        assert.deepEqual(calls.map(call => call.params.model), ['gemini-3-flash-preview', 'gemini-2.5-flash']);
        assert.deepEqual(calls[0].parts, calls[1].parts);
        assert.deepEqual(calls[0].params.generationConfig, calls[1].params.generationConfig);
    } finally {
        if (savedKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = savedKey;
    }
});
