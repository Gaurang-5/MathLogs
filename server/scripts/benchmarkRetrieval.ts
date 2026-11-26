import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { prisma } from '../src/prisma';
import { nestedLocation, searchInput, normalizedKey } from '../src/services/learning/contract';
import { createLexicalRetriever, type LearningHit } from '../src/services/learning/retrieval';
import { educationalSearchInput, retrieveEducationalResources } from '../src/services/learning/intelligence/service';
import type { Student } from '../src/services/learning/access';
import type { LearningResourceKind } from '@prisma/client';

type Document = {
    id: string; institute: string; reader: string; context: string; split: string; kind: LearningResourceKind; title: string; text: string;
    board: string; grade: string; subject: string; textbook: string; edition: string; chapter: string; exercise: string;
    question: string; concept: string; searchable: boolean; published: boolean; source: string; page?: number;
    videoRef?: string; start?: number; end?: number; withdrawn?: boolean;
};
type Query = { id: string; split: string; institute: string; text: string; entities: Record<string, string>; context?: string; choices?: string[]; case: string };

function fixtureUrl() {
    const raw = process.env.DATABASE_URL;
    assert.ok(raw && raw === process.env.RETRIEVAL_TEST_DATABASE_URL, 'Explicitly select the disposable database.');
    const url = new URL(raw);
    assert.equal(url.hostname, 'localhost');
    assert.equal(url.pathname, '/phase4c_fixture');
    assert.match(url.searchParams.get('host') ?? '', /^\/(private\/)?tmp\/mathlogs-4c\.[A-Za-z0-9]+\/socket$/);
}

export async function seedRetrievalFixture(documents: Document[]) {
    fixtureUrl();
    const institutes = new Map<string, string>();
    const readers = new Map<string, Student>();
    const staff = new Map<string, string>();
    for (const tenant of ['north', 'south']) {
        const institute = await prisma.institute.create({ data: { name: `Phase 4C fictional ${tenant}` } });
        const teacher = await prisma.admin.create({ data: { username: randomUUID(), password: 'fixture-only', instituteId: institute.id } });
        const batch = await prisma.batch.create({ data: { instituteId: institute.id, teacherId: teacher.id, name: 'Fictional batch' } });
        const student = await prisma.student.create({ data: { instituteId: institute.id, name: 'Fictional student', parentName: 'Fictional', parentWhatsapp: '0000000000' } });
        await prisma.enrollment.create({ data: { instituteId: institute.id, studentId: student.id, batchId: batch.id, startedAt: new Date() } });
        institutes.set(tenant, institute.id);
        staff.set(tenant, teacher.id);
        readers.set(tenant, { kind: 'student', id: student.id, instituteId: institute.id });
    }
    const bookKeys = new Map(documents.map(doc => [doc.context, doc]));
    const contexts = new Map([...bookKeys].map(([key]) => [key, randomUUID()]));
    await prisma.syllabusContext.createMany({ data: [...bookKeys].map(([key, doc]) => ({
        id: contexts.get(key)!, instituteId: institutes.get(doc.institute)!, identity: normalizedKey(key),
        subject: doc.subject, board: doc.board, grade: doc.grade, textbook: doc.textbook, edition: doc.edition, academicYear: '2026',
    })) });
    // SQL breaks equal ranks by resource ID. Preserve fixture order across isolated seeds.
    const fixturePrefix = randomUUID().slice(0, 24);
    const ordered = [...documents].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const objectId = new Map(ordered.map((doc, index) => [doc.id, fixturePrefix + index.toString(16).padStart(12, '0')]));
    const fixtureId = new Map([...objectId].map(([key, value]) => [value, key]));
    const videoKeys = new Map(documents.filter(doc => doc.videoRef).map(doc => [doc.videoRef!, { id: randomUUID(), doc }]));
    await prisma.learningVideo.createMany({ data: [...videoKeys].map(([platformId, { id, doc }]) => ({
        id, instituteId: institutes.get(doc.institute)!, platformId, label: 'Fictional manual reference',
    })) });
    const revisions = new Map(documents.map(doc => [doc.id, randomUUID()]));
    await prisma.learningResource.createMany({ data: documents.map((doc, index) => ({
        id: objectId.get(doc.id)!, instituteId: institutes.get(doc.institute)!, kind: doc.kind, uploaderId: staff.get(doc.institute)!,
        publishedRevision: doc.published ? 1 : null, audience: !doc.published ? 'STAFF' : doc.institute === doc.reader ? 'INSTITUTE' : 'BATCH',
        withdrawnAt: doc.withdrawn ? new Date() : null, retentionUntil: new Date(Date.now() + 86_400_000),
        updatedAt: new Date(1_761_000_000_000 + index * 1000),
    })) });
    await prisma.learningRevision.createMany({ data: documents.map(doc => ({
        id: revisions.get(doc.id)!, resourceId: objectId.get(doc.id)!, instituteId: institutes.get(doc.institute)!,
        authorId: staff.get(doc.institute)!, contextId: contexts.get(doc.context)!, title: doc.title,
        description: doc.kind === 'PDF' ? '' : doc.text.slice(0, 240), number: 1,
        language: 'en', chapter: doc.chapter, exercise: doc.exercise, question: doc.question, concept: doc.concept,
        inlineText: doc.kind === 'PDF' ? null : doc.text, locationKey: JSON.stringify(nestedLocation(doc)), source: doc.source,
        permissionRef: 'Phase 4C fictional source', searchable: doc.searchable && doc.source !== 'YOUTUBE_API_DISPLAY_ONLY', publishable: doc.published,
        processing: 'READY', videoId: doc.videoRef ? videoKeys.get(doc.videoRef)?.id : null, startSeconds: doc.start, endSeconds: doc.end,
    })) });
    await prisma.learningSegment.createMany({ data: documents.filter(doc => doc.searchable && doc.source !== 'YOUTUBE_API_DISPLAY_ONLY').map(doc => ({
        instituteId: institutes.get(doc.institute)!, revisionId: revisions.get(doc.id)!, ordinal: 0, page: doc.page, text: doc.text,
    })) });
    return { readers, objectId, fixtureId, contexts, revisions };
}

async function main() {
    fixtureUrl();
    const [destination, datasetFolder] = process.argv.slice(2);
    assert.ok(destination && datasetFolder, 'Usage: benchmarkRetrieval.ts /tmp/baseline.json /path/to/research/retrieval/data');
    const load = <T>(name: string) => JSON.parse(readFileSync(resolve(datasetFolder, name), 'utf8')) as T;
    const documents = load<Document[]>('corpus.json');
    const queries = load<Query[]>('queries.json');
    const search = createLexicalRetriever();
    const legacyProbes: Array<{ kind: string; matched: boolean; ms: number }> = [];
    const variants: Record<string, unknown[]> = { 'phase4b-natural': [], 'phase4b-structured': [], 'phase4c-local': [] };
    for (const split of ['train', 'validation', 'test']) {
        const corpus = documents.filter(doc => doc.split === split);
        const { readers, fixtureId, contexts } = await seedRetrievalFixture(corpus);
        for (const doc of corpus.filter(doc => doc.id.endsWith('.main'))) {
            for (const [kind, filter] of [
                ['english-keyword', { q: doc.concept }],
                ['hindi-keyword', { q: doc.title.split(' / ')[1] }],
                ['concept-filter', { concept: doc.concept }],
            ] as const) {
                const start = performance.now();
                const result = await search.search(readers.get(doc.institute)!, searchInput.parse({ ...filter, contextId: contexts.get(doc.context)!, limit: 8 }));
                legacyProbes.push({ kind, matched: result.items.some(item => fixtureId.get(item.id) === doc.id), ms: performance.now() - start });
            }
        }
        for (const row of queries.filter(q => q.split === split)) {
            const reader = readers.get(row.institute)!;
            const { chapter, exercise, question } = row.entities;
            const contextId = row.context ? contexts.get(row.context) : undefined;
            for (const [name, filter] of [
                ['phase4b-natural', { q: row.text }],
                ['phase4b-structured', exercise && chapter && contextId ? { contextId, chapter, exercise, question } : { q: row.text }],
            ] as const) {
                const start = performance.now();
                const result = await search.search(reader, searchInput.parse({ ...filter, limit: 8 }));
                variants[name].push({ id: row.id, ms: performance.now() - start, status: result.items.length ? 'FOUND' : 'NO_AUTHORIZED_RESOURCE',
                    items: result.items.map((item: LearningHit & { matchPage?: number; startSeconds?: number; endSeconds?: number }) => ({
                        id: fixtureId.get(item.id), score: item.rank, page: item.matchPage, start: item.startSeconds, end: item.endSeconds,
                    })) });
            }
            const start = performance.now();
            const found = await retrieveEducationalResources(reader, educationalSearchInput.parse({ query: row.text, limit: 8 }));
            variants['phase4c-local'].push({ id: row.id, ms: performance.now() - start, status: found.status, query: found.query,
                items: found.items.map(item => ({ id: fixtureId.get(item.id), page: item.evidence.page,
                    start: item.media?.timing?.startSeconds, end: item.media?.timing?.endSeconds })) });
        }
    }
    const extensions = await prisma.$queryRaw<{ name: string; default_version: string }[]>`
        SELECT name, default_version FROM pg_available_extensions WHERE name IN ('vector', 'pg_trgm') ORDER BY name
    `;
    writeFileSync(destination, JSON.stringify({ variants, extensions, legacyProbes }, null, 2) + '\n');
}

if (require.main === module) void main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
