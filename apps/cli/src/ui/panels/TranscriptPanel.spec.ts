import { expect,it } from 'vitest';
import type { ModelMessage } from 'ai';
import { createMessageView, acceptToolResult, acceptTranscript, applyShellProgress } from '../conversation/messageView.js';
import { transcriptEntries } from './TranscriptPanel.js';

it('reuses recorded entries during live updates and retires transient results after commit',()=>{
  const messages:ModelMessage[]=[{role:'user',content:'old prompt'}];
  const initial=createMessageView(messages);
  const base=transcriptEntries(initial);
  const running={...initial,toolCalls:[{id:'a',name:'bash',args:{command:'echo hello'}}]};
  const live=transcriptEntries(running);
  expect(live[0]).toBe(base[0]);
  expect(live[1]?.text).toContain('Awaiting result');
  const streaming=applyShellProgress(running,'a','bash',{stdout:'real partial output',stderr:'',bytes:19,elapsedMs:100,truncated:false},1);
  expect(transcriptEntries(streaming)[1]?.text).toContain('real partial output');
  const done=acceptToolResult(streaming,{id:'a',name:'bash',result:{data:{stdout:'hello',exitCode:0}}});
  expect(transcriptEntries(done)[1]?.text).toContain('hello');
  const saved:ModelMessage[]=[...messages,{role:'assistant',content:[{type:'tool-call',toolCallId:'a',toolName:'bash',input:{command:'echo hello'}}]},{role:'tool',content:[{type:'tool-result',toolCallId:'a',toolName:'bash',output:{type:'json',value:{data:{stdout:'hello',exitCode:0}}}}]}];
  const final=transcriptEntries(acceptTranscript(done,saved));
  expect(final.filter(entry=>entry.title==='Bash')).toHaveLength(1);
  expect(final[1]?.id).toBe(live[1]?.id);
  expect(final[1]?.text).toContain('hello');
});


it('keeps live text and observed calls in provider order through durable commit',()=>{
  const messages:ModelMessage[]=[{role:'user',content:'run'}];
  const assistant:ModelMessage={role:'assistant',content:[
    {type:'text',text:'Before command'},
    {type:'tool-call',toolCallId:'a',toolName:'bash',input:{command:'echo hi'}},
    {type:'text',text:'After command'},
    {type:'tool-call',toolCallId:'not-observed',toolName:'bash',input:{command:'never show proposal'}},
  ]};
  const live={...createMessageView(messages),pendingAssistant:assistant,toolCalls:[{id:'a',name:'bash',args:{command:'echo hi'}}]};
  const entries=transcriptEntries(live);
  expect(entries.map(entry=>entry.title)).toEqual(['You','Ocean · Incomplete','Bash','Ocean · Incomplete']);
  expect(entries[1]?.text).toBe('Before command');
  expect(entries[3]?.text).toBe('After command');
  expect(JSON.stringify(entries)).not.toContain('never show proposal');
  const committed:ModelMessage={role:'assistant',content:[
    {type:'text',text:'Before command'},
    {type:'tool-call',toolCallId:'a',toolName:'bash',input:{command:'echo hi'}},
    {type:'text',text:'After command'},
  ]};
  const saved=transcriptEntries(acceptTranscript(live,[...messages,committed]));
  expect(saved.map(entry=>entry.id)).toEqual(entries.map(entry=>entry.id));
});


it('normalizes legacy replies consistently with the main conversation and keeps thinking marker identity across commit',()=>{
  const prior:ModelMessage[]=[{role:'user',content:'run'},{role:'assistant',content:'{"type":"text","text":"legacy reply"}'}];
  const assistant:ModelMessage={role:'assistant',content:[
    {type:'text',text:'before'},
    {type:'reasoning',text:'PRIVATE_PAYLOAD'},
    {type:'text',text:'after'},
  ]};
  const pending={...createMessageView(prior),pendingAssistant:assistant};
  const live=transcriptEntries(pending);
  expect(live[1]?.text).toBe('legacy reply');
  expect(live.slice(-3).map(item=>item.title)).toEqual(['Ocean · Incomplete','Thinking','Ocean · Incomplete']);
  const durable=transcriptEntries(acceptTranscript(pending,[...prior,assistant]));
  expect(durable.map(item=>item.id)).toEqual(live.map(item=>item.id));
  expect(durable.map(item=>item.text)).toEqual(live.map(item=>item.text));
  expect(JSON.stringify(durable)).not.toContain('PRIVATE_PAYLOAD');
});


it('marks only assistant text as Markdown and preserves raw search and tool evidence',()=>{
  const messages:ModelMessage[]=[{role:'user',content:'**literal prompt**'},{role:'assistant',content:'## Heading\n\n**answer**'}];
  const entries=transcriptEntries(createMessageView(messages));
  expect(entries[0]?.format).toBeUndefined();
  expect(entries[0]?.text).toBe('**literal prompt**');
  expect(entries[1]?.format).toBe('markdown');
  expect(entries[1]?.text).toBe('## Heading\n\n**answer**');
});
