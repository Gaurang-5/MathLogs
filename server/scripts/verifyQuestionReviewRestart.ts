import {prisma} from '../src/prisma';
import {teacherPreview} from '../src/services/questionIntelligence/service';
async function main(){
 const rows=await prisma.$queryRaw<Array<{scope:string;question_id:string;decision:{version:number}}>>`SELECT scope,question_id,decision FROM question_preview.review ORDER BY scope LIMIT 1`;
 const row=rows[0];if(!row)throw Error('Seed the disposable review tests first');
 const [institute,owner,batch]=JSON.parse(row.scope);
 Object.assign(process.env,{QUESTION_PREVIEW_ENABLED:'true',QUESTION_PREVIEW_INSTITUTE:institute,QUESTION_PREVIEW_TEACHER:owner,QUESTION_PREVIEW_BATCH:batch,QUESTION_PREVIEW_DATABASE_URL:process.env.DATABASE_URL});
 const result=await teacherPreview({kind:'teacher',id:owner,instituteId:institute,admin:false},{});
 const item=result.items.find(i=>i.id===row.question_id);
 if(item?.version!==row.decision.version)throw Error('Persisted review missing');
 console.log(JSON.stringify({version:item.version,auditEntries:item.history.length,persisted:true}));
}
void main().finally(()=>prisma.$disconnect());
