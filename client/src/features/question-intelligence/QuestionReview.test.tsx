// @vitest-environment jsdom
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import {expect,it,vi} from 'vitest';
import QuestionReview from './QuestionReview';
import {api} from '../../utils/api';
vi.mock('../../utils/api',()=>({api:{get:vi.fn(),put:vi.fn()}}));
it('reviews a revision with optimistic version and surfaces a conflict',async()=>{
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
 vi.mocked(api.get).mockResolvedValue({chapters:['Geometry'],concepts:['area'],levels:['Apply'],items:[{id:'a',revision:'revision',version:0,text:'<script>fixture</script>',exercise:'2.1',objective:'area',scope:'practice',duplicates:[],suggested:{chapter:'Geometry',concepts:['area'],difficulty:1,cognitive:'Apply'}}]});
 vi.mocked(api.put).mockRejectedValue(new Error('Reload the current question before saving.'));
 const el=document.createElement('div');document.body.append(el);const root=createRoot(el);
 try{
 await act(async()=>root.render(<QuestionReview/>));
 expect(el.querySelector('script')).toBeNull();
 const button=[...el.querySelectorAll('button')].find(b=>b.textContent==='Save teacher review')!;
 await act(async()=>button.click());
 expect(api.put).toHaveBeenCalledWith('/intelligence/v1/question-preview/a',expect.objectContaining({revision:'revision',version:0,disposition:'restricted'}));
 expect(el.textContent).toContain('Reload the current question');
 }finally{await act(async()=>root.unmount());el.remove();vi.unstubAllGlobals();}
});
