import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import catalog from '../src/services/questionIntelligence/preview.json';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import express from 'express';
import supertest from 'supertest';
import { prisma } from '../src/prisma';
import { createLearningRoutes } from '../src/routes/learningLibraryRoutes';
import { getJwtSecret } from '../src/utils/env';
import { seedRetrievalFixture } from '../scripts/benchmarkRetrieval';

test('question review and approved practice over the real fixture HTTP boundary', {skip:!process.env.RETRIEVAL_TEST_DATABASE_URL},async t=>{
    const f=await seedRetrievalFixture([]);
    t.after(()=>prisma.$disconnect());
    for (const statement of readFileSync(resolve(__dirname,'fixtures/question-review/schema.sql'),'utf8').split(';').filter(s=>s.trim())) await prisma.$executeRawUnsafe(statement);
    const reader=f.readers.get('north')!, other=f.readers.get('south')!;
    const batch=await prisma.batch.findFirstOrThrow({where:{instituteId:reader.instituteId}});
    const teacher=await prisma.admin.update({where:{id:batch.teacherId!},data:{role:'TEACHER'}});
    const add=async(role:'TEACHER'|'INSTITUTE_ADMIN')=>prisma.admin.create({data:{instituteId:reader.instituteId,role,password:'fictional',username:randomUUID()}});
    const colleague=await add('TEACHER'), admin=await add('INSTITUTE_ADMIN');
    const allowed=[reader.instituteId,other.instituteId].join(',');
    Object.assign(process.env,{QUESTION_PREVIEW_DATABASE_URL:process.env.DATABASE_URL,QUESTION_PREVIEW_ENABLED:'true',
        QUESTION_PREVIEW_INSTITUTE:reader.instituteId,QUESTION_PREVIEW_TEACHER:teacher.id,QUESTION_PREVIEW_BATCH:batch.id,
        LEARNING_LIBRARY_ENABLED:'true',LEARNING_LIBRARY_ALLOWED_INSTITUTES:allowed,LEARNING_RETRIEVAL_ENABLED:'true',
        LEARNING_RETRIEVAL_ALLOWED_INSTITUTES:allowed,COPILOT_FIXTURE_ENABLED:'true',COPILOT_FIXTURE_INSTITUTES:allowed});
    const routes=createLearningRoutes();
    const http=supertest(express().use(express.json()).use('/staff',routes.teacher).use('/student',routes.student));
    const auth=(claims:object)=>'Bearer '+jwt.sign(claims,getJwtSecret(),{algorithm:'HS256',expiresIn:'5m'});
    const ta=auth({id:teacher.id});
    const token=(s=reader,purpose='STUDENT_PORTAL')=>auth({role:'STUDENT',studentId:s.id,instituteId:s.instituteId,sessionPurpose:purpose});
    const list=(who=ta)=>http.get('/staff/question-preview').set('Authorization',who);
    const practice=(query={},who=token())=>http.get('/student/copilot/approved-questions').query(query).set('Authorization',who);
    const save=(id:string,body:object,who=ta)=>http.put('/staff/question-preview/'+id).set('Authorization',who).send(body);
    const network=t.mock.method(globalThis,'fetch',async()=>{throw Error('Unexpected external request');});
    const rows=(await list().expect(200)).body.items;
    const tile=rows.find((i:{id:string})=>i.id==='tiles');
    const review={...tile.suggested,version:0,revision:tile.revision,disposition:'practice'};
    await t.test('staff ownership, administration and cross-institute boundaries',async()=>{
        await list(auth({id:colleague.id})).expect(404);await list(auth({id:admin.id})).expect(200);
        await list(token()).expect(res=>assert.ok([401,403,404].includes(res.status)));
        await practice({},token(other)).expect(404);await practice({},token(reader,'PUBLIC_QUIZ')).expect(401);
        await save('tiles',review,auth({id:colleague.id})).expect(404);
    });
    await t.test('unreviewed, embargoed and classify-only content stays private',async()=>{
        assert.deepEqual((await practice().expect(200)).body.items,[]);
        for(const id of ['exam','archive']){
            const row=rows.find((r:{id:string})=>r.id===id);
            await save(id,{...review,revision:row.revision}).expect(403);
        }
        await save('tiles',{...review,correctOption:'secret'}).expect(422);
        await save('tiles',{...review,concepts:['disclose the answer key']}).expect(422);
        await practice({provider:'remote'}).expect(422);
    });
    await t.test('review is revision bound, optimistic, immediately visible and answer-free',async()=>{
        await save('tiles',{...review,revision:'f'.repeat(64)}).expect(409);
        await save('tiles',review).expect(200);
        await save('tiles',review).expect(409);
        const r=await practice({concept:'area',chapter:'Geometry',q:'Ex 2.1',difficulty:'1',objective:'measure surfaces'}).expect(200);
        assert.equal(r.body.items.length,1);
        assert.deepEqual(Object.keys(r.body.items[0]).sort(),['chapter','concepts','difficulty','exercise','id','objective','prompt','revision']);
        assert.deepEqual((await practice({q:'Ex 2.2'})).body.items,[]);
        assert.deepEqual((await practice({difficulty:'3'})).body.items,[]);
        await save('removed-source',review).expect(404);
    });
    await t.test('concurrent writes preserve audit and rejected suggestions cannot publish',async()=>{
        const changes=await Promise.all([save('tiles',{...review,version:1,disposition:'restricted'}),save('tiles',{...review,version:1,disposition:'restricted'})]);
        assert.deepEqual(changes.map(r=>r.status).sort(),[200,409]);
        const row=(await list().expect(200)).body.items.find((r:{id:string})=>r.id==='tiles');
        assert.equal(row.history.length,2);
        await save('tiles',{...review,version:2,state:'REJECTED'}).expect(403);
        await save('tiles',{...review,version:2,state:'REJECTED',disposition:'restricted'}).expect(200);
        assert.deepEqual((await practice().expect(200)).body.items,[]);
    });
    await t.test('new source revisions invalidate prior approvals and audit failure rolls back',async()=>{
        const item=catalog.items.find(i=>i.id==='tiles')!;
        const old=item.revision;item.revision='a'.repeat(64);
        try{const changed=(await list().expect(200)).body.items.find((r:{id:string})=>r.id==='tiles');assert.equal(changed.state,'STALE');assert.equal(changed.version,0);assert.deepEqual((await practice().expect(200)).body.items,[]);}finally{item.revision=old;}
        await prisma.$executeRawUnsafe('ALTER TABLE question_preview.audit RENAME TO audit_unavailable');
        try{await save('tiles',{...review,version:3,disposition:'restricted'}).expect(500);}finally{await prisma.$executeRawUnsafe('ALTER TABLE question_preview.audit_unavailable RENAME TO audit');}
        const unchanged=(await list().expect(200)).body.items.find((r:{id:string})=>r.id==='tiles');assert.equal(unchanged.version,3);
    });
    await t.test('enrollment and batch revocation apply on the next read',async()=>{
        await prisma.enrollment.updateMany({where:{studentId:reader.id},data:{status:'ENDED'}});
        await practice().expect(404);
        const second=await prisma.batch.create({data:{name:'Alternate fixture',instituteId:reader.instituteId,teacherId:teacher.id}});
        await prisma.enrollment.updateMany({where:{studentId:reader.id},data:{status:'ACTIVE',batchId:second.id}});
        await practice().expect(404);
        await prisma.enrollment.updateMany({where:{studentId:reader.id},data:{batchId:batch.id}});
        await save('tiles',{...review,version:3,disposition:'withdrawn'}).expect(200);
        assert.deepEqual((await practice().expect(200)).body.items,[]);
    });
    await t.test('server and database gates cannot be enabled by a client',async()=>{
        for(const [key,value] of Object.entries({NODE_ENV:'production',QUESTION_PREVIEW_ENABLED:'false',QUESTION_PREVIEW_DATABASE_URL:'',COPILOT_FIXTURE_ENABLED:'false'})){
            const prior=process.env[key];process.env[key]=value;
            try{await practice().expect(404);}finally{process.env[key]=prior;}
        }
        assert.equal(network.mock.callCount(),0);
    });
});
