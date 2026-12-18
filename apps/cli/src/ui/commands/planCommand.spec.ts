import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { executePlanCommand } from './planCommand.js';
import { PermissionPolicy } from '@ocean/local-tools/utils/permission-policy.js';
import { PlanFile } from '../../utils/permissions/planFile.js';

it('enters on explicit user command, previews the actual plan and commits only a verified staged edit', async () => {
 const root = await mkdtemp(join(tmpdir(), 'ocean-plan-command-'));
 try {
  const home = join(root, 'home'); await mkdir(home);
  const policy = new PermissionPolicy(root, home, {mode:'auto',sessionId:'s'});
  policy.applySessionUpdates([{type:'setAutoPolicy',policy:'acceptEdits',enabled:true,destination:'session'}]);
  const file = new PlanFile(root, 's', root);
  const host = {file,policy,sessionId:'s',verify:()=>{}};
  expect(await executePlanCommand({...host,args:'fix tests'})).toEqual({message:'Enabled Plan mode.',prompt:'Plan the following task:\nfix tests'});
  expect(policy.isPlanning()).toBe(true);
  expect(policy.getSelectedMode()).toBe('auto');
  expect(policy.getAutoPolicies()).toEqual({acceptEdits:true});
  expect(policy.evaluate('file_write',{path:join(root,'source.ts')})).toBe('deny');
  expect((await executePlanCommand({...host,args:''})).message).toContain('No plan written');
  await file.write('Original plan',undefined,()=>{});
  expect((await executePlanCommand({...host,args:''})).message).toContain('Original plan');
  await executePlanCommand({...host,args:'open',editor:async staged=>{
   expect(staged).not.toBe(file.path);
   expect(file.read()?.content).toBe('Original plan');
   await writeFile(staged,'Edited plan');
  }});
  expect(file.read()?.content).toBe('Edited plan');
  expect(policy.isPlanning()).toBe(true);
  await expect(executePlanCommand({...host,args:'open',editor:async staged=>{
   await writeFile(staged,'Stale edit');
   await file.write('Concurrent update',file.read()?.digest,()=>{});
  }})).rejects.toThrow('Plan changed');
  expect(file.read()?.content).toBe('Concurrent update');
 } finally {await rm(root,{recursive:true,force:true});}
});
