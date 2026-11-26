// Offline contract capture of the unchanged legacy receipt adapter. No provider access.
const { require: tsxRequire } = require('../../server/node_modules/tsx/dist/cjs/api/index.cjs');
const assert = require('node:assert/strict');
const { GoogleGenerativeAI } = tsxRequire('../../server/node_modules/@google/generative-ai/dist/index.js', __filename);
process.env.GEMINI_API_KEY = 'synthetic-fixture-only';
delete process.env.VITE_GEMINI_API_KEY;
globalThis.fetch = async () => { throw new Error('Network disabled in M1 fixture'); };
let params;
let parts;
const expected = { amountPaid: 1250.25, date: '2026-01-02', senderName: 'Synthetic payer', upiId: 'fixture-only' };
GoogleGenerativeAI.prototype.getGenerativeModel = function (value) {
    params = value;
    return { generateContent: async (input) => {
        parts = input;
        return { response: { text: () => JSON.stringify(expected) } };
    } };
};
const { processReceiptScreenshot } = tsxRequire('../../server/src/utils/ai/receipt-scanner.ts', __filename);
(async () => {
    const actual = await processReceiptScreenshot(Buffer.from('synthetic-image-contract-bytes'));
    assert.deepEqual(actual, { ...expected, confidence: .95 });
    assert.equal(params.model, 'gemini-2.5-flash');
    assert.equal(params.generationConfig.temperature, .1);
    assert.equal(params.generationConfig.responseMimeType, 'application/json');
    assert.equal(parts[1].inlineData.mimeType, 'image/jpeg');
    assert.deepEqual(params.generationConfig.responseSchema.required, ['amountPaid', 'date', 'senderName', 'upiId']);
    console.log(JSON.stringify({ mode: 'offline', passed: true, model: params.model,
        syntheticBytesOnly: true, liveCompatibility: false }));
})().catch(() => { console.error('Receipt fixture failed'); process.exitCode = 1; });
