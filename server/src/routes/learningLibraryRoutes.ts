import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { authenticateToken } from '../middleware/auth';
import { learningStudent, learningTeacher, type Reader, type Teacher } from '../services/learning/access';
import { contentHash, contextInput, LibraryError, publishInput, resourceInput, revisionInput, searchInput } from '../services/learning/contract';
import { createContext, createResource, editResource, libraryOptions, publishResource, purgeResourceAsset, withdrawResource } from '../services/learning/library';
import { educationalSearchInput, retrieveEducationalResources } from '../services/learning/intelligence/service';
import { copilotInput, studentCopilot } from '../services/learning/intelligence/copilot';
import { MAX_LIBRARY_UPLOAD } from '../services/learning/processing';
import { createLexicalRetriever, downloadTarget, readResource, visibleContexts } from '../services/learning/retrieval';
import { libraryStorage, type LearningStorage } from '../services/learning/storage';
import { configuredYouTube } from '../services/youtube/fixture';
import { suggestCurriculum } from '../services/youtube/mapping';
import { YouTubeError } from '../services/youtube/provider';
import { disconnectChannel, enqueueChannelSync, listChannelContent, listChannels, registerChannel } from '../services/youtube/sync';
import { approvedPractice, saveReview, teacherPreview } from '../services/questionIntelligence/service';
import { prisma } from '../prisma';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_LIBRARY_UPLOAD, fields: 1, files: 1, fieldSize: 64_000 } }).single('file');
const ingestLimit = rateLimit({ windowMs: 60_000, limit: 12, standardHeaders: true, legacyHeaders: false });
const connectorLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false,
    keyGenerator: req => req.user!.id });
const uuid = z.uuid();
let activeUploads = 0;

export function matchVersion(request: Request) {
    const value = request.get('If-Match');
    if (!value || !/^"[1-9]\d{0,8}"$/.test(value)) throw new LibraryError(428, 'Refresh and send the current resource version.');
    return Number(value.slice(1, -1));
}

function createKey(req: Request) {
    const key = req.get('Idempotency-Key');
    if (!key || !/^[A-Za-z0-9._-]{16,80}$/.test(key)) throw new LibraryError(400, 'Provide a valid request key.');
    return key;
}

function libraryFailure(res: Response, error: unknown) {
    if (error instanceof LibraryError) return res.status(error.status).json({ error: error.message });
    if (error instanceof z.ZodError) return res.status(422).json({ error: error.issues[0]?.message ?? 'Invalid library request.' });
    if (error instanceof YouTubeError) {
        const status = ['DAILY_QUOTA', 'PROVIDER_QUOTA', 'RATE_LIMIT'].includes(error.code) ? 429
            : error.code === 'NOT_FOUND' ? 404 : 503;
        return res.status(status).json({ error: 'The channel request could not be completed.', code: error.code });
    }
    if (error instanceof multer.MulterError) {
        return res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 422).json({ error: 'The upload exceeds the supported limits.' });
    }
    if ((error as { code?: string })?.code === 'P2002') return res.status(409).json({ error: 'A matching source or request already exists.' });
    return res.status(500).json({ error: 'The library request could not be completed.' });
}

function parseUpload(req: Request, res: Response) {
    return new Promise<void>((resolve, reject) => upload(req, res, error => error ? reject(error) : resolve()));
}

function createMetadata(req: Request) {
    if (!req.is('multipart/form-data')) return resourceInput.parse(req.body);
    try { return resourceInput.parse(JSON.parse(req.body.metadata)); }
    catch (error) {
        if (error instanceof z.ZodError) throw error;
        throw new LibraryError(422, 'Upload metadata must be valid JSON.');
    }
}

function readRoutes<T extends Reader>(router: Router, resolve: (req: Request) => Promise<T>, storage: () => LearningStorage) {
    const retrieval = createLexicalRetriever();
    router.get('/search', async (req, res) => {
        try { res.json(await retrieval.search(await resolve(req), searchInput.parse(req.query))); }
        catch (error) { libraryFailure(res, error); }
    });
    router.get('/resources/:id', async (req, res) => {
        try {
            const detail = await readResource(await resolve(req), uuid.parse(req.params.id));
            res.setHeader('ETag', `"${detail.version}"`);
            res.json(detail);
        } catch (error) { libraryFailure(res, error); }
    });
    router.get('/resources/:id/file', async (req, res) => {
        try {
            const reader = await resolve(req);
            const id = uuid.parse(req.params.id);
            const asset = await downloadTarget(reader, id);
            const bytes = await storage().get(asset.objectKey);
            const current = await downloadTarget(reader, id);
            if (!bytes || bytes.length !== asset.bytes || contentHash(bytes) !== asset.sha256 ||
                current.revisionId !== asset.revisionId || current.objectKey !== asset.objectKey) {
                throw new LibraryError(404, 'File not found.');
            }
            const extension = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'text/plain': 'txt' }[asset.mime];
            res.type('application/octet-stream').attachment(`mathlogs-resource.${extension ?? 'bin'}`);
            res.type('application/octet-stream');
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.send(bytes);
        } catch (error) { libraryFailure(res, error); }
    });
}

export function createLearningRoutes(storage = libraryStorage) {
    const teacher = Router();
    const student = Router();
    for (const router of [teacher, student]) {
        router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
    }
    teacher.use(authenticateToken);
    readRoutes(teacher, learningTeacher, storage);
    readRoutes(student, learningStudent, storage);
    student.post('/copilot/query', rateLimit({ windowMs: 60_000, limit: 60 }), async (req, res) => {
        try { res.json(await studentCopilot(await learningStudent(req), copilotInput.parse(req.body))); }
        catch (error) { libraryFailure(res, error); }
    });
    student.post('/educational-search', async (req, res) => {
        try {
            if (process.env.NODE_ENV === 'production' || process.env.LEARNING_RETRIEVAL_ENABLED !== 'true') {
                throw new LibraryError(404, 'Search by question is unavailable.');
            }
            const actor = await learningStudent(req);
            const allowed = (process.env.LEARNING_RETRIEVAL_ALLOWED_INSTITUTES ?? '').split(',').map(id => id.trim());
            if (!allowed.includes(actor.instituteId)) throw new LibraryError(404, 'Search by question is unavailable.');
            res.json(await retrieveEducationalResources(actor, educationalSearchInput.parse(req.body)));
        } catch (error) { libraryFailure(res, error); }
    });
    student.get('/contexts', async (req, res) => {
        try { res.json(await visibleContexts(await learningStudent(req))); }
        catch (error) { libraryFailure(res, error); }
    });
    const manage = (action: (req: Request, res: Response, actor: Teacher) => Promise<unknown>) =>
        async (req: Request, res: Response) => {
            try { await action(req, res, await learningTeacher(req)); }
            catch (error) { libraryFailure(res, error); }
        };

    teacher.get('/question-preview', manage(async (req, res, actor) => { res.json(await teacherPreview(actor, req.query)); }));
    teacher.put('/question-preview/:question', manage(async (req, res, actor) => {
        res.json(await saveReview(actor, String(req.params.question), req.body));
    }));
    student.get('/copilot/approved-questions', async (req, res) => {
        try { res.json(await approvedPractice(await learningStudent(req), req.query)); }
        catch (error) { libraryFailure(res, error); }
    });

    teacher.post('/youtube/curriculum-suggestions', manage(async (req, res) => {
        configuredYouTube();
        const { text } = z.object({ text: z.string().trim().min(1).max(2400) }).strict().parse(req.body);
        res.json(suggestCurriculum(text));
    }));
    teacher.get('/youtube/channels', manage(async (_req, res, actor) =>
        res.json(await listChannels(actor, configuredYouTube().mode))));
    teacher.post('/youtube/channels', connectorLimit, manage(async (req, res, actor) => {
        const input = z.object({ reference: z.string().trim().min(1).max(220), label: z.string().trim().min(1).max(100),
            attestation: z.string().trim().min(3).max(300).optional() }).strict().parse(req.body);
        const result = await registerChannel(actor, input, configuredYouTube());
        res.status(result.replay ? 200 : 201).json(result);
    }));
    teacher.get('/youtube/channels/:id/content', manage(async (req, res, actor) => {
        const filters = z.object({ q: z.string().trim().max(100).default(''), playlist: uuid.optional(),
            offset: z.coerce.number().int().min(0).max(500).default(0) }).strict().parse(req.query);
        res.json(await listChannelContent(actor, uuid.parse(req.params.id), filters, configuredYouTube().mode));
    }));
    teacher.post('/youtube/channels/:id/sync', connectorLimit, manage(async (req, res, actor) => {
        const { ownerId: _ownerId, ...job } = await enqueueChannelSync(actor, uuid.parse(req.params.id), createKey(req), configuredYouTube().mode);
        res.status(202).json(job);
    }));
    teacher.delete('/youtube/channels/:id', manage(async (req, res, actor) => {
        await disconnectChannel(actor, uuid.parse(req.params.id), configuredYouTube().mode);
        res.json({ state: 'DISCONNECTED' });
    }));
    teacher.get('/options', manage(async (_req, res, actor) => res.json(await libraryOptions(actor))));
    teacher.get('/quiz-sources', manage(async (req, res, actor) => {
        const { q = '' } = z.object({ q: z.string().trim().max(100).optional() }).strict().parse(req.query);
        const items = await prisma.onlineQuiz.findMany({
            where: { instituteId: actor.instituteId, ...(!actor.admin ? { teacherId: actor.id } : {}),
                ...(q ? { title: { contains: q, mode: 'insensitive' } } : {}) },
            select: { id: true, title: true, questions: {
                select: { id: true, questionText: true }, orderBy: { orderIndex: 'asc' }, take: 100,
            } },
            orderBy: { createdAt: 'desc' }, take: 20,
        });
        res.json({ items });
    }));
    teacher.post('/contexts', manage(async (req, res, actor) => res.status(201).json(await createContext(actor, contextInput.parse(req.body)))));
    teacher.post('/resources', ingestLimit, manage(async (req, res, actor) => {
        const key = createKey(req);
        const multipart = Boolean(req.is('multipart/form-data'));
        if (multipart && activeUploads >= 2) throw new LibraryError(503, 'Document processing is busy. Try again shortly.');
        if (multipart) activeUploads++;
        try {
            if (multipart) await parseUpload(req, res);
            const input = createMetadata(req);
            const result = await createResource(actor, input, key, req.file, req.file ? storage() : undefined);
            res.status(result.replay ? 200 : 201).json(result);
        } finally { if (multipart) activeUploads--; }
    }));
    teacher.post('/resources/:id/revisions', manage(async (req, res, actor) =>
        res.status(201).json(await editResource(actor, uuid.parse(req.params.id), matchVersion(req), revisionInput.parse(req.body)))));
    teacher.post('/resources/:id/publish', manage(async (req, res, actor) =>
        res.json(await publishResource(actor, uuid.parse(req.params.id), matchVersion(req), publishInput.parse(req.body)))));
    teacher.delete('/resources/:id', manage(async (req, res, actor) => {
        const id = uuid.parse(req.params.id);
        await withdrawResource(actor, id, matchVersion(req));
        // Access is already revoked. The retention sweep retries any pending storage deletion.
        try { await purgeResourceAsset(prisma, storage(), actor.instituteId, id); } catch { /* retry in sweep */ }
        res.status(202).json({ id, state: 'WITHDRAWN' });
    }));
    return { teacher, student };
}

const routers = createLearningRoutes();
export const teacherLearningRoutes = routers.teacher;
export const studentLearningRoutes = routers.student;
