import { mkdtemp,mkdir,rm,writeFile,symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { it,expect } from 'vitest';
import { PermissionPolicy } from '@ocean/local-tools/utils/permission-policy.js';
import { createCliToolAuthorization } from './core-tool-authorization.js';
import { createInteractivePlanModeTools } from './planMode.js';
import { PlanFile } from '../utils/permissions/planFile.js';
import { bindPlanFileTools } from './planFileTools.js';
import { createFileReadTool,createFileWriteTool,createFileEditTool } from '@ocean/local-tools/tools/core-tools.js';
import { acquireProcessLock } from '../utils/file-system.js';
import { permissionOptions } from '../ui/permissions/ApprovalPrompt.js';

it('requires exact one-time consent, isolates session state and restores the pre-plan mode',async()=>{
 const root=await mkdtemp(join(tmpdir(),'ocean-plan-mode-'));
 try{
  const home=join(root,'home');await mkdir(home);
  let session='s';
  const policy=new PermissionPolicy(root,home,{mode:'auto',sessionId:()=>session});
  policy.applySessionUpdates([{type:'setAutoPolicy',policy:'acceptEdits',enabled:true,destination:'session'}]);
  const signal=new AbortController();
  const planFile=new PlanFile(root,'s',root);
  const host=createInteractivePlanModeTools({planFile,policy,sessionId:'s',currentSessionId:()=>session,signal:signal.signal});
  const auth=createCliToolAuthorization(policy,undefined,host.tools);
  const enter={runId:'r',invocationId:'enter',toolName:'EnterPlanMode',input:{}};
  expect(await auth.evaluate(enter)).toBe('ask');
  expect(await host.tools.EnterPlanMode.execute({}, {toolCallId:'enter'})).toHaveProperty('error');
  expect(host.recordApproval(enter,policy.getPolicyVersion())).toBe(true);
  expect(await host.tools.EnterPlanMode.execute({}, {toolCallId:'enter'})).toMatchObject({data:{mode:'auto'}});
  expect(policy.isPlanning()).toBe(true);
  expect(policy.getSelectedMode()).toBe('auto');
  expect(policy.evaluate('file_edit',{path:'src.ts'})).toBe('deny');
  expect(policy.evaluate('task_plan',{action:'exit'})).toBe('allow');
  expect(await host.tools.EnterPlanMode.execute({}, {toolCallId:'enter'})).toHaveProperty('error');
  session='other';expect(policy.isPlanning()).toBe(false);expect(policy.getSelectedMode()).toBe('auto');expect(policy.getAutoPolicies()).toEqual({});
  session='s';
  await planFile.write('Inspect and update the tests.',undefined,()=>{});
  const exit={runId:'r',invocationId:'exit',toolName:'ExitPlanMode',input:{}};
  expect(await auth.evaluate(exit)).toBe('ask');
  expect(host.recordApproval(exit,policy.getPolicyVersion('ExitPlanMode'),host.reviewPlan())).toBe(true);
  await planFile.write('Changed plan',planFile.read()?.digest,()=>{});
  expect(await host.tools.ExitPlanMode.execute({}, {toolCallId:'exit'})).toHaveProperty('error');
  expect(policy.isPlanning()).toBe(true);
  expect(await host.tools.ExitPlanMode.execute(exit.input,{toolCallId:'exit'})).toHaveProperty('error');
  const approved={...exit,invocationId:'approved'};
  expect(host.recordApproval(approved,policy.getPolicyVersion('ExitPlanMode'),host.reviewPlan())).toBe(true);
  expect(await host.tools.ExitPlanMode.execute(exit.input,{toolCallId:'approved'})).toMatchObject({data:{mode:'auto'}});
  expect(policy.isPlanning()).toBe(false);
  expect(policy.getSelectedMode()).toBe('auto');
  expect(policy.getAutoPolicies()).toEqual({acceptEdits:true});
  expect(await auth.evaluate(exit)).toBe('deny');
 }finally{await rm(root,{recursive:true,force:true});}
});

it('does not override deny rules, changed policies or cancelled approvals',async()=>{
 const root=await mkdtemp(join(tmpdir(),'ocean-plan-mode-deny-'));
 try{
  const home=join(root,'home');await mkdir(home);
  const policy=new PermissionPolicy(root,home,{sessionId:'s'});
  const signal=new AbortController();
  const planFile=new PlanFile(root,'s',root);
  const host=createInteractivePlanModeTools({planFile,policy,sessionId:'s',currentSessionId:()=> 's',signal:signal.signal});
  const enter={runId:'r',invocationId:'enter',toolName:'EnterPlanMode',input:{}};
  const auth=createCliToolAuthorization(policy,undefined,host.tools);
  expect(host.recordApproval(enter,policy.getPolicyVersion())).toBe(true);
  await mkdir(join(root,'.ocean'));await writeFile(join(root,'.ocean/settings.json'),JSON.stringify({deny:['EnterPlanMode']}));
  expect(await auth.evaluate(enter)).toBe('deny');
  expect(await host.tools.EnterPlanMode.execute({}, {toolCallId:'enter'})).toHaveProperty('error');
  await writeFile(join(root,'.ocean/settings.json'),'{}');
  policy.applyPlanModeTransition('enter',{sessionId:'s',policyVersion:policy.getPolicyVersion()});
  await planFile.write('A plan.',undefined,()=>{});
  const exit={runId:'r',invocationId:'exit',toolName:'ExitPlanMode',input:{}};
  expect(host.recordApproval(exit,policy.getPolicyVersion('ExitPlanMode'),host.reviewPlan())).toBe(true);
  // A genuine rule change, unlike a Manual/Auto selection, invalidates consent.
  await writeFile(join(root,'.ocean/settings.json'),JSON.stringify({deny:['ExitPlanMode']}));
  expect(await host.tools.ExitPlanMode.execute(exit.input,{toolCallId:'exit'})).toHaveProperty('error');
  await writeFile(join(root,'.ocean/settings.json'),'{}');
  expect(policy.isPlanning()).toBe(true);
  const approved={...exit,invocationId:'cancelled'};
  expect(host.recordApproval(approved,policy.getPolicyVersion('ExitPlanMode'),host.reviewPlan())).toBe(true);
  signal.abort();
  expect(await host.tools.ExitPlanMode.execute(exit.input,{toolCallId:'cancelled'})).toHaveProperty('error');
  expect(policy.isPlanning()).toBe(true);
  expect(permissionOptions({toolName:'ExitPlanMode',args:exit.input,sessionId:'s',workspace:root,policyVersion:'v'}).map(x=>x.decision.scope)).toEqual(['once',undefined]);
 }finally{await rm(root,{recursive:true,force:true});}
});

it('opens a durable, exact plan file through existing Read/Write/Edit schemas without allowing project writes',async()=>{
 const root=await mkdtemp(join(tmpdir(),'ocean-plan-file-'));
 try{
  const home=join(root,'home');await mkdir(home);
  let session='one';
  const policy=new PermissionPolicy(root,home,{sessionId:()=>session});
  policy.applyPlanModeTransition('enter',{sessionId:'one',policyVersion:policy.getPolicyVersion()});
  const file=new PlanFile(root,'one',root);
  const signal=new AbortController();
  const tools=bindPlanFileTools({file_read:createFileReadTool(),file_write:createFileWriteTool(),file_edit:createFileEditTool()},{file,policy,sessionId:'one',currentSessionId:()=>session,signal:signal.signal});
  const auth=createCliToolAuthorization(policy,undefined,tools);
  const evaluate=(toolName:string,input:unknown)=>auth.evaluate({runId:'r',invocationId:'call',toolName,input});
  const write={path:file.path,content:'Inspect source.\nVerify tests.'};
  expect(await evaluate('file_write',write)).toBe('allow');
  expect(await evaluate('file_write',{path:join(root,'source.ts'),content:'unsafe'})).toBe('deny');
  expect(await tools.file_write.execute(write,{})).toMatchObject({data:{path:file.path}});
  expect(await tools.file_edit.execute({path:file.path,old_string:'Verify tests.',new_string:'Run tests.'},{})).toMatchObject({data:{replaced:true}});
  expect(await tools.file_read.execute({path:file.path,offset:1},{})).toMatchObject({data:{content:'Run tests.'}});
  expect(new PlanFile(root,'one',root).read()?.content).toBe('Inspect source.\nRun tests.');
  expect(new PlanFile(root,'two',root).path).not.toBe(file.path);
  await mkdir(join(root,'.ocean'));await writeFile(join(root,'.ocean/settings.json'),JSON.stringify({deny:['Write']}));
  expect(await evaluate('file_write',write)).toBe('deny');
  expect(await tools.file_write.execute(write,{})).toHaveProperty('error');
  await writeFile(join(root,'.ocean/settings.json'),'{}');
  session='two';expect(await tools.file_write.execute(write,{})).toHaveProperty('error');
  session='one';await rm(file.path);const target=join(root,'unrelated.md');await writeFile(target,'untouched');
  await symlink(target,file.path);
  expect(await tools.file_write.execute(write,{})).toHaveProperty('error');
  expect(()=>file.read()).toThrow();
 }finally{await rm(root,{recursive:true,force:true});}
});

it('serializes competing plan writers using the existing process lock and releases it on rejection',async()=>{
 const root=await mkdtemp(join(tmpdir(),'ocean-plan-writers-'));
 try{
  const first=new PlanFile(root,'s',root),second=new PlanFile(root,'s',root);
  const initial=await first.write('Initial plan',undefined,()=>{});
  const release=await acquireProcessLock(first.path+'.lock');
  try{
   await expect(second.write('Blocked',initial.digest,()=>{})).rejects.toThrow('Writer lock exists');
   expect(first.read()?.content).toBe('Initial plan');
  }finally{await release();}
  const writes=await Promise.allSettled([
   first.write('First update',initial.digest,()=>{}),
   second.write('Second update',initial.digest,()=>{}),
  ]);
  expect(writes.filter(result=>result.status==='fulfilled')).toHaveLength(1);
  const winner=first.read();
  expect(['First update','Second update']).toContain(winner?.content);
  await expect(second.write('Stale update',initial.digest,()=>{})).rejects.toThrow('Plan changed');
  await expect(second.write('Final update',winner?.digest,()=>{})).resolves.toMatchObject({content:'Final update'});
 }finally{await rm(root,{recursive:true,force:true});}
});

it('keeps planning read-only across selection changes, reset and stale approval', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-selection-'));
  try {
    await writeFile(join(root, 'src.ts'), 'before');
    const policy = new PermissionPolicy(root, root, { sessionId: 's' });
    const transition = (direction: 'enter' | 'exit', policyVersion = policy.getPolicyVersion()) =>
      policy.applyPlanModeTransition(direction, { sessionId: 's', policyVersion });
    const auto = () => policy.applySessionUpdates([{ type: 'setMode', destination: 'session', mode: 'auto' }]);
    transition('enter');
    const stale = policy.getPolicyVersion();
    auto();
    expect(policy.getSelectedMode()).toBe('auto');
    expect(policy.evaluate('file_edit', { path: 'src.ts' })).toBe('deny');
    expect(() => transition('exit', stale)).toThrow();
    policy.clearSessionUpdates();
    expect(policy.isPlanning()).toBe(true);
    expect(policy.getSelectedMode()).toBe('auto'); // default mode
    auto();
    expect(transition('exit')).toBe('auto');
    expect(policy.evaluate('file_edit', { path: 'src.ts' })).toBe('allow');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('does not prompt for or grant a project write during planning even with an ask rule', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-plan-ask-'));
  try {
    await mkdir(join(root, '.ocean'));
    await writeFile(join(root, '.ocean/settings.json'), JSON.stringify({ ask: ['file_edit'] }));
    const policy = new PermissionPolicy(root, root, { sessionId: 's' });
    expect(policy.evaluate('file_edit', { path: 'src.ts' })).toBe('ask');
    policy.applyPlanModeTransition('enter', {sessionId: 's', policyVersion: policy.getPolicyVersion()});
    expect(policy.evaluate('file_edit', { path: 'src.ts' })).toBe('deny');
    expect(policy.allowsPlanFile('file_edit', join(root, 'plan.md'), 's')).toBe(false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

import { createInteractiveAskUserQuestionTool } from '@ocean/core';
it('requires a fresh native answer even during read-only planning', async () => {
  const root=await mkdtemp(join(tmpdir(),'ocean-question-mode-'));
  try {
    const home=join(root,'home');await mkdir(home);
    const policy=new PermissionPolicy(root,home,{sessionId:'s'});
    policy.applyPlanModeTransition('enter',{sessionId:'s',policyVersion:policy.getPolicyVersion()});
    const host=createInteractiveAskUserQuestionTool({policy:{evaluate:(name:string,args?:Record<string,unknown>)=>policy.evaluate(name,args),getPolicyVersion:()=>policy.getPolicyVersion(),getMode:()=>policy.getSelectedMode(),getAutoPolicies:()=>policy.getAutoPolicies()},sessionId:'s',currentSessionId:()=> 's',signal:new AbortController().signal});
    const input={questions:[{question:'Which approach?',header:'Approach',options:[{label:'A',description:'First'},{label:'B',description:'Second'}]}]};
    const ctx={runId:'r',invocationId:'q',toolName:'AskUserQuestion',input};
    const auth=createCliToolAuthorization(policy,undefined,{AskUserQuestion:host.tool});
    expect(await auth.evaluate(ctx)).toBe('ask');
    expect(host.recordAnswer(ctx,policy.getPolicyVersion(),{status:'answered',answers:{'Which approach?':'A'}})).toBe(true);
    expect(await host.tool.execute(input,{toolCallId:'q'})).toMatchObject({status:'answered',answers:{'Which approach?':'A'}});
    expect(policy.isPlanning()).toBe(true);
  } finally { await rm(root,{recursive:true,force:true}); }
});

import { reviewDigest } from '@ocean/core';

it('keeps the read-only restriction on revision and requires a fresh approved review', async () => {
 const root=await mkdtemp(join(tmpdir(),'ocean-plan-revise-'));
 try{
  const home=join(root,'home');await mkdir(home);
  const policy=new PermissionPolicy(root,home,{mode:'auto',sessionId:'s'});
  const file=new PlanFile(root,'s',root);
  const signal=new AbortController();
  const host=createInteractivePlanModeTools({planFile:file,policy,sessionId:'s',currentSessionId:()=> 's',signal:signal.signal});
  const enter={runId:'r',invocationId:'enter',toolName:'EnterPlanMode',input:{}};
  expect(host.recordApproval(enter,policy.getPolicyVersion())).toBe(true);
  await host.tools.EnterPlanMode.execute({}, {toolCallId:'enter'});
  await file.write('Initial plan',undefined,()=>{});
  const exit={runId:'r',invocationId:'revise',toolName:'ExitPlanMode',input:{}};
  const response={status:'answered' as const,answers:{decision:'revise',digest:reviewDigest('r','revise','Initial plan'),feedback:'Add tests'}};
  expect(host.recordApproval(exit,policy.getPolicyVersion('ExitPlanMode'),host.reviewPlan(),response)).toBe(true);
  expect(await host.tools.ExitPlanMode.execute({}, {toolCallId:'revise'})).toMatchObject({data:{planning:true,message:expect.stringContaining('Add tests')}});
  expect(policy.isPlanning()).toBe(true);
  expect(policy.evaluate('file_edit',{path:'src.ts'})).toBe('deny');
  expect(await host.tools.ExitPlanMode.execute({}, {toolCallId:'revise'})).toHaveProperty('error');
  const approved={...exit,invocationId:'approve'};
  expect(host.recordApproval(approved,policy.getPolicyVersion('ExitPlanMode'),host.reviewPlan(),response)).toBe(false);
  expect(host.recordApproval(approved,policy.getPolicyVersion('ExitPlanMode'),host.reviewPlan(),{status:'dismissed'})).toBe(false);
  expect(host.recordApproval(approved,policy.getPolicyVersion('ExitPlanMode'),host.reviewPlan(),{status:'answered',answers:{decision:'approve',digest:reviewDigest('r','approve','Initial plan')}})).toBe(true);
  expect(await host.tools.ExitPlanMode.execute({}, {toolCallId:'approve'})).toMatchObject({data:{mode:'auto'}});
 }finally{await rm(root,{recursive:true,force:true});}
});

// ADR-011: selecting a permission mode is not a plan decision or tool grant.
it('keeps an exact pending review valid across Manual/Auto while invalidating ordinary tool grants', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-plan-review-mode-'));
  try {
    const home = join(root, 'home'); await mkdir(home);
    const policy = new PermissionPolicy(root, home, {sessionId:'s'});
    const signal = new AbortController();
    const planFile = new PlanFile(root,'s',root);
    const host = createInteractivePlanModeTools({planFile,policy,sessionId:'s',currentSessionId:()=> 's',signal:signal.signal});
    policy.applyPlanModeTransition('enter',{sessionId:'s',policyVersion:policy.getPolicyVersion()});
    await planFile.write('Review this exact plan.',undefined,()=>{});
    const exit = {runId:'r',invocationId:'review',toolName:'ExitPlanMode',input:{}};
    const auth = createCliToolAuthorization(policy,undefined,host.tools);
    const review = host.reviewPlan()!;
    const version = policy.getPolicyVersion('ExitPlanMode');
    const ordinary = policy.getPolicyVersion();
    policy.applySessionUpdates([{type:'setMode',destination:'session',mode:'auto'}]);
    expect(policy.getSelectedMode()).toBe('auto');
    expect(policy.isPlanning()).toBe(true);
    expect(policy.getPolicyVersion()).not.toBe(ordinary);
    expect(await auth.policyVersion?.(exit)).toBe(version);
    expect(policy.evaluate('file_edit',{path:'src.ts'})).toBe('deny');
    expect(host.recordApproval(exit,version,review)).toBe(true);
    policy.applySessionUpdates([{type:'setMode',destination:'session',mode:'manual'}]);
    expect(await auth.policyVersion?.(exit)).toBe(version);
    expect(await host.tools.ExitPlanMode.execute({}, {toolCallId:'review'})).toMatchObject({data:{mode:'manual'}});
    expect(await host.tools.ExitPlanMode.execute({}, {toolCallId:'review'})).toHaveProperty('error');
    policy.applyPlanModeTransition('enter',{sessionId:'s',policyVersion:policy.getPolicyVersion()});
    const staleVersion = policy.getPolicyVersion('ExitPlanMode');
    const next = {...exit,invocationId:'next-review'};
    await mkdir(join(root,'.ocean'));
    await writeFile(join(root,'.ocean/settings.json'),JSON.stringify({deny:['ExitPlanMode']}));
    expect(policy.getPolicyVersion('ExitPlanMode')).not.toBe(staleVersion);
    expect(host.recordApproval(next,staleVersion,host.reviewPlan())).toBe(false);
    expect(policy.isPlanning()).toBe(true);
  } finally { await rm(root,{recursive:true,force:true}); }
});
