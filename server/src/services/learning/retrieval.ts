import { createHmac } from 'node:crypto';
import { Prisma } from '@prisma/client';
import jwt from 'jsonwebtoken';
import { prisma } from '../../prisma';
import { getJwtSecret } from '../../utils/env';
import { availableManagedVideo, displaySource } from '../youtube/videoPolicy';
import { contextFields } from './library';
import type { Reader } from './access';
import { contentHash, LibraryError, nestedLocation, normalizedKey, type SearchInput } from './contract';

export function audienceScope(reader: Reader) {
    const { id, instituteId } = reader;
    const tenant = Prisma.sql`r."instituteId" = ${instituteId} AND r."withdrawnAt" IS NULL AND r."retentionUntil" > CURRENT_TIMESTAMP
        AND EXISTS (SELECT 1 FROM "Institute" i WHERE i.id = r."instituteId" AND i.status = 'ACTIVE')`;
    if (reader.kind === 'teacher') {
        return Prisma.sql`${tenant}
            AND EXISTS (SELECT 1 FROM "Admin" a WHERE a.id = ${id} AND a."instituteId" = r."instituteId"
                 AND (a.role = 'INSTITUTE_ADMIN' OR (a.role = 'TEACHER' AND r."uploaderId" = a.id)))`;
    }
    return Prisma.sql`${tenant} AND r."publishedRevision" IS NOT NULL AND rev.publishable
        AND rev.processing IN ('READY', 'REVIEW') AND r.kind <> 'QUIZ_QUESTION'
        AND EXISTS (
            SELECT 1 FROM "Student" s
            JOIN "Enrollment" e ON e."studentId" = s.id AND e."instituteId" = s."instituteId" AND e.status = 'ACTIVE'
            JOIN "Batch" b ON b.id = e."batchId" AND b."instituteId" = e."instituteId"
            WHERE s.id = ${id} AND s."instituteId" = r."instituteId"
            AND (r.audience = 'INSTITUTE' OR (r.audience = 'BATCH' AND EXISTS (
                SELECT 1 FROM "LearningResourceGrant" g WHERE g."instituteId" = r."instituteId"
                   AND g."resourceId" = r.id AND g."batchId" = b.id
            )))
        )`;
}

export function visibleJoin(reader: Reader) {
    const version = reader.kind === 'teacher' ? Prisma.sql`r."currentRevision"` : Prisma.sql`r."publishedRevision"`;
    return Prisma.sql`FROM "LearningResource" r
        JOIN "LearningRevision" rev ON rev."instituteId" = r."instituteId" AND rev."resourceId" = r.id AND rev.number = ${version}
        JOIN "SyllabusContext" ctx ON ctx.id = rev."contextId" AND ctx."instituteId" = rev."instituteId"
        LEFT JOIN "LearningVideo" video ON video.id = rev."videoId" AND video."instituteId" = r."instituteId"`;
}

export function sourceScope(reader: Reader) {
    return Prisma.sql`(video.id IS NULL OR (video.source = 'TEACHER_REFERENCE' AND video."disabledAt" IS NULL
            AND (video."expiresAt" IS NULL OR video."expiresAt" > CURRENT_TIMESTAMP))
            OR (${availableManagedVideo()}) ${reader.kind === 'teacher' ? Prisma.sql`OR video.source = ${displaySource}` : Prisma.empty})
        AND (r.kind <> 'QUIZ_QUESTION' OR EXISTS (
            SELECT 1 FROM "QuizQuestion" q JOIN "OnlineQuiz" quiz ON quiz.id = q."quizId"
            WHERE q.id = r."quizQuestionId" AND quiz.id = r."quizId" AND quiz."instituteId" = r."instituteId"
            ${reader.kind === 'teacher' && !reader.admin ? Prisma.sql`AND quiz."teacherId" = ${reader.id}` : Prisma.empty}
        ))`;
}

function columns() { return Prisma.sql`r.id, r.kind::text AS kind, r.audience::text AS audience, r.version,
    r."currentRevision", r."publishedRevision", r."updatedAt", rev.id AS "revisionId", rev.title, rev.description,
    rev.language, rev.chapter, rev.exercise, rev.question, rev.concept, rev.processing::text AS processing,
    rev.warning, rev."contextId", ctx.grade, ctx.board, ctx."academicYear", ctx.subject, ctx.textbook, ctx.edition,
    CASE WHEN video.source = 'TEACHER_REFERENCE' THEN video."platformId" END AS "videoPlatformId",
    coalesce(video.source = ${displaySource}, FALSE) AS "videoManaged",
    CASE WHEN ${availableManagedVideo()} THEN video.label END AS "videoDisplayTitle",
    CASE WHEN ${availableManagedVideo()} THEN video."durationSeconds" END AS "videoDurationSeconds",
    FALSE AS "videoCanEmbed",
    rev."playlistLabel", rev."startSeconds", rev."endSeconds"`; }

export type LearningHit = { id: string; revisionId: string; updatedAt: Date; rank: number; title: string; version: number };

type SearchCursor = { id: string; at: string; rank: number; scope: string };
function cursorKey() { return createHmac('sha256', getJwtSecret()).update('learning-library-cursor-v1').digest(); }
function readCursor(input: string | undefined, scope: string): SearchCursor | undefined {
    if (!input) return;
    try {
        const cursor = jwt.verify(input, cursorKey(), { algorithms: ['HS256'], audience: 'learning-search' }) as SearchCursor;
        if (cursor.scope !== scope || typeof cursor.id !== 'string' || !Number.isFinite(cursor.rank) || !Number.isFinite(Date.parse(cursor.at))) {
            throw new Error('Invalid cursor');
        }
        return cursor;
    } catch { throw new LibraryError(400, 'The search cursor is invalid. Start a new search.'); }
}

export interface LearningRetriever {
    search(reader: Reader, input: SearchInput): Promise<{ items: LearningHit[]; nextCursor: string | null }>;
}

export function createLexicalRetriever(db = prisma): LearningRetriever {
    return { async search(reader, input) {
        const { cursor, limit, q, contextId, grade, subject, chapter, exercise, question, concept, playlist, language, kind } = input;
        const audienceKey = contentHash(JSON.stringify([reader, { q, contextId, grade, subject, chapter, exercise, question, concept, playlist, language, kind, limit }]));
        const after = readCursor(cursor, audienceKey);
        const conditions = [audienceScope(reader), sourceScope(reader)];
        if (contextId) conditions.push(Prisma.sql`rev."contextId" = ${contextId}`);
        if (grade) conditions.push(Prisma.sql`lower(ctx.grade) = ${grade.toLowerCase()}`);
        if (subject) conditions.push(Prisma.sql`lower(ctx.subject) = ${subject.toLowerCase()}`);
        if (concept) conditions.push(Prisma.sql`lower(rev.concept) = ${concept.toLowerCase()}`);
        if (playlist) conditions.push(Prisma.sql`lower(rev."playlistLabel") = ${playlist.toLowerCase()}`);
        if (language) conditions.push(Prisma.sql`lower(rev.language) = ${language.toLowerCase()}`);
        if (kind) conditions.push(Prisma.sql`r.kind = ${kind}::"LearningResourceKind"`);
        if (question) conditions.push(Prisma.sql`rev."locationKey" = ${JSON.stringify(nestedLocation(input))}`);
        else if (exercise || chapter) {
            const location = JSON.stringify(nestedLocation(input).slice(0, exercise ? 2 : 1)).slice(0, -1) + ',';
            conditions.push(Prisma.sql`starts_with(rev."locationKey", ${location})`);
        }
        const playlistVector = Prisma.sql`to_tsvector('simple', rev."playlistLabel")`;
        if (q) conditions.push(Prisma.sql`rev.searchable AND (rev."searchVector" @@ query.terms OR ${playlistVector} @@ query.terms OR matched.rank IS NOT NULL)`);
        const lexical = q ? Prisma.sql`
            CROSS JOIN (SELECT websearch_to_tsquery('simple', ${q}) AS terms) query
            LEFT JOIN LATERAL (
                SELECT ts_rank(seg."searchVector", query.terms) AS rank, seg.page
                FROM "LearningSegment" seg
                WHERE seg."instituteId" = rev."instituteId" AND seg."revisionId" = rev.id AND seg."searchVector" @@ query.terms
                ORDER BY rank DESC, seg.ordinal ASC LIMIT 1
            ) matched ON rev.searchable` : Prisma.empty;
        const rank = q ? Prisma.sql`(ts_rank(rev."searchVector", query.terms) + ts_rank(${playlistVector}, query.terms) * 0.5 + coalesce(matched.rank, 0) * 0.25)::double precision`
            : Prisma.sql`0::double precision`;
        const seek = after ? Prisma.sql`WHERE (rank, "updatedAt", id) < (${after.rank}, ${new Date(after.at)}, ${after.id})` : Prisma.empty;
        const items = await db.$queryRaw<LearningHit[]>`
            WITH visible AS (
              SELECT ${columns()}, ${rank} AS rank, ${q ? Prisma.sql`matched.page` : Prisma.sql`NULL::int`} AS "matchPage"
              ${visibleJoin(reader)} ${lexical}
              WHERE ${Prisma.join(conditions, ' AND ')}
            )
            SELECT * FROM visible ${seek}
            ORDER BY rank DESC, "updatedAt" DESC, id DESC LIMIT ${limit + 1}
        `;
        const page = items.slice(0, limit);
        const last = page[page.length - 1];
        const nextCursor = items.length > limit && last
            ? jwt.sign({ id: last.id, at: last.updatedAt.toISOString(), rank: last.rank, scope: audienceKey }, cursorKey(),
                { algorithm: 'HS256', audience: 'learning-search', expiresIn: '15m' }) : null;
        return { items: page, nextCursor };
    } };
}

type VisibleContext = { [Key in keyof typeof contextFields]: string };
export async function visibleContexts(reader: Reader, db: Pick<typeof prisma, '$queryRaw'> = prisma) {
    return db.$queryRaw<VisibleContext[]>`
        SELECT DISTINCT ctx.id, ctx.board, ctx.grade, ctx."academicYear", ctx.subject, ctx.textbook, ctx.edition
        ${visibleJoin(reader)}
        WHERE ${audienceScope(reader)} AND ${sourceScope(reader)}
        ORDER BY ctx.grade, ctx.subject, ctx.textbook, ctx.edition, ctx.id LIMIT 500
    `;
}

type Detail = LearningHit & { inlineText: string | null; kind: string; searchable: boolean; publishable: boolean; body?: string };
export async function readResource(reader: Reader, id: string, db = prisma) {
    const privateFields = reader.kind === 'teacher' ? Prisma.sql`, rev.source, rev."permissionRef", rev.searchable,
        rev.publishable, rev.metadata, r."quizId", r."quizQuestionId",
        CASE WHEN video.source = ${displaySource} THEN video.id END AS "managedVideoId",
        ARRAY(SELECT g."batchId" FROM "LearningResourceGrant" g WHERE g."resourceId" = r.id AND g."instituteId" = r."instituteId") AS "batchIds"`
        : Prisma.empty;
    const [detail] = await db.$queryRaw<Detail[]>`
        SELECT ${columns()}, rev."inlineText",
            EXISTS(SELECT 1 FROM "LearningAsset" a WHERE a."instituteId" = r."instituteId" AND a."resourceId" = r.id AND a.state = 'STORED') AS "hasFile"
            ${privateFields}
        ${visibleJoin(reader)} WHERE r.id = ${id} AND ${audienceScope(reader)} AND ${sourceScope(reader)}
    `;
    if (!detail) throw new LibraryError(404, 'Resource not found.');
    const segments = await db.learningSegment.findMany({
        where: { instituteId: reader.instituteId, revisionId: detail.revisionId },
        select: { page: true, needsReview: true, ...(reader.kind === 'teacher' ? { text: true } : {}) },
        orderBy: { ordinal: 'asc' }, take: reader.kind === 'teacher' ? 80 : 100,
    });
    let quizQuestion;
    if (reader.kind === 'teacher' && detail.kind === 'QUIZ_QUESTION') {
        const source = detail as Detail & { quizId?: string; quizQuestionId?: string };
        quizQuestion = await db.quizQuestion.findFirst({
            where: { id: source.quizQuestionId, quizId: source.quizId,
                quiz: { instituteId: reader.instituteId, ...(!reader.admin ? { teacherId: reader.id } : {}) } },
            select: { questionText: true },
        });
    }
    return { ...detail, segments, quizQuestion };
}

export async function downloadTarget(reader: Reader, id: string, db = prisma) {
    const [asset] = await db.$queryRaw<{ objectKey: string; mime: string; revisionId: string; bytes: number; sha256: string }[]>`
        SELECT a."objectKey", a.mime, a.bytes, a.sha256, rev.id AS "revisionId" ${visibleJoin(reader)}
        JOIN "LearningAsset" a ON a."instituteId" = r."instituteId" AND a."resourceId" = r.id AND a.state = 'STORED'
        WHERE r.id = ${id} AND ${audienceScope(reader)} AND ${sourceScope(reader)}
          AND rev.processing IN ('READY', 'REVIEW')
    `;
    if (!asset) throw new LibraryError(404, 'File not found.');
    return asset;
}
