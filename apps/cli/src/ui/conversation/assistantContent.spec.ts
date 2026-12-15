import { expect, it } from 'vitest';
import type { ModelMessage } from 'ai';
import { projectAssistantContent } from './assistantContent.js';
import { projectToolHistory, groupReadSearchHistory } from './ToolCallDisplay.js';

it('preserves visible text and actual tool order without exposing reasoning or mutating stored content', () => {
  const assistant: ModelMessage = { role: 'assistant', content: [
    { type: 'text', text: 'Before' },
    { type: 'reasoning', text: 'PRIVATE_REASONING' },
    { type: 'tool-call', toolCallId: 'read', toolName: 'file_read', input: { path: 'a.ts' } },
    { type: 'text', text: 'After' },
    { type: 'tool-call', toolCallId: 'shell', toolName: 'bash', input: { command: 'pwd' } },
  ] };
  const messages: ModelMessage[] = [assistant, { role: 'tool', content: [
    { type: 'tool-result', toolCallId: 'shell', toolName: 'bash', output: { type: 'text', value: 'cwd' } },
    { type: 'tool-result', toolCallId: 'read', toolName: 'file_read', output: { type: 'error-text', value: 'read failed' } },
  ] }];
  const original = structuredClone(messages);
  const history = projectToolHistory(messages);
  const blocks = projectAssistantContent(assistant, history.get(0));
  expect(blocks.map(b => b.kind)).toEqual(['text','tools','text','tools']);
  expect(blocks[1]).toMatchObject({ group: { calls: [{ id:'read' }], results: [{ id:'read', result:{error:'read failed'} }] } });
  expect(blocks[3]).toMatchObject({ group: { calls: [{ id:'shell' }], results: [{ id:'shell', result:'cwd' }] } });
  expect(JSON.stringify(blocks)).not.toContain('PRIVATE_REASONING');
  expect(messages).toEqual(original);
});

it('does not promote unexecuted provider proposals into running tool rows', () => {
  const message: ModelMessage = { role: 'assistant', content: [
    { type:'text', text:'Inspecting' },
    { type:'tool-call', toolCallId:'one', toolName:'file_read', input:{path:'a.ts'} },
    { type:'tool-call', toolCallId:'two', toolName:'bash', input:{command:'UNEXECUTED'} },
  ] };
  expect(projectAssistantContent(message)).toEqual([{kind:'text',text:'Inspecting'}]);
  const blocks = projectAssistantContent(message, { calls:[{id:'one',name:'file_read',args:{path:'a.ts'}}],results:[] });
  expect(blocks.map(b=>b.kind)).toEqual(['text','tools']);
  expect(JSON.stringify(blocks)).not.toContain('UNEXECUTED');
});

it('retains collapsed adjacent read groups and legacy text without changing persisted messages', () => {
  const messages: ModelMessage[] = ['a','b'].flatMap(id => [
    { role:'assistant', content:[{type:'tool-call',toolCallId:id,toolName:'file_read',input:{path:id}}] },
    { role:'tool',content:[{type:'tool-result',toolCallId:id,toolName:'file_read',output:{type:'json',value:{data:{linesRead:1}}}}] },
  ] as ModelMessage[]);
  const grouped=groupReadSearchHistory(messages,projectToolHistory(messages));
  expect(projectAssistantContent(messages[0],grouped.groups.get(0))).toMatchObject([{kind:'tools',group:{calls:[{id:'a'},{id:'b'}]}}]);
  expect(grouped.hidden.has(2)).toBe(true);
  expect(projectAssistantContent({role:'assistant',content:'{"type":"text","text":"old reply"}'})).toEqual([{kind:'text',text:'old reply'}]);
});


it('shares ordered content across views while adding only a safe transcript thinking marker', () => {
  const message: ModelMessage = {role:'assistant',content:[
    {type:'text',text:'before'},
    {type:'reasoning',text:'HIDDEN_INTERNAL'},
    {type:'text',text:'after'},
    {type:'reasoning',text:'HIDDEN_AGAIN'},
    {type:'tool-call',toolCallId:'real',toolName:'bash',input:{command:'pwd'}},
  ]};
  const group = {calls:[{id:'real',name:'bash',args:{command:'pwd'}}],results:[]};
  expect(projectAssistantContent(message,group).map(item=>item.kind)).toEqual(['text','tools']);
  const blocks = projectAssistantContent(message,group,true);
  expect(blocks.map(item=>item.kind)).toEqual(['text','thinking','text','tools']);
  expect(blocks[1]).toEqual({kind:'thinking'});
  expect(JSON.stringify(blocks)).not.toContain('HIDDEN');
});
