// @vitest-environment jsdom
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import {it,expect,vi} from 'vitest';
import ApprovedPractice from './ApprovedPractice';
import {studentRequest} from '../learning-library/api';
vi.mock('../learning-library/api',()=>({studentAuth:()=> 'fixture',studentRequest:vi.fn()}));
it('filters practice, clears revoked evidence and handles empty matches',async()=>{
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
 const el=document.createElement('div');document.body.append(el);const root=createRoot(el);
 vi.mocked(studentRequest).mockResolvedValue({items:[{id:'x',revision:'1',prompt:'Fictional approved question',chapter:'Geometry',exercise:'2.1',difficulty:2,objective:'area'}]});
 try {
 await act(async()=>root.render(<ApprovedPractice slug='fictional'/>));
 const field=el.querySelector('input')!;
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,'Ex 2.1');field.dispatchEvent(new Event('input',{bubbles:true}));});
 await act(async()=>el.querySelector('form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(studentRequest).toHaveBeenCalledWith('/copilot/approved-questions?q=Ex+2.1','fictional');
 expect(el.textContent).toContain('Fictional approved question');
 vi.mocked(studentRequest).mockRejectedValueOnce(new Error('Revoked'));
 await act(async()=>el.querySelector('form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(el.textContent).not.toContain('Fictional approved question');expect(el.textContent).toContain('unavailable');
 vi.mocked(studentRequest).mockResolvedValueOnce({items:[]});
 await act(async()=>el.querySelector('form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(el.textContent).toContain('No approved questions match');
 }finally{await act(async()=>root.unmount());el.remove();vi.unstubAllGlobals();}
});
