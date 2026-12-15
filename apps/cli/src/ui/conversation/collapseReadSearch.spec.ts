import {describe,it,expect} from 'vitest';
import type {ModelMessage} from 'ai';
import {buildMessagePipeline} from './messagePipeline.js';
import {projectGroupedBlocks} from './collapseReadSearch.js';
const pair=(id:string,name='file_read',ok=true):ModelMessage[]=>[
  {role:'assistant',content:[{type:'tool-call',toolCallId:id,toolName:name,input:{path:id}}]},
  {role:'tool',content:[{type:'tool-result',toolCallId:id,toolName:name,output:{type:'json',value:ok?{data:name==='grep'?{matches:[]}:{linesRead:1}}:{error:'failed'}}}]}
];
function project(messages:ModelMessage[],verbose=false){
  const p=buildMessagePipeline(messages);return projectGroupedBlocks(p.orderedMessages,p.lookups,verbose);
}
describe('reference grouping and collapse pipeline',()=>{
  it('groups same response tools and consumes each receipt exactly once',()=>{
    const m:ModelMessage[]=[{role:'assistant',content:[
      {type:'tool-call',toolCallId:'a',toolName:'file_read',input:{path:'a'}},
      {type:'tool-call',toolCallId:'b',toolName:'file_read',input:{path:'b'}}
    ]},...pair('a').slice(1),...pair('b').slice(1)];
    const p=project(m);
    expect(p.grouped.map(m=>m.type)).toEqual(['grouped_tool_use']);
    expect(p.collapsed[0]).toMatchObject({type:'collapsed_read_search',readCount:2,group:{calls:[{id:'a'},{id:'b'}],results:[{id:'a'},{id:'b'}]}});
  });
  it('collapses adjacent reads and searches but preserves failed calls and text boundaries',()=>{
    const m:ModelMessage[]=[...pair('a'),...pair('b','grep'),...pair('c','file_read',false),{role:'assistant',content:'boundary'},...pair('d')];
    const p=project(m);
    expect(p.blocksBySource.get(0)).toMatchObject([{kind:'tools',group:{calls:[{id:'a'},{id:'b'}]}}]);
    expect(p.blocksBySource.has(2)).toBe(false);
    expect(p.blocksBySource.get(4)).toMatchObject([{kind:'tools',group:{results:[{result:{error:'failed'}}]}}]);
    expect(p.blocksBySource.get(6)).toEqual([{kind:'text',text:'boundary'}]);
    expect(p.blocksBySource.get(7)).toMatchObject([{kind:'tools',group:{calls:[{id:'d'}]}}]);
  });
  it('verbose mode retains separate tool invocations and does not cross user turns',()=>{
    const m:ModelMessage[]=[...pair('a'),{role:'user',content:'next'},...pair('b')];
    expect(project(m).collapsed.some(m=>m.type==='collapsed_read_search')).toBe(false);
    expect(project([...pair('a'),...pair('b')],true).blocksBySource.size).toBe(2);
  });
});
