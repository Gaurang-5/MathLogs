import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { REGISTER, findRegisterAnchors, rectifyRegister, registerCells, registerQuality } from '../../client/src/features/bulk-marks/registerLayout';
import { editDistance, normalizeRegisterName, rankRegisterStudents, type MatchStudent } from '../../client/src/features/bulk-marks/rosterMatching';

type Truth = { row: number; studentId: string; writtenName: string; identifier: string; scoreText: string; state: 'read' | 'blank' | 'uncertain' | 'invalid' };
type Sheet = { file: string; rows: Truth[] };
type VisionResult = { path: string; text: string; elapsedMs: number };

function chunk(type: string, data: Buffer) {
    const payload = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(payload));
    return Buffer.concat([length, payload, crc]);
}

function pngCrop(image: ReturnType<typeof rectifyRegister>, cell: ReturnType<typeof registerCells>['name']) {
    const width = cell.width * 2, height = cell.height * 2;
    const stride = width * 3 + 1;
    const raw = Buffer.alloc(stride * height);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = ((cell.y + Math.floor(y / 2)) * image.width + cell.x + Math.floor(x / 2)) * 4;
            const out = y * stride + x * 3 + 1;
            raw[out] = image.data[i];
            raw[out + 1] = image.data[i + 1];
            raw[out + 2] = image.data[i + 2];
        }
    }
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4);
    header[8] = 8; header[9] = 2;
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
        chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
    ]);
}

function numeric(text: string) {
    const trimmed = text.trim();
    return /^\d+(\.\d+)?$/.test(trimmed) ? Number(trimmed) : null;
}
const ratio = (num: number, den: number) => ({ numerator: num, denominator: den, rate: den ? num / den : null });

function analyze(sheets: Sheet[], roster: MatchStudent[], maximum: number, resultsByPath: Map<string, VisionResult>,
    source: string, filesDone: Array<{ file: string; geometryMs: number; blocked?: string }>) {
    let truthRows = 0, predictedRows = 0, correctPositions = 0, exactNames = 0, normalizedNames = 0, nameCount = 0, errors = 0, characters = 0;
    let scores = 0, correctScores = 0, identityCorrect = 0, exactOnlyCorrect = 0, records = 0, exactRecords = 0;
    let duplicateNames = 0, duplicateAbstentions = 0, noNumericExpected = 0, abstainedOnUnsafe = 0, corrections = 0;
    const failures: Array<{ sheet: string; row: number; reasons: string[] }> = [];
    for (const sheet of sheets) {
        const elapsed = filesDone.find(entry => entry.file === sheet.file)!;
        let recognitionMs = 0;
        for (let number = 1; number <= REGISTER.rows; number++) {
            const read = (field: string) => {
                const result = resultsByPath.get(join(source, `${sheet.file}-${number}-${field}.png`));
                recognitionMs += result?.elapsedMs ?? 0;
                return result?.text ?? '';
            };
            const [name, identifier, score] = ['name', 'identifier', 'score'].map(read);
            const truth = sheet.rows.find(row => row.row === number);
            const predicted = Boolean(name || identifier || score);
            if (predicted) predictedRows++;
            if (!truth) continue;
            truthRows++;
            if (predicted) correctPositions++;
            const nameTruth = normalizeRegisterName(truth.writtenName);
            const nameObserved = normalizeRegisterName(name);
            if (truth.writtenName) {
                nameCount++;
                if (name.trim().normalize('NFC') === truth.writtenName.normalize('NFC')) exactNames++;
                if (nameObserved === nameTruth) normalizedNames++;
                errors += editDistance(nameTruth, nameObserved);
                characters += Array.from(nameTruth).length;
            }
            const suggestions = rankRegisterStudents(name, identifier, roster);
            if (suggestions.suggested?.id === truth.studentId) identityCorrect++;
            const exact = roster.filter(item => nameObserved && normalizeRegisterName(item.name) === nameObserved);
            if (exact.length === 1 && exact[0].id === truth.studentId) exactOnlyCorrect++;
            const knownDuplicates = roster.filter(item => nameTruth && normalizeRegisterName(item.name) === nameTruth);
            if (!truth.identifier && knownDuplicates.length > 1) {
                duplicateNames++;
                if (!suggestions.suggested) duplicateAbstentions++;
            }
            const parsed = numeric(score);
            const safeScore = parsed !== null && parsed <= maximum ? parsed : null;
            if (truth.state === 'read') {
                scores++;
                records++;
                if (parsed === Number(truth.scoreText)) correctScores++;
                if (safeScore === Number(truth.scoreText) && suggestions.suggested?.id === truth.studentId) exactRecords++;
                else corrections++;
            } else if (truth.state === 'uncertain' || truth.state === 'invalid') {
                noNumericExpected++;
                if (safeScore === null) abstainedOnUnsafe++;
            }
            const reasons = [];
            if (elapsed.blocked) reasons.push('geometry or image quality gate');
            if (truth.writtenName && nameObserved !== nameTruth) reasons.push('name transcription');
            if (suggestions.suggested?.id !== truth.studentId) reasons.push('identity needs review');
            if (truth.state === 'read' && parsed !== Number(truth.scoreText)) reasons.push('numeric transcription');
            if (truth.state !== 'read' && safeScore !== null) reasons.push('unsafe cell looked valid');
            if (reasons.length) failures.push({ sheet: sheet.file, row: truth.row, reasons });
        }
        Object.assign(elapsed, { recognitionMs: Math.round(recognitionMs), totalMs: Math.round(elapsed.geometryMs + recognitionMs) });
    }
    return {
        rowPrecision: ratio(correctPositions, predictedRows), rowRecall: ratio(correctPositions, truthRows),
        exactName: ratio(exactNames, nameCount), normalizedExactName: ratio(normalizedNames, nameCount), characterErrorRate: ratio(errors, characters),
        numericExactMatch: ratio(correctScores, scores), matchingExactNameOnly: ratio(exactOnlyCorrect, truthRows),
        matchingRanked: ratio(identityCorrect, truthRows), duplicateNameAbstentions: ratio(duplicateAbstentions, duplicateNames),
        unsafeScoreAbstentions: ratio(abstainedOnUnsafe, noNumericExpected),
        endToEndCorrectBeforeReview: ratio(exactRecords, records), rowsNeedingCorrectionOrSelection: ratio(corrections, records),
        perRegister: filesDone, failures,
    };
}

const root = join(__dirname, '../tests/fixtures/bulk-register');
const fixture = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')) as {
    sheets: Sheet[]; roster: MatchStudent[]; maxMarks: number;
};
const temporary = mkdtempSync(join(tmpdir(), 'mathlogs-register-bench-'));
try {
    const files: Array<{ path: string }> = [];
    const timings = fixture.sheets.map(sheet => {
        const start = performance.now();
        const path = join(root, sheet.file);
        const [width, height] = execFileSync('magick', [path, '-format', '%w %h', 'info:'], { encoding: 'utf8' }).split(' ').map(Number);
        const pixels = execFileSync('magick', [path, '-depth', '8', 'RGBA:-'], { maxBuffer: 8_000_000 });
        const image = { width, height, data: new Uint8ClampedArray(pixels) };
        const points = findRegisterAnchors(image);
        if (!points) return { file: sheet.file, geometryMs: performance.now() - start, blocked: 'markers not verified' };
        const aligned = rectifyRegister(image, points);
        const warning = registerQuality(aligned);
        if (warning) return { file: sheet.file, geometryMs: performance.now() - start, blocked: warning };
        for (let row = 1; row <= REGISTER.rows; row++) {
            for (const [field, cell] of Object.entries(registerCells(row))) {
                const file = join(temporary, `${sheet.file}-${row}-${field}.png`);
                writeFileSync(file, pngCrop(aligned, cell));
                files.push({ path: file });
            }
        }
        return { file: sheet.file, geometryMs: performance.now() - start };
    });
    writeFileSync(join(temporary, 'files.json'), JSON.stringify(files));
    const start = performance.now();
    const predictions = JSON.parse(execFileSync('swift', [join(__dirname, 'bulkRegisterVision.swift'), join(temporary, 'files.json')],
        { encoding: 'utf8', timeout: 120_000, maxBuffer: 2_000_000 })) as VisionResult[];
    const visionProcessElapsedMs = Math.round(performance.now() - start);
    const result = analyze(fixture.sheets, fixture.roster, fixture.maxMarks, new Map(predictions.map(item => [item.path, item])), temporary, timings);
    console.log(JSON.stringify({
        dataset: 'synthetic fonts, no human writers', engine: 'Apple Vision local accurate text recognition', visionProcessElapsedMs,
        providerCalls: 0, providerCostUsd: 0, fixtures: fixture.sheets.length, ...result,
    }, null, 2));
} finally {
    rmSync(temporary, { recursive: true, force: true });
}
