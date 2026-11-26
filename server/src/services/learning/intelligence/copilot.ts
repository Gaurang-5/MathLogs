import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { z } from 'zod';
import { prisma } from '../../../prisma';
import type { Student } from '../access';
import { LibraryError } from '../contract';
import { visibleContexts } from '../retrieval';
import { authorizedEvidenceStore } from './evidence';
import { understandEducationalQuery } from './query';
import { retrieveEducationalResources } from './service';

import { conversationContext, copilotInput, copilotOutput, planSchema } from './copilotContract';
export { copilotInput } from './copilotContract';

type Context = z.infer<typeof conversationContext>;
type Session = { owner: string; institute: string; expires: number; context: Context; syllabus?: string };
const sessions = new Map<string, Session>();
const evictExpired = () => {
    const now = Date.now();
    for (const [key, session] of sessions) if (session.expires <= now) sessions.delete(key);
};
setInterval(evictExpired, 30_000).unref();
const list = (key: string) => (process.env[key] ?? '').split(',').map(v => v.trim()).filter(Boolean);
export function copilotGate(reader: Student) {
    if (!['test','development','staging'].includes(process.env.NODE_ENV ?? '') || process.env.COPILOT_FIXTURE_ENABLED !== 'true'
        || process.env.LEARNING_RETRIEVAL_ENABLED !== 'true' || !list('COPILOT_FIXTURE_INSTITUTES').includes(reader.instituteId)
        || !list('LEARNING_RETRIEVAL_ALLOWED_INSTITUTES').includes(reader.instituteId)) throw new LibraryError(404, 'Copilot is unavailable.');
}
let planners = 0;
async function route(parsed: ReturnType<typeof understandEducationalQuery>, previous: Context) {
    if (planners >= 4) throw new LibraryError(429, 'Copilot is busy. Try again.');
    planners++;
    try {
        const output = await new Promise<string>((ok, fail) => {
            const child = execFile('python3', ['-I', resolve(__dirname, '../../../../../research/copilot/core.py')], {
                env: { PATH: process.env.PATH }, timeout: 1500, maxBuffer: 32_768,
            }, (error, stdout) => error ? fail(new LibraryError(503, 'Copilot is temporarily unavailable.')) : ok(stdout));
            child.stdin?.on('error', fail);
            child.stdin?.end(JSON.stringify({ parsed, previous }));
        });
        return planSchema.parse(JSON.parse(output));
    } finally { planners--; }
}
export async function studentCopilot(reader: Student, input: z.infer<typeof copilotInput>) {
    copilotGate(reader);
    const previous = input.conversationId ? sessions.get(input.conversationId) : undefined;
    if (input.conversationId && (!previous || previous.owner !== reader.id || previous.institute !== reader.instituteId || previous.expires <= Date.now()))
        throw new LibraryError(404, 'Conversation expired. Start again.');
    const parsed = understandEducationalQuery(input.query);
    const plan = await route(parsed, previous?.context ?? {});
    if (input.location) {
        for (const key of ['chapter','exercise'] as const) {
            if (plan.context[key] && plan.context[key]?.value !== input.location[key]) throw new LibraryError(422, 'Choose a matching location.');
            plan.context[key] = { value: input.location[key], origin: 'student' };
        }
    }
    const previousUsed = Object.values(plan.context).some(field => field.origin === 'previous');
    const changedBook = (['grade','subject','board','textbook','edition'] as const).some(k => parsed.explicit[k] && parsed.explicit[k] !== previous?.context[k]?.value);
    const contextId = input.contextId ?? (previousUsed && !changedBook ? previous?.syllabus : undefined);
    const dimensions = { ...parsed.explicit };
    for (const [key, field] of Object.entries(plan.context)) if (key !== 'concept') Object.assign(dimensions, { [key]: field.value });
    const groups = await prisma.$transaction(async db => {
        await db.$executeRaw`SET LOCAL statement_timeout = '2000ms'`;
        const eligible = await db.enrollment.findFirst({ where: { studentId: reader.id, instituteId: reader.instituteId,
            status: 'ACTIVE', student: { instituteId: reader.instituteId }, institute: { status: 'ACTIVE' }, batch: { instituteId: reader.instituteId } }, select: { id: true } });
        if (!eligible) throw new LibraryError(403, 'An active enrollment is required.');
        const groups = [];
        for (const tool of plan.tools) {
            if (tool === 'resolveCurriculumContext') {
                groups.push({ tool, status: 'AMBIGUOUS' as const, choices: [], items: [] });
                continue;
            }
            const practice = tool === 'findApprovedPracticeQuestions';
            const approved = list('COPILOT_FIXTURE_REVISIONS').filter(id => !practice || list('COPILOT_PRACTICE_REVISIONS').includes(id));
            const type = practice ? 'practice' : tool === 'searchVideos' ? 'video' : tool === 'searchDocuments' ? /\b(pdf|handout)\b|पीडीएफ/u.test(parsed.text) ? 'pdf' : 'notes' : undefined;
            const all = list('COPILOT_FIXTURE_REVISIONS');
            const search = (ids: string[]) => ({
                contexts: () => visibleContexts(reader, db), ...authorizedEvidenceStore(db, ids),
            });
            const request = { query: input.query, contextId, location: input.location, limit: 5 };
            const interpreted = { ...parsed, explicit: dimensions, inferred: { concept: plan.context.concept?.value },
                numbered: !!(dimensions.exercise || dimensions.question), resourceType: type as typeof parsed.resourceType };
            let found;
            if (practice && interpreted.numbered) {
                const anchor = await retrieveEducationalResources(reader, request, search(all), { ...interpreted, resourceType: undefined });
                const topics = new Set(anchor.items.map(item => item.concept.toLowerCase()).filter(Boolean));
                if ((anchor.status === 'FOUND' || anchor.status === 'TIMESTAMP_UNAVAILABLE') && topics.size === 1) {
                    const concept = [...topics][0];
                    const scope = anchor.items[0];
                    found = await retrieveEducationalResources(reader, { ...request, contextId: scope.context.id, location: undefined },
                        search(approved), { ...interpreted, explicit: { chapter: scope.chapter }, numbered: false,
                            inferred: { concept }, terms: concept.split(' '), expansionTerms: [] });
                    found.items = found.items.filter(item => item.concept.toLowerCase() === concept);
                    if (!found.items.length) found.status = 'NO_AUTHORIZED_RESOURCE';
                } else found = { ...anchor, items: [], status: anchor.status === 'AMBIGUOUS' ? 'AMBIGUOUS' as const : 'NO_AUTHORIZED_RESOURCE' as const };
            } else {
                found = await retrieveEducationalResources(reader, request, search(approved), { ...interpreted,
                    expansionTerms: [...parsed.expansionTerms, ...(interpreted.inferred.concept?.split(' ') ?? [])] });
            }
            groups.push({ tool, status: found.status, choices: found.choices, items: found.items.map(({ evidence, ...item }) => ({
                ...item, evidence: { source: evidence.source, page: evidence.page, excerpt: evidence.excerpt },
            })) });
        }
        return groups;
    }, { timeout: 4500, maxWait: 1000 });
    const ids = new Set(groups.flatMap(group => group.items.map(item => item.context.id)));
    const id = input.conversationId ?? randomUUID();
    evictExpired();
    if (!sessions.has(id) && sessions.size >= 1000) sessions.delete(sessions.keys().next().value!);
    sessions.set(id, { owner: reader.id, institute: reader.instituteId, context: plan.context,
        syllabus: ids.size === 1 ? [...ids][0] : contextId, expires: Date.now()+300_000 });
    const hits = groups.filter(group => group.items.length);
    const status = plan.intents.includes('UNSUPPORTED_REQUEST') ? 'UNSUPPORTED' : hits.length ?
        (hits.length < groups.length || hits.some(g => g.status !== 'FOUND') ? 'PARTIAL' : 'FOUND') :
        plan.intents.includes('CLARIFY_CONTEXT') || groups.some(g => g.status === 'AMBIGUOUS') ? 'CLARIFY' : 'NO_MATCH';
    const response = copilotOutput.safeParse({ version: 1, status, conversationId: id, intents: plan.intents, context: plan.context, groups });
    if (!response.success) throw new LibraryError(503, 'The source could not be verified.');
    return response.data;
}
