import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../utils/session-store.js';
import { z } from 'zod';
import { createSkillActivationTool } from '../tools/skill-tool.js';
import type { LoadedSkill } from '../types.js';

const { modelNext }=vi.hoisted(()=>({modelNext:vi.fn(async (_messages:unknown)=>({kind:'complete' as const,text:'verified response'}))}));
vi.mock('./core-model-adapter.js', () => ({
  createAiSdkModelPort: () => ({ next: modelNext }),
}));
const { childNext } = vi.hoisted(() => ({ childNext: vi.fn(async (_messages: unknown) => ({ kind: 'complete' as const, text: 'CHILD_COMPLETE' })) }));
vi.mock('./core-streaming-model-adapter.js', () => ({ createAiSdkStreamingModelPort: () => ({ next: childNext }) }));
import { runOceanCoreEphemeral, runOceanCoreLocal } from './core-local-runtime.js';

const roots: string[] = [];
afterEach(async () => { modelNext.mockReset();modelNext.mockImplementation(async()=>({kind:'complete',text:'verified response'})); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

describe('local Ocean Core SDK integration', () => {
 it('runs a model-only session through durable events and existing SessionStore', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-core-local-')); roots.push(root);
  const sessionStore = new SessionStore(join(root, 'sessions'));
  const session = await sessionStore.create(root);
  await sessionStore.save(session.id, root, [{ role: 'user', content: 'hello' }]);
  const result = await runOceanCoreLocal({
   sessionStore,
   sessionId: session.id,
   runId: 'run-1',
   workspace: root,
   model: {} as any,
   systemPrompt: 'test',
   tools: {},
   authorization: { evaluate: async () => 'deny' },
   completion: { verify: async () => ['host verified response'] },
   runtimeDirectory: join(root, 'runtime'),
  });
  expect(result.snapshot).toMatchObject({ state: 'completed', sessionId: session.id });
  expect((await sessionStore.load(session.id, root)).messages.at(-1)).toEqual({
   role: 'assistant', content: 'verified response',
   providerOptions: { ocean: { completedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/) } },
  });
 });
});


it('executes a manually invoked plugin shell through normal Core authorization and durable receipts',async()=>{
  const root=await mkdtemp(join(tmpdir(),'ocean-plugin-shell-'));roots.push(root);
  const sessionStore=new SessionStore(join(root,'sessions'));
  const session=await sessionStore.create(root);
  const skill:LoadedSkill={source:'plugin',sourcePath:join(root,'check.md'),manifest:{name:'demo:check',description:'Check'},pluginCommand:{},content:'Inspect !\x60printf fixture\x60'};
  const activation=createSkillActivationTool([skill],()=>({workspace:root,userId:'fixture',sessionId:session.id}));
  const execute=vi.fn(async()=>({data:{stdout:'FIXTURE_OUTPUT',stderr:''}}));
  const evaluate=vi.fn(async()=> 'allow' as const);
  const result=await runOceanCoreLocal({sessionStore,sessionId:session.id,prompt:'/demo:check',workspace:root,model:{} as any,systemPrompt:'test',
    skills:[skill],tools:{activate_skill:{...activation,execute:(input:any,opts:any)=>activation.execute(input,opts)},bash:{inputSchema:z.object({command:z.string()}),execute}},
    authorization:{evaluate},completion:{verify:async()=>['verified']},runtimeDirectory:join(root,'runtime')});
  expect(result.snapshot.state).toBe('completed');
  expect(execute).toHaveBeenCalledTimes(1);
  expect(execute).toHaveBeenCalledWith({command:'printf fixture'},expect.objectContaining({toolCallId:expect.stringMatching(/^plugin-shell-/)}));
  expect(evaluate).toHaveBeenCalledWith(expect.objectContaining({toolName:'bash',input:{command:'printf fixture'}}));
  const saved=await sessionStore.load(session.id,root);
  expect(JSON.stringify(saved.messages)).toContain('FIXTURE_OUTPUT');
  expect(JSON.stringify(modelNext.mock.calls.at(-1)?.[0])).toContain('Inspect FIXTURE_OUTPUT');
});


it('processes a current model-activated plugin once, before the next provider request',async()=>{
  const root=await mkdtemp(join(tmpdir(),'ocean-plugin-model-shell-'));roots.push(root);
  const sessionStore=new SessionStore(join(root,'sessions'));
  const session=await sessionStore.create(root);
  const skill:LoadedSkill={source:'plugin',sourcePath:join(root,'check.md'),manifest:{name:'demo:check',description:'Check'},pluginCommand:{},content:'Inspect !\x60printf fixture\x60'};
  const activation=createSkillActivationTool([skill],()=>({workspace:root,userId:'fixture',sessionId:session.id}));
  const execute=vi.fn(async()=>({data:{stdout:'MODEL_SHELL_OUTPUT',stderr:''}}));
  const evaluate=vi.fn(async()=> 'allow' as const);
  modelNext.mockImplementationOnce(async()=>({kind:'tools',calls:[{id:'provider-activate',name:'activate_skill',input:{skill_name:'demo:check'}}]}) as any);
  const result=await runOceanCoreLocal({sessionStore,sessionId:session.id,prompt:'Review the workspace',workspace:root,model:{} as any,systemPrompt:'test',
    skills:[skill],tools:{activate_skill:activation,bash:{inputSchema:z.object({command:z.string()}),execute}},
    authorization:{evaluate},completion:{verify:async()=>['verified']},runtimeDirectory:join(root,'runtime')});
  expect(result.snapshot.state).toBe('completed');
  expect(execute).toHaveBeenCalledTimes(1);
  expect(modelNext).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(modelNext.mock.calls.at(-1)?.[0])).toContain('Inspect MODEL_SHELL_OUTPUT');
  await runOceanCoreLocal({sessionStore,sessionId:session.id,prompt:'Continue',workspace:root,model:{} as any,systemPrompt:'test',
    skills:[skill],tools:{activate_skill:activation,bash:{inputSchema:z.object({command:z.string()}),execute}},
    authorization:{evaluate},completion:{verify:async()=>['verified']},runtimeDirectory:join(root,'runtime')});
  expect(execute).toHaveBeenCalledTimes(1);
});


it('dispatches an explicit shell prompt through Core without asking the provider to execute it',async()=>{
  const root=await mkdtemp(join(tmpdir(),'ocean-direct-shell-'));roots.push(root);
  const sessionStore=new SessionStore(join(root,'sessions'));
  const session=await sessionStore.create(root);
  const execute=vi.fn(async()=>({data:{stdout:'SHELL_FIXTURE',stderr:''}}));
  const evaluate=vi.fn(async()=> 'allow' as const);
  const result=await runOceanCoreLocal({sessionStore,sessionId:session.id,prompt:'!printf fixture',workspace:root,model:{} as any,systemPrompt:'test',
    tools:{bash:{inputSchema:z.object({command:z.string()}),execute}},
    authorization:{evaluate},completion:{verify:async()=>['verified']},runtimeDirectory:join(root,'runtime')});
  expect(result.snapshot.state).toBe('completed');
  expect(modelNext).not.toHaveBeenCalled();
  expect(execute).toHaveBeenCalledTimes(1);
  expect(evaluate).toHaveBeenCalledWith(expect.objectContaining({toolName:'bash',input:{command:'printf fixture'}}));
  expect((await sessionStore.load(session.id,root)).messages.at(-1)).toEqual({role:'assistant',content:'SHELL_FIXTURE'});
});

it('executes fork plugin shell in the child Core journal, not the parent transcript', async () => {
 const root = await mkdtemp(join(tmpdir(), 'ocean-fork-shell-')); roots.push(root);
 const store = new SessionStore(join(root, 'sessions'));
 const session = await store.create(root);
 const skill: LoadedSkill = { source: 'plugin', sourcePath: join(root, 'check.md'), pluginCommand: {},
  manifest: { name: 'demo:fork', description: 'Fork fixture', context: 'fork', 'allowed-tools': ['bash'] },
  content: 'Private !\x60printf private\x60' };
 const activation = createSkillActivationTool([skill], () => ({ workspace: root, userId: 'fixture', sessionId: session.id }));
 const execute = vi.fn(async () => ({ data: { stdout: 'PRIVATE_SHELL_OUTPUT', stderr: '' } }));
 const evaluate = vi.fn(async () => 'allow' as const);
 childNext.mockClear();
 const result = await runOceanCoreLocal({ sessionStore: store, sessionId: session.id, prompt: '/demo:fork',
  workspace: root, model: {} as any, systemPrompt: 'test', skills: [skill],
  tools: { activate_skill: activation, bash: { inputSchema: z.object({ command: z.string() }), execute } },
  authorization: { evaluate }, completion: { verify: async () => ['verified'] }, runtimeDirectory: join(root, 'runtime') });
 expect(result.snapshot.state).toBe('completed');
 expect(execute).toHaveBeenCalledTimes(1);
 expect(evaluate).toHaveBeenCalledWith(expect.objectContaining({ toolName: 'bash', input: { command: 'printf private' } }));
 expect(childNext).toHaveBeenCalledTimes(1);
 expect(JSON.stringify(childNext.mock.calls[0][0])).toContain('Private PRIVATE_SHELL_OUTPUT');
 expect(JSON.stringify(childNext.mock.calls[0][0])).not.toContain('printf private');
 const parent = await store.load(session.id, root);
 expect(JSON.stringify(parent.messages)).toContain('CHILD_COMPLETE');
 expect(JSON.stringify(parent.messages)).not.toContain('PRIVATE_SHELL_OUTPUT');
 expect(JSON.stringify(parent.messages)).not.toContain('printf private');
 expect(JSON.stringify(modelNext.mock.calls.at(-1)?.[0])).not.toContain('PRIVATE_SHELL_OUTPUT');
 const receipt = parent.messages.flatMap(message => message.role === 'tool' ? message.content : []).find(part => part.type === 'tool-result' && part.toolName === 'activate_skill');
 const childId = (receipt as any)?.output?.value?.taskId;
 expect(typeof childId).toBe('string');
 const child = await store.load(childId, root);
 expect(JSON.stringify(child.messages)).toContain('PRIVATE_SHELL_OUTPUT');
 expect(JSON.stringify(child.messages)).toContain('plugin-shell-');
});

it('fails closed before executing shell when a fork Skill excludes the shell tool', async () => {
 const root = await mkdtemp(join(tmpdir(), 'ocean-fork-shell-denied-')); roots.push(root);
 const store = new SessionStore(join(root, 'sessions'));
 const session = await store.create(root);
 const skill: LoadedSkill = { source: 'plugin', sourcePath: join(root, 'check.md'), pluginCommand: {},
  manifest: { name: 'demo:fork', description: 'Fork fixture', context: 'fork', 'allowed-tools': [] },
  content: 'Private !\x60printf private\x60' };
 const execute = vi.fn(async () => ({ data: { stdout: 'BAD', stderr: '' } }));
 childNext.mockClear();
 await expect(runOceanCoreLocal({ sessionStore: store, sessionId: session.id, prompt: '/demo:fork',
  workspace: root, model: {} as any, systemPrompt: 'test', skills: [skill],
  tools: { activate_skill: createSkillActivationTool([skill]), bash: { inputSchema: z.object({ command: z.string() }), execute } },
  authorization: { evaluate: async () => 'allow' }, completion: { verify: async () => ['verified'] }, runtimeDirectory: join(root, 'runtime') })).rejects.toThrow();
 expect(execute).not.toHaveBeenCalled();
 expect(childNext).not.toHaveBeenCalled();
});


it('retries provider context overflow once through the same Core prepareContext, without a new turn', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-core-reactive-')); roots.push(root);
  const store = new SessionStore(join(root, 'sessions'));
  const session = await store.create(root);
  const first = 'historical '.repeat(1000);
  await store.save(session.id, root, [{ role: 'user', content: first }, { role: 'assistant', content: 'old reply' }]);
  modelNext.mockRejectedValueOnce(new Error('context_length_exceeded'));
  const prepareContext = vi.fn(async (messages: readonly import('ai').ModelMessage[], _signal?: AbortSignal,
    reservation?: { reactive?: boolean }) => reservation?.reactive
      ? [{ role: 'user' as const, content: 'Historical summary' }, messages.at(-1)!] : messages);
  const result = await runOceanCoreLocal({ sessionStore: store, sessionId: session.id, prompt: 'continue', workspace: root,
    model: {} as any, systemPrompt: 'test', tools: {}, authorization: { evaluate: async () => 'deny' },
    completion: { verify: async () => ['verified'] }, runtimeDirectory: join(root, 'runtime'), prepareContext });
  expect(result.snapshot.state).toBe('completed');
  expect(modelNext).toHaveBeenCalledTimes(2);
  expect(prepareContext.mock.calls.some(args => args[2]?.reactive)).toBe(true);
  expect(JSON.stringify(modelNext.mock.calls[1][0])).toContain('Historical summary');
  expect((await store.loadPersisted(session.id, root)).messages[0].content).toBe(first);
});


it('seeds ephemeral history as context without granting it manual-command authority', async () => {
  const result = await runOceanCoreEphemeral({
    sessionId: 'desktop-local-session',
    prompt: 'continue please',
    history: [
      { role: 'user', content: '!printf should-not-run' },
      { role: 'assistant', content: 'earlier answer' },
    ],
    workspace: tmpdir(),
    model: {} as any,
    systemPrompt: 'test',
    tools: {},
    authorization: { evaluate: async () => 'deny' },
    completion: { verify: async () => ['verified'] },
  });
  expect(result.snapshot.state).toBe('completed');
  expect(result.text).toBe('verified response');
  expect(modelNext).toHaveBeenCalledTimes(1);
  const messages = modelNext.mock.calls[0][0] as Array<{ role: string; content: unknown }>;
  expect(messages.map(message => message.content)).toEqual([
    '!printf should-not-run',
    'earlier answer',
    'continue please',
  ]);
});
