import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { BULK_REGISTER_ROWS, bulkCommitSchema } from '../src/services/bulkMarksService';
import { extractBulkScores, parseBulkScoreResponse, validateScoreStrip, SCORE_STRIP_WIDTH, SCORE_STRIP_HEIGHT } from '../src/services/bulkMarksExtraction';
import { requireBulkMarks } from '../src/controllers/bulkMarksController';

function pngChunk(type: string, data: Buffer) {
    const content = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4);
    const checksum = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    checksum.writeUInt32BE(crc32(content));
    return Buffer.concat([length, content, checksum]);
}

function samplePng() {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(SCORE_STRIP_WIDTH, 0);
    header.writeUInt32BE(SCORE_STRIP_HEIGHT, 4);
    header[8] = 8;
    header[9] = 2;
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        pngChunk('IHDR', header),
        pngChunk('tEXt', Buffer.from('test\0remove this annotation')),
        pngChunk('IDAT', deflateSync(Buffer.alloc((SCORE_STRIP_WIDTH * 3 + 1) * SCORE_STRIP_HEIGHT))),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}

const scoreRows = Array.from({ length: BULK_REGISTER_ROWS }, (_, index) => ({ row: index + 1, state: 'blank', score: '' }));

test('score crops are bounded PNGs and metadata is stripped before provider transport', () => {
    const data = samplePng();
    const strip = validateScoreStrip(data.toString('base64'));
    assert.ok(strip.length < data.length);
    assert.ok(!strip.includes(Buffer.from('annotation')));
    assert.throws(() => validateScoreStrip(data.subarray(0, 33).toString('base64')));
    assert.throws(() => validateScoreStrip(Buffer.from('invalid').toString('base64')));
    const changed = Buffer.from(data);
    changed[19] = 42;
    assert.throws(() => validateScoreStrip(changed.toString('base64')));
});

test('extraction keeps row position, blank, zero, invalid and uncertain readings distinct', () => {
    const items = [...scoreRows];
    items[0] = { row: 1, state: 'read', score: '0' };
    items[4] = { row: 5, state: 'read', score: '7/10' };
    items[7] = { row: 8, state: 'uncertain', score: '3' };
    const rows = parseBulkScoreResponse(JSON.stringify({ rows: items.reverse() }));
    assert.deepEqual(rows[0], { row: 1, score: 0, state: 'read' });
    assert.deepEqual(rows[3], { row: 4, score: null, state: 'blank' });
    assert.deepEqual(rows[4], { row: 5, score: null, state: 'uncertain' });
    assert.deepEqual(rows[7], { row: 8, score: null, state: 'uncertain' });
    assert.throws(() => parseBulkScoreResponse(JSON.stringify({ rows: [...scoreRows.slice(1), scoreRows[1]] })));
    assert.throws(() => parseBulkScoreResponse('<invalid>'));
});

test('bulk score extraction stops even when the provider hangs and rejects a malformed response', async () => {
    const png = validateScoreStrip(samplePng().toString('base64'));
    const controller = new AbortController();
    const keepAlive = setTimeout(() => undefined, 500);
    try {
        await assert.rejects(extractBulkScores(png, () => new Promise(() => undefined), controller.signal, 20), { name: 'TimeoutError' });
        await assert.rejects(extractBulkScores(png, async () => ({ text: 'unknown' }), controller.signal));
        const result = await extractBulkScores(png, async () => ({
            text: JSON.stringify({ rows: scoreRows }), modelVersion: 'fixture', usage: { totalTokenCount: 127 },
        }), controller.signal);
        assert.equal(result.rows.length, BULK_REGISTER_ROWS);
        assert.equal(result.modelVersion, 'fixture');
        assert.deepEqual(result.usage, { totalTokenCount: 127 });
        controller.abort();
        await assert.rejects(extractBulkScores(png, async () => assert.fail('Aborted request must not start OCR'), controller.signal));
    } finally {
        clearTimeout(keepAlive);
    }
});

test('bulk imports require an affirmative final confirmation and valid numeric score', () => {
    const body = { review: 'token', confirmed: true, rows: [{ row: 1, studentId: 'fixture', score: 0, overwrite: false, snapshot: 'target' }] };
    assert.equal(bulkCommitSchema.safeParse(body).success, true);
    assert.equal(bulkCommitSchema.safeParse({ ...body, confirmed: false }).success, false);
    assert.equal(bulkCommitSchema.safeParse({ ...body, rows: [{ ...body.rows[0], score: -1 }] }).success, false);
    assert.equal(bulkCommitSchema.safeParse({ ...body, rows: [{ ...body.rows[0], score: null }] }).success, false);
});

test('bulk route flag defaults closed and uses an exact institute allowlist', t => {
    const savedEnabled = process.env.BULK_MARKS_ENABLED;
    const savedAllowlist = process.env.BULK_MARKS_ALLOWED_INSTITUTE_IDS;
    t.after(() => {
        if (savedEnabled == null) delete process.env.BULK_MARKS_ENABLED; else process.env.BULK_MARKS_ENABLED = savedEnabled;
        if (savedAllowlist == null) delete process.env.BULK_MARKS_ALLOWED_INSTITUTE_IDS; else process.env.BULK_MARKS_ALLOWED_INSTITUTE_IDS = savedAllowlist;
    });
    const call = (instituteId: string) => {
        let status = 200;
        let allowed = false;
        const response = { setHeader() {}, status(code: number) { status = code; return this; }, json() {} };
        requireBulkMarks({ user: { instituteId } } as never, response as never, (() => { allowed = true; }) as never);
        return { status, allowed };
    };
    delete process.env.BULK_MARKS_ENABLED;
    process.env.BULK_MARKS_ALLOWED_INSTITUTE_IDS = 'fixture-a';
    assert.deepEqual(call('fixture-a'), { status: 404, allowed: false });
    process.env.BULK_MARKS_ENABLED = 'true';
    assert.deepEqual(call('fixture'), { status: 404, allowed: false });
    assert.deepEqual(call('fixture-a'), { status: 200, allowed: true });
});
