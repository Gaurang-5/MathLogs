import { z } from 'zod';
import { prisma } from '../../prisma';
import { LibraryError } from '../learning/contract';
import type { Reader, Student, Teacher } from '../learning/access';
import { copilotGate } from '../learning/intelligence/copilot';
import { understandEducationalQuery } from '../learning/intelligence/query';
import catalog from './preview.json';

const cognitive = z.enum(['Remember','Understand','Apply','Analyze','Evaluate','Create']);
const chapter = z.string().refine(value => catalog.chapters.includes(value));
const concept = z.string().refine(value => catalog.concepts.includes(value));
const reviewSchema = z.object({
    revision: z.string().regex(/^[a-f0-9]{64}$/), version: z.number().int().nonnegative(),
    chapter, concepts: z.array(concept).min(1).max(6), cognitive, difficulty: z.number().int().min(1).max(3),
    state: z.enum(['TEACHER_VERIFIED','REJECTED','PENDING_REVIEW']).default('TEACHER_VERIFIED'),
    duplicateDecision: z.enum(['unreviewed','confirmed','dismissed']).default('unreviewed'),
    disposition: z.enum(['restricted','practice','withdrawn']),
}).strict();
const searchSchema = z.object({
    q: z.string().trim().max(180).optional(), chapter: chapter.optional(), concept: concept.optional(),
    difficulty: z.enum(['1','2','3']).optional(), exercise: z.string().max(24).optional(),
    objective: z.string().max(80).optional(),
}).strict();

type Item = typeof catalog.items[number];
type Review = z.infer<typeof reviewSchema> & { reviewer: string; reviewedAt: string };
async function readReviews(actor: Reader) {
    const rows = await prisma.$queryRaw<Array<{question_id:string;revision:string;decision:Review}>>`
        SELECT question_id, revision, decision FROM question_preview.review WHERE scope = ${scope(actor)}`;
    return rows;
}
function scope(actor: Reader) {
    const {institute,owner,batch} = binding(actor);
    return JSON.stringify([institute,owner,batch]);
}
const unavailable = () => new LibraryError(404,'Question preview unavailable.');
function binding(reader: Reader) {
    const { NODE_ENV, QUESTION_PREVIEW_ENABLED, QUESTION_PREVIEW_INSTITUTE: institute,
        QUESTION_PREVIEW_TEACHER: owner, QUESTION_PREVIEW_BATCH: batch } = process.env;
    const db = URL.canParse(process.env.DATABASE_URL ?? '') ? new URL(process.env.DATABASE_URL!) : undefined;
    if (!db || db.hostname !== 'localhost' || db.pathname !== '/phase4c_fixture' ||
        !/^\/(private\/)?tmp\/mathlogs-4c\.[a-zA-Z0-9]+\/socket$/.test(db.searchParams.get('host') ?? '') ||
        db.href !== process.env.QUESTION_PREVIEW_DATABASE_URL) throw unavailable();
    if (!['test','development'].includes(NODE_ENV ?? '') || QUESTION_PREVIEW_ENABLED !== 'true' ||
        !institute || !owner || !batch || reader.instituteId !== institute ||
        (reader.kind === 'teacher' && !reader.admin && reader.id !== owner)) throw unavailable();
    return { owner, batch, institute };
}
function matches(item: Item, metadata: Item['suggested'], filters: z.infer<typeof searchSchema>) {
    const parsed = filters.q && understandEducationalQuery(filters.q);
    if (parsed && (parsed.conflicts.length || Object.keys(parsed.explicit).some(key => key !== 'exercise') ||
        (parsed.explicit.exercise && item.exercise !== parsed.explicit.exercise))) return false;
    const exact = parsed && parsed.explicit.exercise;
    const text = [item.text,item.objective,metadata.chapter,...metadata.concepts].join(' ').toLowerCase();
    const terms = exact && parsed ? parsed.terms : (filters.q ?? '').trim().toLowerCase().split(/\s+/u);
    return terms.every(term => text.includes(term)) && (!filters.exercise || item.exercise===filters.exercise) &&
        (!filters.chapter || metadata.chapter===filters.chapter) && (!filters.concept || metadata.concepts.includes(filters.concept)) &&
        (!filters.difficulty || metadata.difficulty===Number(filters.difficulty)) && (!filters.objective || item.objective===filters.objective);
}
export async function teacherPreview(actor: Teacher, input: unknown) {
    binding(actor);
    const filters = searchSchema.parse(input);
    const stored = await readReviews(actor);
    const history = await prisma.$queryRaw<Array<{question_id:string;revision:string;decision:Review}>>`SELECT question_id, revision, decision FROM question_preview.audit WHERE scope = ${scope(actor)} ORDER BY version DESC`;
    const items = catalog.items.flatMap(item => {
        const review = stored.find(row=>row.question_id===item.id && row.revision===item.revision)?.decision;
        return matches(item,review ?? item.suggested,filters) ? [{...item,review,version:review?.version ?? 0, state:review?.state ?? (stored.some(row=>row.question_id===item.id) ? 'STALE' : 'PENDING_REVIEW'), history:history.filter(row=>row.question_id===item.id)}] : [];
    });
    return {items,chapters:catalog.chapters,concepts:catalog.concepts,levels:cognitive.options};
}
export async function saveReview(actor: Teacher, id: string, body: unknown) {
    binding(actor);
    const change = reviewSchema.parse(body);
    const item = catalog.items.find(item => item.id===id);
    if (!item) throw unavailable();
    if (change.revision!==item.revision) throw new LibraryError(409,'Reload the current question before saving.');
    if (change.disposition==='practice' && (item.scope!=='practice' || change.state!=='TEACHER_VERIFIED')) throw new LibraryError(403,'This source is restricted.');
    const review = {...change,concepts:[...new Set(change.concepts)],version:change.version+1,reviewer:actor.id,reviewedAt:new Date().toISOString()};
    await prisma.$transaction(async tx=>{
        const scopeKey=scope(actor);
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scopeKey+item.id},0))`;
        const rows=await tx.$queryRaw<Array<{version:number}>>`SELECT version FROM question_preview.review WHERE scope=${scopeKey} AND question_id=${item.id} AND revision=${item.revision}`;
        if ((rows[0]?.version ?? 0)!==change.version) throw new LibraryError(409,'Reload the current question before saving.');
        const encoded=JSON.stringify(review), suggestions=JSON.stringify({method:'question-rules-v1',metadata:item.suggested,duplicates:item.duplicates});
        await tx.$executeRaw`INSERT INTO question_preview.review VALUES (${scopeKey},${item.id},${item.revision},${review.version},${encoded}::jsonb,${suggestions}::jsonb)
            ON CONFLICT(scope,question_id,revision) DO UPDATE SET version=EXCLUDED.version,decision=EXCLUDED.decision,suggestions=EXCLUDED.suggestions`;
        await tx.$executeRaw`INSERT INTO question_preview.audit VALUES (${scopeKey},${item.id},${item.revision},${review.version},${encoded}::jsonb,${suggestions}::jsonb)`;
    });
    return {version:review.version};
}
export async function approvedPractice(actor: Student, input: unknown) {
    const {batch} = binding(actor);
    copilotGate(actor);
    const filters = searchSchema.parse(input);
    const stored = await readReviews(actor);
    const current = await prisma.enrollment.findFirst({where:{status:'ACTIVE',instituteId:actor.instituteId,studentId:actor.id,batchId:batch,
        institute:{status:'ACTIVE'},student:{instituteId:actor.instituteId},batch:{instituteId:actor.instituteId}}, select:{id:true}});
    if (!current || binding(actor).batch!==batch) throw unavailable();
    return {items:catalog.items.flatMap(item=>{
        const review = stored.find(row=>row.question_id===item.id && row.revision===item.revision)?.decision;
        if (item.scope!=='practice' || review?.state!=='TEACHER_VERIFIED' || review?.disposition!=='practice' || review.revision!==item.revision ||
            !matches(item,review,filters)) return [];
        return [{id:item.id,revision:item.revision,prompt:item.text,exercise:item.exercise,chapter:review.chapter,
            concepts:review.concepts,difficulty:review.difficulty,objective:item.objective}];
    })};
}
