import { describe,it,expect } from 'vitest';
import { allToolsResolved,areMessageRowPropsEqual,shouldRenderStatically } from './MessageRow.js';
import type { RenderableMessage } from './renderableMessage.js';
const row:RenderableMessage={uuid:'a',key:0,type:'assistant',historical:true,searchText:'x',blocks:[{kind:'tools',group:{calls:[{id:'t',name:'bash',args:{}}],results:[]}}]};
describe('MessageRow memo boundary',()=>{
  it('never freezes unresolved tools, including a mismatched receipt',()=>{
    expect(allToolsResolved(row)).toBe(false);
    const wrong:RenderableMessage={...row,blocks:[{kind:'tools',group:{calls:[{id:'t',name:'bash',args:{}}],results:[{id:'t',name:'grep',result:'x'}]}}]};
    expect(shouldRenderStatically(wrong)).toBe(false);
  });
  it('memoizes a resolved immutable historical row but not a changed width or live row',()=>{
    const done:RenderableMessage={...row,blocks:[{kind:'text',text:'done'}]};
    const props={message:done,verbose:false,columns:80};
    expect(areMessageRowPropsEqual(props,{...props})).toBe(true);
    expect(areMessageRowPropsEqual(props,{...props,columns:40})).toBe(false);
    expect(shouldRenderStatically({...done,historical:false,streaming:true})).toBe(false);
  });
});
