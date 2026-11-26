import { useEffect, useRef, useState } from 'react';
import { studentAuth, studentRequest } from '../learning-library/api';
type Card={id:string;revision:string;prompt:string;chapter:string;exercise:string;difficulty:number;objective:string};
export default function ApprovedPractice({slug}:{slug:string}) {
    const [query,setQuery]=useState('');const [difficulty,setDifficulty]=useState('');const [items,setItems]=useState<Card[]>();
    const [message,setMessage]=useState('');const request=useRef(0);
    useEffect(()=>{
        function reset(){request.current++;setItems(undefined);setMessage('');}
        const hide=()=>{if(document.hidden)reset();};
        window.addEventListener('storage',reset);document.addEventListener('visibilitychange',hide);
        return ()=>{reset();window.removeEventListener('storage',reset);document.removeEventListener('visibilitychange',hide);};
    },[slug]);
    useEffect(()=>{if (!items)return;const id=setTimeout(()=>setItems(undefined),60_000);return ()=>clearTimeout(id);},[items]);
    async function search() {
        const version=++request.current;const token=studentAuth(slug);setItems(undefined);setMessage('Searching…');
        const params=new URLSearchParams();if(query.trim())params.set('q',query.trim());if(difficulty)params.set('difficulty',difficulty);
        try {const data=await studentRequest<{items:Card[]}>('/copilot/approved-questions?'+params,slug);
            if(version===request.current && token===studentAuth(slug)){setItems(data.items);setMessage(data.items.length?'':'No approved questions match.');}}
        catch{if(version===request.current)setMessage('Practice preview is unavailable.');}
    }
    return <details><summary className="min-h-11 cursor-pointer">Find teacher-approved practice questions</summary>
        <form onSubmit={e=>{e.preventDefault();void search();}} className="space-y-2">
            <label>Concept, chapter, exercise or objective <input className="block min-h-11 w-full rounded border px-2" maxLength={180}
                value={query} onChange={e=>setQuery(e.target.value)}/></label>
            <label>Difficulty <select className="min-h-11 rounded border" value={difficulty} onChange={e=>setDifficulty(e.target.value)}>
                <option value="">Any</option>{[1,2,3].map(v=><option key={v}>{v}</option>)}</select></label>
            <button className="min-h-11 px-3 underline">Search practice</button>
        </form><p role="status">{message}</p>
        {items?.map(i=><article key={i.revision} className="my-2 rounded border p-2"><p>{i.prompt}</p>
            <small>{i.chapter} · Exercise {i.exercise} · Difficulty {i.difficulty}/3 · {i.objective}</small></article>)}
    </details>;
}
