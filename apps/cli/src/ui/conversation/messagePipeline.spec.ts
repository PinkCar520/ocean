import { describe,it,expect } from 'vitest';
import type { ModelMessage } from 'ai';
import { buildMessagePipeline } from './messagePipeline.js';
const call=(id:string,name:string):ModelMessage=>({role:'assistant',content:[{type:'tool-call',toolCallId:id,toolName:name,input:{}}]});
const result=(id:string,name:string,value:string):ModelMessage=>({role:'tool',content:[{type:'tool-result',toolCallId:id,toolName:name,output:{type:'text',value}}]});
describe('reference message normalization and lookup chain',()=>{
  it('splits visible blocks and reorders reverse receipts next to the matching tool',()=>{
    const messages:ModelMessage[]=[{role:'assistant',content:[
      {type:'text',text:'before'},{type:'reasoning',text:'PRIVATE'},
      {type:'tool-call',toolCallId:'a',toolName:'bash',input:{}},
      {type:'text',text:'after'},{type:'tool-call',toolCallId:'b',toolName:'grep',input:{}}
    ]},result('b','grep','B'),result('a','bash','A')];
    const snapshot=structuredClone(messages);
    const p=buildMessagePipeline(messages,['m','r1','r2']);
    expect(p.orderedMessages.map(m=>m.type==='assistant'?m.block.type:m.type)).toEqual(['text','tool_use','tool_result','text','tool_use','tool_result']);
    expect(p.blocksBySource.get(0)?.map(b=>b.kind)).toEqual(['text','tools','text','tools']);
    expect(p.lookups.siblingToolUseIDs.get('m:1')).toEqual(new Set(['m:1','m:3']));
    expect(p.lookups.resolvedToolUseIDs.size).toBe(2);
    expect(JSON.stringify(p.orderedMessages)).not.toContain('PRIVATE');
    expect(messages).toEqual(snapshot);
  });
  it('keeps reused provider IDs in separate turns and rejects mismatched receipts',()=>{
    const messages:ModelMessage[]=[call('same','bash'),result('same','bash','first'),{role:'user',content:'next'},call('same','grep'),result('same','bash','wrong'),result('same','grep','second')];
    const p=buildMessagePipeline(messages);
    expect(p.history.get(0)?.results[0]?.result).toBe('first');
    expect(p.history.get(3)?.results[0]?.result).toBe('second');
    expect(p.lookups.resolvedToolUseIDs.size).toBe(2);
  });
  it('never links a late result across the user boundary or fabricates a receipt',()=>{
    const p=buildMessagePipeline([call('a','bash'),{role:'user',content:'next'},result('a','bash','late')]);
    expect(p.lookups.resolvedToolUseIDs.size).toBe(0);
    expect(p.history.get(0)?.results).toEqual([]);
  });
});
