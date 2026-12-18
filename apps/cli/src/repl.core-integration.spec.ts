import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  shared: vi.fn(async (options: any) => {
    options.onText?.('verified');
    return { text: 'verified', snapshot: { state: 'completed' } };
  }),
  legacy: vi.fn(),
  hook: vi.fn(async (_event: string, _input: Record<string, unknown>, _signal?: AbortSignal) => ({ blocked: false, reason: '' })),
}));
vi.mock('./llm/core-local-runtime.js', () => ({ runOceanCoreLocal: mocks.shared }));
vi.mock('./llm/chat.js', () => ({
  buildSystemPrompt: () => 'test system',
  TurnInterruptedError: class TurnInterruptedError extends Error {},
  runChatLoop: mocks.legacy,
  runChatLoopViaGateway: vi.fn(),
  normalizeApprovalHandler: (handler: unknown) => handler,
}));
vi.mock('./llm/model-router.js', () => ({
  createModelRouter: () => ({ getModel: () => ({}), listModels: () => [] }),
}));
vi.mock('./skills/loader.js', () => ({ discoverSkills: () => [] }));
vi.mock('./mcp/client.js', () => ({
  McpClientManager: class {
    async loadConfig() {}
    async connectAll() {}
    async disconnectAll() {}
  },
}));
vi.mock('./tools/index.js', () => ({ toAgentToolSet: async () => ({}), createAgentMcpHost: () => async () => ({ tools: {}, close: async () => {} }) }));
vi.mock('@ocean/local-tools/utils/permission-policy.js', () => ({
  PermissionPolicy: class {
    evaluate() { return 'allow'; }
    getPolicyVersion() { return 'v1'; }
  },
  defaultSessionPermissionGrants: {},
}));
vi.mock('./utils/lifecycle-hooks.js', async original => ({
  ...await original<typeof import('./utils/lifecycle-hooks.js')>(),
  LifecycleHooks: { load: () => ({ run: mocks.hook }) },
}));
vi.mock('./utils/session-store.js', () => ({
  SessionStore: class {
    async create(workspace: string) { return { id: 'session', workspace, messages: [] }; }
    async save(_id: string, workspace: string, messages: unknown[]) {
      return { id: 'session', workspace, messages };
    }
  },
}));

import { runRepl } from './repl.js';


describe('default local single-query entrypoint routes through shared Agent Core', () => {
 it('uses durable shared execution outside --print instead of the legacy chat loop', async () => {
  mocks.shared.mockClear();
  mocks.legacy.mockClear();
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('single-query exit stub'); });
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  try {
   await expect(runRepl({ userId: 'test-user', workspace: process.cwd(), singleQuery: 'hello' }))
    .rejects.toThrow('single-query exit stub');
   expect(mocks.shared).toHaveBeenCalledOnce();
   expect(mocks.legacy).not.toHaveBeenCalled();
   expect(mocks.shared.mock.calls[0][0]).toMatchObject({ sessionId: 'session', streaming: true });
  } finally {
   exit.mockRestore();
   stdout.mockRestore();
  }
 });
});

describe('real CLI print entrypoint routes through shared Agent Core', () => {
 it('does not dispatch Core or legacy model loop after a UserPromptSubmit block', async () => {
  mocks.shared.mockClear();
  mocks.legacy.mockClear();
  mocks.hook.mockClear();
  mocks.hook.mockResolvedValueOnce({ blocked: false, reason: '' });
  mocks.hook.mockResolvedValueOnce({ blocked: true, reason: 'submission blocked by hook' });
  await expect(runRepl({ userId: 'test-user', workspace: process.cwd(), singleQuery: 'blocked', print: 'json' }))
    .rejects.toThrow('submission blocked by hook');
  expect(mocks.hook.mock.calls.map(call => call[0])).toEqual(['SessionStart', 'UserPromptSubmit', 'SessionEnd']);
  expect(mocks.hook.mock.calls[1].slice(0, 2)).toEqual(['UserPromptSubmit', { prompt: 'blocked' }]);
  expect(mocks.shared).not.toHaveBeenCalled();
  expect(mocks.legacy).not.toHaveBeenCalled();
 });
 it('dispatches the main persisted print request through AgentExecutionEngine host path', async () => {
  mocks.shared.mockClear();
  mocks.legacy.mockClear();
  const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  try {
    await runRepl({ userId: 'test-user', workspace: process.cwd(), singleQuery: 'hello', print: 'json' });
    expect(mocks.shared).toHaveBeenCalledOnce();
    expect(mocks.legacy).not.toHaveBeenCalled();
    expect(mocks.shared.mock.calls[0][0]).toMatchObject({
      sessionId: 'session', streaming: true, systemPrompt: 'test system',
    });
  } finally {
    output.mockRestore();
  }
 });
});
