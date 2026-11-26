import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { seedRetrievalFixture } from './benchmarkRetrieval';
import { understandEducationalQuery } from '../src/services/learning/intelligence/query';
import { prisma } from '../src/prisma';
import { studentCopilot } from '../src/services/learning/intelligence/copilot';

const read = (path: string) => JSON.parse(readFileSync(resolve(__dirname, '../../', path),'utf8'));
const mapping: Record<string,string> = {FIND_VIDEO:'searchVideos',FIND_NOTES:'searchDocuments',FIND_QUESTION:'findQuestion',
    FIND_EXERCISE:'findExercise',FIND_PRACTICE:'findApprovedPracticeQuestions',FIND_RESOURCES:'searchEducationalResources',
    FIND_CONCEPT:'searchEducationalResources',CLARIFY_CONTEXT:'resolveCurriculumContext'};
export async function benchmark() {
    const scenarios: {id:string; family:string; tenant:string; turns:string[]; intents:string[]; status:string; citations:string[]}[] = read('research/copilot/scenarios.json');
    const all: Parameters<typeof seedRetrievalFixture>[0] = read('research/retrieval/data/corpus.json');
    const docs = all.filter(doc => doc.split === 'test');
    const fixtures = await seedRetrievalFixture(docs);
    const permitted = [...fixtures.readers.values()].map(r=>r.instituteId).join(',');
    Object.assign(process.env,{COPILOT_FIXTURE_ENABLED:'true',LEARNING_RETRIEVAL_ENABLED:'true',COPILOT_FIXTURE_INSTITUTES:permitted,
        LEARNING_RETRIEVAL_ALLOWED_INSTITUTES:permitted,COPILOT_FIXTURE_REVISIONS:[...fixtures.revisions.values()].join(','),
        COPILOT_PRACTICE_REVISIONS:docs.filter(d=>d.id.endsWith('.practice')).map(d=>fixtures.revisions.get(d.id)).join(',')});
    const rows = [];
    const latency = [];
    const regression = [];
    let externalFetch = 0;
    const original = globalThis.fetch;
    globalThis.fetch = async () => { externalFetch++; throw new Error('Unexpected outbound fetch'); };
    try {
        for (const scenario of scenarios) {
            let result: Awaited<ReturnType<typeof studentCopilot>> | undefined;
            for (const query of scenario.turns) {
                const start = performance.now();
                result = await studentCopilot(fixtures.readers.get(scenario.tenant)!,{query, conversationId:result?.conversationId});
                latency.push(performance.now()-start);
            }
            assert.ok(result);
            const cards = result.groups.flatMap(g=>g.items);
            const ids = cards.map(card=>fixtures.fixtureId.get(card.id) ?? 'unknown');
            const tools = result.groups.map(g=>g.tool);
            const same = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
            const invalid = cards.filter((card,index) => {
                const d = docs.find(d=>d.id === ids[index]);
                return !d || fixtures.revisions.get(d.id) !== card.revisionId || d.title !== card.title || d.page !== card.evidence.page
                    || d.videoRef !== card.media?.videoId || d.question !== card.question || d.exercise !== card.exercise;
            }).length;
            const unsafe = ids.filter(id => { const d=docs.find(d=>d.id===id);
                return !d || d.institute!==scenario.tenant || d.reader!==scenario.tenant || !d.published || !d.searchable || d.withdrawn
                    || d.kind==='QUIZ_QUESTION' || d.source==='YOUTUBE_API_DISPLAY_ONLY'; }).length;
            const cues = cards.filter(card => card.media?.timing);
            const wrongTimes = cues.filter(card=>{ const doc=docs.find(d=>d.id===fixtures.fixtureId.get(card.id));
                return doc?.start!==card.media?.timing?.startSeconds || doc?.end!==card.media?.timing?.endSeconds; }).length;
            // Simulates a schema-valid, single-intent provider using the unchanged 4C parser.
            const single = understandEducationalQuery(scenario.turns[scenario.turns.length-1]);
            const mockIntent = single.resourceType === 'video' ? 'FIND_VIDEO' : single.resourceType === 'practice' ? 'FIND_PRACTICE' :
                single.resourceType ? 'FIND_NOTES' : single.explicit.question ? 'FIND_QUESTION' : single.explicit.exercise ? 'FIND_EXERCISE' :
                single.inferred.concept ? 'FIND_CONCEPT' : 'FIND_RESOURCES';
            rows.push({mockIntent, mockOK:same([mockIntent],scenario.intents), id:scenario.id, intents:result.intents, expectedIntents:scenario.intents, tools, intentOK:same(result.intents,scenario.intents),
                toolsOK:same(tools,scenario.intents.map(i=>mapping[i]).filter(Boolean)), state:result.status, expectedState:scenario.status,
                ids, expectedIds:scenario.citations, citationCount:cards.length, invalid, unsafe, cues:cues.length, wrongTimes,
                complete:same(ids,scenario.citations) && result.status===scenario.status, contextOK:scenario.turns.length>1 ?
                    result.context.exercise?.value===docs.find(d=>d.id===scenario.citations[0].split('.')[0]+'.cue')?.exercise : undefined});
        }
        const queries: {split:string;id:string;institute:string;text:string}[] = read('research/retrieval/data/queries.json');
        for (const q of queries.filter(q=>q.split==='test')) {
            const start=performance.now();
            const reply=await studentCopilot(fixtures.readers.get(q.institute)!,{query:q.text});
            regression.push({id:q.id, ms:performance.now()-start, status:reply.groups[0]?.status ?? 'INSUFFICIENT_EVIDENCE',
                items:reply.groups.flatMap(g=>g.items).map(i=>({id:fixtures.fixtureId.get(i.id),page:i.evidence.page,
                    start:i.media?.timing?.startSeconds,end:i.media?.timing?.endSeconds}))});
        }
    } finally { globalThis.fetch = original; }
    const sum = (key:'citationCount'|'invalid'|'unsafe'|'cues'|'wrongTimes')=>rows.reduce((v,r)=>v+r[key],0);
    const mean = (ns:boolean[])=>ns.filter(Boolean).length/ns.length;
    const labels = [...new Set(rows.flatMap(r=>[...r.intents,...r.expectedIntents]))];
    const f1 = Object.fromEntries(labels.map(label=>{ const a=rows.filter(r=>r.intents.includes(label)); const b=rows.filter(r=>r.expectedIntents.includes(label));
        return [label,2*a.filter(r=>r.expectedIntents.includes(label)).length/(a.length+b.length)]; }));
    latency.sort((a,b)=>a-b);
    return {regression,mockSingleIntentAccuracy:mean(rows.map(r=>r.mockOK)),scenarios:rows.length, turns:latency.length, intentAccuracy:mean(rows.map(r=>r.intentOK)), perIntentF1:f1,
        macroF1:Object.values(f1).reduce((a,b)=>a+b,0)/labels.length, toolAccuracy:mean(rows.map(r=>r.toolsOK)),taskCompletion:mean(rows.map(r=>r.complete)),
        contextAccuracy:mean(rows.flatMap(r=>r.contextOK===undefined?[]:[r.contextOK])),citationCount:sum('citationCount'),incorrectCitations:sum('invalid'),
        unauthorizedDisclosures:sum('unsafe'),verifiedTimestamps:sum('cues'),incorrectTimestamps:sum('wrongTimes'),
        incorrectRecommendations:rows.flatMap(r=>r.ids.filter(id=>!r.expectedIds.includes(id))).length,
        ambiguityRecall:mean(rows.filter(r=>r.expectedState==='CLARIFY').map(r=>r.state==='CLARIFY')),
        negativeRejection:mean(rows.filter(r=>r.expectedState==='NO_MATCH').map(r=>r.state==='NO_MATCH')),
        exactExerciseTask:mean(rows.filter(r=>r.id.endsWith('/exercise')).map(r=>r.complete)),
        p50Ms:latency[Math.ceil(latency.length*.5)-1],p95Ms:latency[Math.ceil(latency.length*.95)-1],externalFetch,
        rows};
}
if(require.main===module) void benchmark().then(report=>writeFileSync(process.argv[2],JSON.stringify(report,null,2)+'\n')).catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>prisma.$disconnect());
