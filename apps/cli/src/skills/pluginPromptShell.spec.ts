import { expect,it } from 'vitest';
import type { LoadedSkill } from '../types.js';
import type { ModelMessage } from 'ai';
import { pluginShellPlan,settledPluginShellOutputs,projectForkShellPrompt } from './pluginPromptShell.js';

const skill:LoadedSkill={source:'plugin',sourcePath:'/fixture',pluginCommand:{},manifest:{name:'demo:check',description:'fixture'},content:'Inspect !\x60printf $ARGUMENTS\x60\n\n\x60\x60\x60!\nls\n\x60\x60\x60'};
it('parses template directives, preserves literal replacement characters, and does not reparse arguments',()=>{
  const plan=pluginShellPlan(skill,skill.content,'hello !\x60echo injected\x60','session','run');
  expect(plan.calls.map(call=>call.input.command)).toEqual(['printf hello !\x60echo injected\x60','ls']);
  expect(plan.render(['literal $& !\x60echo never\x60','files'])).toBe('Inspect literal $& !\x60echo never\x60\n\nfiles');
});
it('requires exact durable shell evidence and rejects incomplete and failed outcomes',()=>{
  const plan=pluginShellPlan(skill,skill.content,'hello','session','run');
  const call=plan.calls[0];
  const proposal={role:'assistant',content:[{type:'tool-call',toolCallId:call.id,toolName:call.name,input:call.input}]} as ModelMessage;
  const receipt={role:'tool',content:[{type:'tool-result',toolCallId:call.id,toolName:call.name,output:{type:'json',value:{data:{stdout:'done',stderr:''}}}}]} as ModelMessage;
  expect(settledPluginShellOutputs([],plan.calls)).toEqual([]);
  expect(settledPluginShellOutputs([proposal,receipt],plan.calls)).toEqual(['done']);
  expect(()=>settledPluginShellOutputs([proposal],plan.calls)).toThrow('durable evidence');
  const failed={role:'tool',content:[{type:'tool-result',toolCallId:call.id,toolName:call.name,output:{type:'json',value:{error:'denied'}}}]} as ModelMessage;
  expect(()=>settledPluginShellOutputs([proposal,failed],plan.calls)).toThrow('successfully');
});


it('keeps separate invocation identities when the same plugin is activated twice in a Run',()=>{
  const first=pluginShellPlan(skill,skill.content,'hello','session','run','activation-a');
  const second=pluginShellPlan(skill,skill.content,'hello','session','run','activation-b');
  expect(first.calls.map(call=>call.id)).not.toEqual(second.calls.map(call=>call.id));
  expect(first.calls.map(call=>call.input)).toEqual(second.calls.map(call=>call.input));
});

it('projects child shell receipts as data without exposing internal tool calls or mutating persisted evidence', () => {
 const plan=pluginShellPlan(skill,skill.content,'hello','session','run');
 const call=plan.calls[0];
 const messages: ModelMessage[]=[
  {role:'user',content:'original'},
  {role:'assistant',content:[{type:'tool-call',toolCallId:call.id,toolName:call.name,input:call.input}]},
  {role:'tool',content:[{type:'tool-result',toolCallId:call.id,toolName:call.name,output:{type:'json',value:{data:{stdout:'done',stderr:''}}}}]},
 ];
 expect(projectForkShellPrompt(messages,'original','literal !\x60never execute\x60',plan.calls)).toEqual([{role:'user',content:'literal !\x60never execute\x60'}]);
 expect(messages).toHaveLength(3);
 expect(()=>projectForkShellPrompt(messages,'missing','rendered',plan.calls)).toThrow('prompt evidence');
});
