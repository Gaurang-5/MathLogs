import { useEffect, useState } from 'react';
import { api } from '../../utils/api';
import { teacherLibrary } from '../learning-library/api';

type Metadata = {chapter:string;concepts:string[];difficulty:number;cognitive:string};
type Item = {id:string;revision:string;text:string;exercise:string;objective:string;scope:string;duplicates:string[];version:number;
    suggested:Metadata;state?:string;history?:{revision:string;decision:{version:number;reviewedAt:string;state:string}}[];review?:Metadata & {disposition:string;state?:string;duplicateDecision?:string}};
type Catalog = {items:Item[];chapters:string[];concepts:string[];levels:string[]};
const path = teacherLibrary+'/question-preview';
const control = 'min-h-11 max-w-full rounded-lg border border-neutral-300 bg-white px-2';
function ReviewItem({item,data,onSave}:{item:Item;data:Catalog;onSave:()=>Promise<void>}) {
    const [draft,setDraft]=useState<Metadata>(item.review ?? item.suggested);
    const [disposition,setDisposition]=useState(item.review?.disposition ?? 'restricted');
    const [state,setState]=useState(item.review?.state ?? 'TEACHER_VERIFIED');
    const [duplicateDecision,setDuplicateDecision]=useState(item.review?.duplicateDecision ?? 'unreviewed');
    const [error,setError]=useState('');
    const [busy,setBusy]=useState(false);
    async function save() {
        setBusy(true);setError('');
        try {
            await api.put(path+'/'+item.id,{chapter:draft.chapter,concepts:draft.concepts,difficulty:draft.difficulty,
                cognitive:draft.cognitive,state,duplicateDecision,disposition,version:item.version,revision:item.revision});
            await onSave();
        } catch (e) {setError(e instanceof Error?e.message:'Unable to save review.');}
        finally {setBusy(false);}
    }
    return <details className="rounded-lg border border-neutral-200 p-3">
        <summary className="min-h-11 cursor-pointer">{item.text}</summary>
        <p>Exercise {item.exercise} · {item.objective} · {item.scope}</p>
        <p>Rule suggestion · {[item.suggested.chapter,...item.suggested.concepts,item.suggested.cognitive].join(' · ')} · difficulty {item.suggested.difficulty}/3</p>
        <p>{item.state ?? 'PENDING_REVIEW'}</p>
        <p>Classification provenance · question-rules-v1 · uncalibrated suggestion</p>
        <label>Review decision <select className={control} value={state} onChange={e=>{setState(e.target.value);setDisposition('restricted');}}><option>TEACHER_VERIFIED</option><option>PENDING_REVIEW</option><option>REJECTED</option></select></label>
        <label>Duplicate review <select className={control} value={duplicateDecision} onChange={e=>setDuplicateDecision(e.target.value)}><option value='unreviewed'>Unreviewed</option><option value='confirmed'>Confirmed candidate</option><option value='dismissed'>Dismissed candidate</option></select></label>
        <details><summary>Review history</summary>{item.history?.map(h=><p key={h.revision+h.decision.version}>{h.decision.state} · Version {h.decision.version} · {h.decision.reviewedAt}</p>)}</details>
        {item.duplicates.length>0 && <p>Possible duplicate · {item.duplicates.map(id=>data.items.find(other=>other.id===id)?.text ?? id).join(' / ')}</p>}
        <div className="grid gap-2 sm:grid-cols-2">
            <label>Chapter <select className={control} value={draft.chapter} onChange={e=>setDraft({...draft,chapter:e.target.value})}>
                {data.chapters.map(v=><option key={v}>{v}</option>)}</select></label>
            <label>Reasoning level <select className={control} value={draft.cognitive} onChange={e=>setDraft({...draft,cognitive:e.target.value})}>
                {data.levels.map(v=><option key={v}>{v}</option>)}</select></label>
            <label>Difficulty <select className={control} value={draft.difficulty} onChange={e=>setDraft({...draft,difficulty:Number(e.target.value)})}>
                {[1,2,3].map(v=><option key={v}>{v}</option>)}</select></label>
            <label>Student access <select className={control} value={disposition} onChange={e=>setDisposition(e.target.value)}>
                <option value="restricted">Restricted</option><option value="practice" disabled={item.scope!=='practice' || state!=='TEACHER_VERIFIED'}>Approved practice</option>
                <option value="withdrawn">Withdrawn</option></select></label>
        </div>
        <fieldset className="mt-2 flex flex-wrap gap-x-3"><legend>Concepts</legend>{data.concepts.map(c=><label key={c} className="inline-flex min-h-11 items-center gap-1">
            <input type="checkbox" checked={draft.concepts.includes(c)} onChange={e=>setDraft({...draft,concepts:e.target.checked?
                [...draft.concepts,c]:draft.concepts.filter(v=>v!==c)})}/>{c}</label>)}</fieldset>
        <button type="button" className={control} disabled={busy || !draft.concepts.length} onClick={()=>void save()}>{busy?'Saving…':'Save teacher review'}</button>
        {error && <p role="alert">{error}</p>}
    </details>;
}
export default function QuestionReview() {
    const [data,setData]=useState<Catalog>();const [query,setQuery]=useState('');const [chapter,setChapter]=useState('');
    const [concept,setConcept]=useState('');const [error,setError]=useState('');
    async function reload() { setData(await api.get<Catalog>(path)); }
    useEffect(()=>{let active=true;void api.get<Catalog>(path).then(v=>{if(active)setData(v);}).catch(()=>{if(active)setError('Question review is unavailable.');});return ()=>{active=false;};},[]);
    const items=data?.items.filter(i=>{const m=i.review ?? i.suggested;
        return (!chapter || chapter===m.chapter) && (!concept || m.concepts.includes(concept)) &&
            (i.text+' '+i.objective).toLowerCase().includes(query.toLowerCase());});
    return <details className="rounded-xl border border-neutral-200 p-3 text-sm">
        <summary className="min-h-11 cursor-pointer font-semibold">Review fictional question bank</summary>
        <p>Local fictional preview. Saved reviews persist in the isolated database.</p>
        {error && <p role="alert">{error}</p>}{!error && !data && <p role="status">Loading questions…</p>}
        {data && <div className="space-y-2">
            <label>Search prompts <input className={control} value={query} onChange={e=>setQuery(e.target.value)}/></label>
            <label>Filter chapter <select className={control} value={chapter} onChange={e=>setChapter(e.target.value)}>
                <option value="">All chapters</option>{data.chapters.map(v=><option key={v}>{v}</option>)}</select></label>
            <label>Filter concept <select className={control} value={concept} onChange={e=>setConcept(e.target.value)}>
                <option value="">All concepts</option>{data.concepts.map(v=><option key={v}>{v}</option>)}</select></label>
            {items?.map(item=><ReviewItem key={item.id+item.version} item={item} data={data} onSave={reload}/>)}
            {!items?.length && <p>No matching questions.</p>}
        </div>}
    </details>;
}
