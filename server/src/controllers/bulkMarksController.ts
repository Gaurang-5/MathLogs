import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../prisma';
import { MarkWriteError } from '../services/markWriteService';
import { authorizeBulkExam, bulkCommitSchema, commitBulkReview, openBulkReview, verifyBulkReview } from '../services/bulkMarksService';
import { extractBulkScores, extractBulkWithGemini, validateScoreStrip } from '../services/bulkMarksExtraction';

function providerAllowed() {
    return process.env.BULK_MARKS_GEMINI_ENABLED === 'true' &&
        process.env.BULK_MARKS_GEMINI_APPROVAL?.trim() &&
        Boolean(process.env.VITE_GEMINI_API_KEY || process.env.GEMINI_API_KEY);
}

export function requireBulkMarks(req: Request, res: Response, next: NextFunction) {
    res.setHeader('Cache-Control', 'no-store');
    const institutes = (process.env.BULK_MARKS_ALLOWED_INSTITUTE_IDS ?? '').split(',').map(id => id.trim());
    if (process.env.BULK_MARKS_ENABLED !== 'true' || !req.user?.instituteId || !institutes.includes(req.user.instituteId)) {
        return res.status(404).json({ error: 'Bulk marks are unavailable.' });
    }
    return next();
}

function respondError(res: Response, error: unknown) {
    if (error instanceof MarkWriteError) return res.status(error.status).json({ error: error.message });
    return res.status(500).json({ error: 'Could not complete bulk review. Try again.' });
}

export async function getBulkMarksReview(req: Request, res: Response) {
    try {
        const review = await openBulkReview(req.user, String(req.params.id));
        return res.json({ ...review, scoreOcrEnabled: Boolean(providerAllowed()) });
    } catch (error) {
        return respondError(res, error);
    }
}

const extractionInput = z.object({
    review: z.string().min(1).max(4096),
    scoreStrip: z.string().min(1).max(384_000),
}).strict();

export async function extractBulkRegisterScores(req: Request, res: Response) {
    const input = extractionInput.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'The score crop or review is invalid.' });
    const testId = String(req.params.id);
    try {
        await authorizeBulkExam(prisma, req.user, testId);
        verifyBulkReview(req.user, testId, input.data.review);
    } catch (error) {
        return respondError(res, error);
    }
    if (!providerAllowed()) return res.status(503).json({ error: 'Score OCR is unavailable. Enter scores from the register.' });
    let strip: Buffer;
    try {
        strip = validateScoreStrip(input.data.scoreStrip);
    } catch {
        return res.status(400).json({ error: 'Use a score crop from the supported register.' });
    }
    const controller = new AbortController();
    const disconnected = () => controller.abort();
    res.once('close', disconnected);
    try {
        const result = await extractBulkScores(strip, extractBulkWithGemini, controller.signal);
        if (!controller.signal.aborted) return res.json(result);
    } catch {
        if (!controller.signal.aborted) {
            return res.status(502).json({ error: 'Could not read the score cells. Retry or enter the scores manually.' });
        }
    } finally {
        res.off('close', disconnected);
    }
}

export async function commitBulkRegister(req: Request, res: Response) {
    const input = bulkCommitSchema.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Confirm the selected rows and review any invalid scores.' });
    try {
        return res.json(await commitBulkReview(req.user, String(req.params.id), input.data));
    } catch (error) {
        return respondError(res, error);
    }
}
