import { Worker } from 'node:worker_threads';
import { join } from 'node:path';
import sharp from 'sharp';
import { LearningProcessingState, Prisma } from '@prisma/client';
import { LibraryError } from './contract';

export const MAX_LIBRARY_UPLOAD = 8 * 1024 * 1024;
export type SourcePage = { page: number | null; text: string; needsReview: boolean };
export type ProcessingResult = {
    state: LearningProcessingState;
    warning?: string;
    metadata: Prisma.InputJsonObject;
    pages: SourcePage[];
};

function extractPdf(bytes: Buffer, includeText: boolean) {
    return new Promise<{ pages: { page: number; text: string }[]; metadata: Prisma.InputJsonObject } | null>(resolve => {
        const worker = new Worker(join(__dirname, '../../../scripts/learningPdfWorker.cjs'), {
            workerData: { bytes: new Uint8Array(bytes), includeText },
            env: {},
            execArgv: [],
            resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32 },
        });
        const finish = (result: { pages: { page: number; text: string }[]; metadata: Prisma.InputJsonObject } | null) => {
            clearTimeout(timer);
            void worker.terminate();
            resolve(result);
        };
        const timer = setTimeout(() => finish(null), 8_000);
        worker.once('message', finish);
        worker.once('error', () => finish(null));
        worker.once('exit', () => finish(null));
    });
}

export function normalizeLearningText(text: string) {
    return text.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
}

export function textPages(text: string): ProcessingResult {
    return { state: 'READY', metadata: {}, pages: [{ page: null, text: normalizeLearningText(text), needsReview: false }] };
}

export function learningSegments(processing: ProcessingResult, searchable: boolean) {
    return processing.pages.flatMap(page => {
        if (!searchable || !page.text) return [{ page: page.page, text: '', needsReview: page.needsReview }];
        const parts = Array.from(page.text);
        const chunks: Array<{ page: number | null; text: string; needsReview: boolean }> = [];
        for (let start = 0; start < parts.length; start += 1800) {
            chunks.push({ page: page.page, text: parts.slice(start, start + 1950).join(''), needsReview: page.needsReview });
        }
        return chunks;
    }).map((segment, ordinal) => ({ ...segment, ordinal }));
}

export async function processLearningFile(kind: 'PDF' | 'IMAGE' | 'TEXT', bytes: Buffer, mime: string, includeText = true): Promise<ProcessingResult> {
    if (!bytes.length || bytes.length > MAX_LIBRARY_UPLOAD) throw new LibraryError(413, 'Invalid upload size.');
    if (kind === 'TEXT') {
        if (mime !== 'text/plain' || bytes.length > 1024 * 1024) throw new LibraryError(415, 'Use a UTF-8 text file up to 1 MiB.');
        let raw: string;
        try { raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
        catch { throw new LibraryError(422, 'The text file is not valid UTF-8.'); }
        if (raw.includes('\u0000') || !raw.trim()) throw new LibraryError(422, 'The text file is empty or contains binary data.');
        return textPages(includeText ? raw : '');
    }
    if (kind === 'IMAGE') {
        if (!['image/png', 'image/jpeg'].includes(mime)) throw new LibraryError(415, 'Use PNG or JPEG images.');
        const png = mime === 'image/png';
        if (png ? bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' : bytes.subarray(0, 3).toString('hex') !== 'ffd8ff') {
            throw new LibraryError(415, 'The image type does not match the uploaded bytes.');
        }
        try {
            const image = sharp(bytes, { limitInputPixels: 12_000_000, failOn: 'warning' });
            const metadata = await image.metadata();
            if (mime !== `image/${metadata.format}` || !metadata.width || !metadata.height || (metadata.pages ?? 1) !== 1) {
                throw new Error('Unexpected image format');
            }
            await image.resize(1, 1).raw().toBuffer();
            return { state: 'REVIEW', warning: 'Image text and diagrams require visual review. OCR is disabled.',
                pages: [{ page: 1, text: '', needsReview: true }], metadata: { width: metadata.width, height: metadata.height } };
        } catch {
            throw new LibraryError(422, 'The image is invalid, unsupported or too large.');
        }
    }
    if (mime !== 'application/pdf' || !/^%PDF-\d\.\d/.test(bytes.subarray(0, 8).toString('ascii'))) {
        throw new LibraryError(415, 'Use a valid PDF.');
    }
    const pdf = await extractPdf(bytes, includeText);
    if (!pdf) return { state: 'FAILED', warning: 'PDF text extraction failed. Use an unencrypted PDF with at most 80 pages.',
        metadata: {}, pages: [] };
    const pages = pdf.pages.map(page => ({ ...page, text: normalizeLearningText(page.text), needsReview: true }));
    return { state: 'REVIEW', warning: 'Check the original pages for equations, reading order, diagrams and unreadable text.',
        pages, metadata: pdf.metadata };
}
