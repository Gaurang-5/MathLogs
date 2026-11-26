import { z } from 'zod';
import { educationalSearchInput } from './service';

export const copilotInput = z.object({
    query: educationalSearchInput.shape.query,
    contextId: z.uuid().optional(),
    location: educationalSearchInput.shape.location,
    conversationId: z.uuid().optional(),
}).strict().refine(input => !input.location || !!input.contextId, 'Select a syllabus.');

const fields = z.enum(['grade','subject','board','textbook','edition','chapter','exercise','question','concept']);
export const conversationContext = z.partialRecord(fields, z.object({
    value: z.string().min(1).max(100), origin: z.enum(['student','previous','interpreted']),
}).strict());
const tools = z.enum(['searchVideos','searchDocuments','searchEducationalResources','findExercise','findQuestion','findApprovedPracticeQuestions','resolveCurriculumContext']);
const intents = z.enum(['FIND_VIDEO','FIND_NOTES','FIND_EXERCISE','FIND_QUESTION','FIND_CONCEPT','FIND_PRACTICE','FIND_RESOURCES','CLARIFY_CONTEXT','UNSUPPORTED_REQUEST']);
export const planSchema = z.object({
    intents: z.array(intents).min(1).max(2), tools: z.array(tools).max(2), context: conversationContext,
}).strict();
const syllabus = z.object({ id: z.uuid(), board: z.string(), grade: z.string(), subject: z.string(),
    academicYear: z.string(), textbook: z.string(), edition: z.string() }).strict();
const choice = z.object({ context: syllabus, chapter: z.string(), exercise: z.string() }).strict();
const card = choice.extend({ id: z.uuid(), revisionId: z.uuid(), title: z.string(),
    kind: z.enum(['PDF','NOTE','TEXT','IMAGE','VIDEO','TRANSCRIPT','ANNOTATION']), question: z.string(), concept: z.string(),
    evidence: z.object({ source: z.enum(['TEACHER_REFERENCE','LICENSED','INSTITUTE_CREATED']), page: z.number().int().positive().optional(),
        excerpt: z.string().max(380).optional() }).strict(),
    media: z.object({ videoId: z.string().regex(/^[A-Za-z0-9_-]{11}$/).optional(),
        timing: z.object({ startSeconds: z.number().int().nonnegative(), endSeconds: z.number().int().positive().max(172800),
            basis: z.literal('TEACHER_CONFIRMED_CUE') }).strict().optional() }).strict().optional(),
}).strict();
export const toolOutput = z.object({ tool: tools, status: z.enum(['FOUND','AMBIGUOUS','RELATED_ONLY','NO_AUTHORIZED_RESOURCE','TIMESTAMP_UNAVAILABLE','INSUFFICIENT_EVIDENCE']),
    items: z.array(card).max(5), choices: z.array(choice).max(12) }).strict();
export const copilotOutput = z.object({ version: z.literal(1), status: z.enum(['FOUND','PARTIAL','CLARIFY','NO_MATCH','UNSUPPORTED']),
    conversationId: z.uuid(), intents: z.array(intents).min(1).max(2), context: conversationContext, groups: z.array(toolOutput).max(2) }).strict();
