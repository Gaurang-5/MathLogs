import express, { type Request } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { quizActivityLimiter } from '../middleware/security';
import { prisma } from '../prisma';
import { answerMap, assessmentDeliveryAdmissionEnabled, deliveryId, DeliveryError } from '../services/assessmentDeliveryContract';
import { createAssessmentDelivery, readAssessmentReceipt, type AssessmentDeliveryPins } from '../services/assessmentDeliveryService';
import { getJwtSecret } from '../utils/env';
import { secureLogger } from '../utils/secureLogger';

const router = express.Router();
const actorFields = z.object({ role: z.literal('STUDENT'), sessionPurpose: z.literal('STUDENT_PORTAL'),
    studentId: deliveryId, instituteId: deliveryId, exp: z.number().int() });
const writerKey = z.string().uuid();
const sequence = z.number().int().min(0).max(2_000_000_000);
const writeEnvelope = z.object({ operationId: z.string().uuid(), generation: sequence, writerKey });
const writeBody = z.discriminatedUnion('kind', [
    writeEnvelope.extend({ kind: z.literal('answers'), revision: sequence, answers: answerMap }).strict(),
    writeEnvelope.extend({ kind: z.literal('takeover') }).strict(),
    writeEnvelope.extend({ kind: z.literal('submit'), revision: sequence }).strict(),
    writeEnvelope.extend({ kind: z.literal('integrity'), eventType: z.enum([
        'TAB_SWITCH', 'WINDOW_BLUR', 'FULLSCREEN_EXIT', 'RIGHT_CLICK', 'COPY_ATTEMPT', 'CUT_ATTEMPT',
        'PASTE_ATTEMPT', 'PRINT_ATTEMPT', 'SAVE_ATTEMPT', 'SCREENSHOT_KEY', 'DEV_TOOLS_SHORTCUT',
    ]) }).strict(),
    z.object({ kind: z.literal('deadline') }).strict(),
]);

function delivery(req: Request) {
    const pins = req.app.locals.assessmentDeliveryPins as AssessmentDeliveryPins | undefined;
    if (!pins) throw new DeliveryError(503, 'ATTEMPT_RECOVERY_UNAVAILABLE');
    return createAssessmentDelivery(prisma, pins);
}

function learner(req: Request) {
    try {
        const raw = req.get('Authorization')?.match(/^Bearer (\S+)$/)?.[1];
        const token = actorFields.parse(jwt.verify(raw ?? '', getJwtSecret(), { algorithms: ['HS256'] }));
        return { learnerId: token.studentId, instituteId: token.instituteId };
    } catch {
        throw new DeliveryError(401, 'UNAUTHORIZED');
    }
}

router.get('/quizzes/:quizId/attempts/current', quizActivityLimiter, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const actor = learner(req);
        const quizId = deliveryId.parse(req.params.quizId);
        const key = writerKey.optional().parse(req.get('X-Assessment-Writer'));
        res.json(await delivery(req).current(actor, quizId, assessmentDeliveryAdmissionEnabled(), key));
    } catch (error) { report(res, error); }
});

router.post('/quizzes/:quizId/attempts/start', quizActivityLimiter, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const actor = learner(req);
        const quizId = deliveryId.parse(req.params.quizId);
        const body = z.object({ writerKey }).strict().parse(req.body);
        res.json(await delivery(req).start(actor, quizId, body.writerKey, assessmentDeliveryAdmissionEnabled()));
    } catch (error) { report(res, error); }
});

router.get('/quizzes/:quizId/attempts/:attemptId/recover', quizActivityLimiter, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const actor = learner(req);
        const quizId = deliveryId.parse(req.params.quizId);
        const attemptId = deliveryId.parse(req.params.attemptId);
        const key = writerKey.optional().parse(req.get('X-Assessment-Writer'));
        res.json(await delivery(req).recover(actor, quizId, attemptId, key));
    } catch (error) { report(res, error); }
});

router.get('/quizzes/:quizId/attempts/:attemptId/receipt', quizActivityLimiter, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const actor = learner(req);
        const quizId = deliveryId.parse(req.params.quizId);
        const attemptId = deliveryId.parse(req.params.attemptId);
        res.json(await readAssessmentReceipt(prisma, actor, quizId, attemptId));
    } catch (error) { report(res, error); }
});

router.post('/quizzes/:quizId/attempts/:attemptId/operations', quizActivityLimiter, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const actor = learner(req);
        const quizId = deliveryId.parse(req.params.quizId);
        const attemptId = deliveryId.parse(req.params.attemptId);
        const operation = writeBody.parse(req.body);
        res.json(await delivery(req).write(actor, quizId, attemptId, operation));
    } catch (error) { report(res, error); }
});

router.get('/quizzes/:quizId/attempts/:attemptId/questions/:questionId/visuals/:visualId', quizActivityLimiter, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
        const actor = learner(req);
        const quizId = deliveryId.parse(req.params.quizId);
        const attemptId = deliveryId.parse(req.params.attemptId);
        const questionId = deliveryId.parse(req.params.questionId);
        const visualId = deliveryId.parse(req.params.visualId);
        const asset = await delivery(req).visual(actor, quizId, attemptId, questionId, visualId);
        res.set('Content-Security-Policy', "default-src 'none'; script-src 'none'; sandbox");
        res.set('X-Content-Type-Options', 'nosniff');
        res.type(asset.mime).send(asset.data);
    } catch (error) { report(res, error); }
});

function report(res: express.Response, error: unknown) {
    if (error instanceof DeliveryError) return res.status(error.status).json({ code: error.code });
    if (error instanceof z.ZodError) return res.status(400).json({ code: 'INVALID_ATTEMPT_REQUEST' });
    secureLogger.error('Assessment delivery request failed');
    return res.status(503).json({ code: 'ATTEMPT_RECOVERY_UNAVAILABLE' });
}

export default router;
