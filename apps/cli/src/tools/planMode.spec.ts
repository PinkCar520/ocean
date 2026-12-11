import { mkdtemp,mkdir,rm,writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { it,expect } from 'vitest';
import { PermissionPolicy } from '../utils/permission-policy.js';
import { createCliToolAuthorization } from './core-tool-authorization.js';
import { createInteractivePlanModeTools } from './planMode.js';
import { permissionOptions } from '../ui/permissions/ApprovalPrompt.js';

it('requires exact one-time consent, isolates session state and restores the pre-plan mode',async()=>{
 const root=await mkdtemp(join(tmpdir(),'ocean-plan-mode-'));
 try{
  const home=join(root,'home');await mkdir(home);
  let session='s';
  const policy=new PermissionPolicy(root,home,{mode:'acceptEdits',sessionId:()=>session});
  const signal=new AbortController();
  const host=createInteractivePlanModeTools({policy,sessionId:'s',currentSessionId:()=>session,signal:signal.signal});
  const auth=createCliToolAuthorization(policy,undefined,host.tools);
  const enter={runId:'r',invocationId:'enter',toolName:'EnterPlanMode',input:{}};
  expect(await auth.evaluate(enter)).toBe('ask');
  expect(await host.tools.EnterPlanMode.execute({}, {toolCallId:'enter'})).toHaveProperty('error');
  expect(host.recordApproval(enter,policy.getPolicyVersion())).toBe(true);
  expect(await host.tools.EnterPlanMode.execute({}, {toolCallId:'enter'})).toMatchObject({data:{mode:'plan'}});
  expect(policy.getMode()).toBe('plan');
  expect(policy.evaluate('file_edit',{path:'src.ts'})).toBe('deny');
  expect(policy.evaluate('task_plan',{action:'exit'})).toBe('allow');
  expect(await host.tools.EnterPlanMode.execute({}, {toolCallId:'enter'})).toHaveProperty('error');
  session='other';expect(policy.getMode()).toBe('acceptEdits');
  session='s';
  const exit={runId:'r',invocationId:'exit',toolName:'ExitPlanMode',input:{plan:'Inspect and update the tests.'}};
  expect(await auth.evaluate(exit)).toBe('ask');
  expect(host.recordApproval(exit,policy.getPolicyVersion())).toBe(true);
  expect(await host.tools.ExitPlanMode.execute({plan:'Changed plan'}, {toolCallId:'exit'})).toHaveProperty('error');
  expect(policy.getMode()).toBe('plan');
  expect(await host.tools.ExitPlanMode.execute(exit.input,{toolCallId:'exit'})).toHaveProperty('error');
  const approved={...exit,invocationId:'approved'};
  expect(host.recordApproval(approved,policy.getPolicyVersion())).toBe(true);
  expect(await host.tools.ExitPlanMode.execute(exit.input,{toolCallId:'approved'})).toMatchObject({data:{mode:'acceptEdits'}});
  expect(policy.getMode()).toBe('acceptEdits');
  expect(await auth.evaluate(exit)).toBe('deny');
 }finally{await rm(root,{recursive:true,force:true});}
});

it('does not override deny rules, changed policies, cancelled approvals or explicit user mode changes',async()=>{
 const root=await mkdtemp(join(tmpdir(),'ocean-plan-mode-deny-'));
 try{
  const home=join(root,'home');await mkdir(home);
  const policy=new PermissionPolicy(root,home,{sessionId:'s'});
  const signal=new AbortController();
  const host=createInteractivePlanModeTools({policy,sessionId:'s',currentSessionId:()=> 's',signal:signal.signal});
  const enter={runId:'r',invocationId:'enter',toolName:'EnterPlanMode',input:{}};
  const auth=createCliToolAuthorization(policy,undefined,host.tools);
  expect(host.recordApproval(enter,policy.getPolicyVersion())).toBe(true);
  await mkdir(join(root,'.ocean'));await writeFile(join(root,'.ocean/settings.json'),JSON.stringify({deny:['EnterPlanMode']}));
  expect(await auth.evaluate(enter)).toBe('deny');
  expect(await host.tools.EnterPlanMode.execute({}, {toolCallId:'enter'})).toHaveProperty('error');
  await writeFile(join(root,'.ocean/settings.json'),'{}');
  policy.applySessionUpdates([{type:'setMode',mode:'plan',destination:'session'}]);
  const exit={runId:'r',invocationId:'exit',toolName:'ExitPlanMode',input:{plan:'A plan.'}};
  expect(host.recordApproval(exit,policy.getPolicyVersion())).toBe(true);
  policy.applySessionUpdates([{type:'setMode',mode:'default',destination:'session'}]);
  expect(await host.tools.ExitPlanMode.execute(exit.input,{toolCallId:'exit'})).toHaveProperty('error');
  policy.applySessionUpdates([{type:'setMode',mode:'plan',destination:'session'}]);
  const approved={...exit,invocationId:'cancelled'};
  expect(host.recordApproval(approved,policy.getPolicyVersion())).toBe(true);
  signal.abort();
  expect(await host.tools.ExitPlanMode.execute(exit.input,{toolCallId:'cancelled'})).toHaveProperty('error');
  expect(policy.getMode()).toBe('plan');
  expect(permissionOptions({toolName:'ExitPlanMode',args:exit.input,sessionId:'s',workspace:root,policyVersion:'v'}).map(x=>x.decision.scope)).toEqual(['once',undefined]);
 }finally{await rm(root,{recursive:true,force:true});}
});
