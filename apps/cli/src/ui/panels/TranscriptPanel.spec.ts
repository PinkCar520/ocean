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
