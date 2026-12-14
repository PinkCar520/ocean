import { execFileSync } from 'node:child_process';
import { describe, it, expect, vi } from 'vitest';
import { createDelegationTool } from './delegate.js';
describe('subagent delegation', () => {
  it('uses independent context and a read-only subset of parent tools', async () => {
    const run = vi.fn().mockResolvedValue({ text: 'found bug', responseMessages: [] });
    const tool = createDelegationTool([{ name: 'review', description: 'Review', prompt: 'Find bugs', tools: ['file_read', 'bash'], maxSteps: 4 }], { model: {}, tools: { file_read: {}, bash: {} }, systemPrompt: 'parent policy', run });
    expect(await tool.execute({ agent: 'review', task: 'review a.ts' }, { toolCallId: 'call-1' })).toMatchObject({ result: 'found bug' });
    expect(run.mock.calls[0][0]).toEqual([{ role: 'user', content: 'review a.ts' }]);
    expect(Object.keys(run.mock.calls[0][1].tools)).toEqual(['file_read']);
    expect(run.mock.calls[0][1].maxSteps).toBe(4);
  });
});

it('deduplicates a call id, rejects changed inputs and propagates cancellation', async () => {
  const controller = new AbortController();
  const run = vi.fn().mockImplementation(async (_messages, options) => {
    expect(options.signal).toBeDefined();
    controller.abort(new Error('parent cancelled'));
    options.signal.throwIfAborted();
  });
  const tool = createDelegationTool([{ name: 'review', description: 'Review', prompt: '', tools: [], maxSteps: 1 }], { model: {}, tools: {}, systemPrompt: '', signal: controller.signal, run });
  await expect(tool.execute({ agent: 'review', task: 'review' }, { toolCallId: 'a' })).rejects.toThrow('parent cancelled');
  expect(run).toHaveBeenCalledOnce();
});

it('returns the same completed result for duplicate delivery and denies nested tools', async () => {
  const run = vi.fn().mockResolvedValue({ text: 'result' });
  const tool = createDelegationTool([{ name: 'review', description: '', prompt: '', tools: ['delegate_task', 'file_write'], maxSteps: 1 }], { model: {}, tools: { delegate_task: {}, file_write: {} }, systemPrompt: '', run });
  const input = { agent: 'review', task: 'review' };
  expect(await tool.execute(input, { toolCallId: 'same' })).toEqual(await tool.execute(input, { toolCallId: 'same' }));
  expect(run).toHaveBeenCalledOnce();
  expect(run.mock.calls[0][1].tools).toEqual({});
  await expect(tool.execute({ ...input, task: 'different' }, { toolCallId: 'same' })).rejects.toThrow('different input');
});

it('reuses persisted parent tool results without running the child again', async () => {
  const run = vi.fn();
  const tool = createDelegationTool([], { model: {}, tools: {}, systemPrompt: '', run, history: [{ role: 'tool', content: [{ type: 'tool-result', toolName: 'delegate_task', toolCallId: 'done', output: { type: 'json', value: { taskId: 'done', result: 'persisted' } } }] }] });
  expect(await tool.execute({ agent: 'review', task: 'review' }, { toolCallId: 'done' })).toEqual({ taskId: 'done', result: 'persisted' });
  expect(run).not.toHaveBeenCalled();
});

import { mkdtemp, mkdir, readFile, writeFile, rm, realpath, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSubagents } from './delegate.js';
import { getAgentMemoryDir, getAgentMemoryEntrypoint, loadAgentMemoryPrompt } from './agentMemory.js';
import { toAgentToolSet } from '../tools/index.js';
it('loads user/project markdown definitions with project precedence and bounded turns', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-agents-'));
  try {
    for (const base of ['home', 'project']) {
      const dir = join(root, base, '.ocean/agents');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'review.md'), `---\nname: review\ndescription: Review source\ntools: file_read, bash\nmaxTurns: 2\n---\n${base}`);
    }
    const definitions = loadSubagents(join(root, 'project'), join(root, 'home'));
    expect(definitions).toHaveLength(1);
    expect(definitions[0]).toMatchObject({ prompt: 'project', maxSteps: 2 });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('loads reference YAML agent tool arrays and enforces disallowedTools before child model invocation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-agent-yaml-'));
  try {
    const workspace = join(root, 'project');
    const home = join(root, 'home');
    const dir = join(workspace, '.ocean', 'agents');
    await mkdir(dir, { recursive: true }); await mkdir(home);
    await writeFile(join(dir, 'review.md'), ['---', 'name: review', 'description: |', '  Review source', '  and tests', 'tools: [Read, Grep, Bash]', 'disallowedTools: [Grep]', 'maxTurns: 2', '---', 'Review'].join('\n'));
    await writeFile(join(dir, 'empty.md'), ['---', 'name: empty', 'description: Empty', 'tools: []', '---', 'No tools'].join('\n'));
    await writeFile(join(dir, 'invalid.md'), ['---', 'name: invalid', 'description: Invalid', 'disallowedTools: { Read: true }', '---', 'Invalid'].join('\n'));
    const definitions = loadSubagents(workspace, home);
    expect(definitions.map(item => item.name).sort()).toEqual(['empty', 'review']);
    expect(definitions.find(item => item.name === 'review')).toMatchObject({ description: 'Review source\nand tests', tools: ['file_read', 'grep', 'Bash'], disallowedTools: ['grep'] });
    const run = vi.fn().mockResolvedValue({ text: 'done' });
    const tool = createDelegationTool(definitions, { model: {}, tools: { file_read: {}, grep: {}, bash: {}, delegate_task: {} }, systemPrompt: 'parent', run });
    await tool.execute({ agent: 'review', task: 'review' }, { toolCallId: 'review' });
    expect(Object.keys(run.mock.calls[0][1].tools)).toEqual(['file_read']);
    await tool.execute({ agent: 'empty', task: 'review' }, { toolCallId: 'empty' });
    expect(run.mock.calls[1][1].tools).toEqual({});
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('bounds total child invocations and concurrent execution', async () => {
  let finish!: (value: any) => void;
  const run = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; })).mockResolvedValue({ text: 'done' });
  const tool = createDelegationTool([{ name: 'review', description: '', prompt: '', tools: [], maxSteps: 1 }], { model: {}, tools: {}, systemPrompt: '', run });
  const input = { agent: 'review', task: 'review' };
  const first = tool.execute(input, { toolCallId: '1' });
  await expect(tool.execute(input, { toolCallId: '2' })).rejects.toThrow('concurrency');
  finish({ text: 'done' });
  await first;
  for (const id of ['2', '3', '4']) await tool.execute(input, { toolCallId: id });
  await expect(tool.execute(input, { toolCallId: '5' })).rejects.toThrow('budget');
  expect(run).toHaveBeenCalledTimes(4);
});

import { SessionStore } from '../utils/session-store.js';
it('persists child identity and returns completed results after recreating the delegation tool', async () => {
 const root = await mkdtemp(join(tmpdir(), 'ocean-child-'));
 try {
  const store = new SessionStore(root); const session = await store.create(root);
  const run = vi.fn().mockResolvedValue({ text: 'done' });
  const definition = [{ name: 'review', description: '', prompt: '', tools: [], maxSteps: 1 }];
  const parent = { model: {}, tools: {}, systemPrompt: '', run, persistence: { store, sessionId: session.id, workspace: root } };
  const input = { agent: 'review', task: 'inspect' };
  await createDelegationTool(definition, parent).execute(input, { toolCallId: 'child' });
  await createDelegationTool(definition, parent).execute(input, { toolCallId: 'child' });
  expect(run).toHaveBeenCalledOnce();
  const children = (await store.list(root)).filter(s => s.subagent);
  expect(children).toHaveLength(1);
  expect(children[0].subagent).toMatchObject({ parentSessionId: session.id, status: 'succeeded', toolCallId: 'child' });
 } finally { await rm(root, { recursive: true, force: true }); }
});


it.skipIf(process.platform === 'win32')('does not restart a persisted child after its process is killed', async () => {
 const root = await mkdtemp(join(tmpdir(), 'ocean-delegate-crash-'));
 try {
  const store = new SessionStore(root);
  const parent = await store.create(root);
  await store.save(parent.id, root, [{ role: 'user', content: 'inspect the fixture' }]);
  const child = `
    import { createDelegationTool } from './src/subagents/delegate.ts';
    import { SessionStore } from './src/utils/session-store.ts';
    import { appendFileSync, closeSync, fsyncSync, openSync } from 'node:fs';
    import { join } from 'node:path';
    const [root, sessionId, mode] = process.argv.slice(1);
    const tool = createDelegationTool([
      { name: 'review', description: 'Review', prompt: '', tools: ['file_read'], maxSteps: 1 },
    ], {
      model: {}, tools: { file_read: {} }, systemPrompt: '',
      persistence: { store: new SessionStore(root), sessionId, workspace: root },
      run: async () => {
        const fd = openSync(join(root, 'child-starts'), 'a');
        try { appendFileSync(fd, 'started\\n'); fsyncSync(fd); } finally { closeSync(fd); }
        if (mode === 'crash') process.kill(process.pid, 'SIGKILL');
        return { text: 'unexpected restart' };
      },
    });
    try {
      await tool.execute({ agent: 'review', task: 'inspect the fixture' }, { toolCallId: 'child-crash' });
      throw new Error('Child unexpectedly completed');
    } catch (error) {
      if (mode === 'crash' || !String(error).includes('automatic replay prohibited')) throw error;
      process.stdout.write('refused replay');
    }
  `;
  const run = (mode: string) => execFileSync(process.execPath, [
   '--import', 'tsx', '--input-type=module', '-e', child, root, parent.id, mode,
  ], { encoding: 'utf8', stdio: 'pipe', timeout: 8000 });
  expect(() => run('crash')).toThrow(expect.objectContaining({ signal: 'SIGKILL' }));
  const children = (await store.list(root)).filter(session => session.subagent);
  expect(children).toHaveLength(1);
  expect(children[0].subagent).toMatchObject({
   parentSessionId: parent.id, toolCallId: 'child-crash', agent: 'review',
  });
  const reopened = new SessionStore(root);
  expect((await reopened.load(children[0].id, root)).subagent?.status).toBe('unknown');
  expect(run('resume')).toBe('refused replay');
  expect(await readFile(join(root, 'child-starts'), 'utf8')).toBe('started\n');
  expect((await reopened.loadPersisted(parent.id, root)).messages).toEqual([{ role: 'user', content: 'inspect the fixture' }]);
 } finally { await rm(root, { recursive: true, force: true }); }
}, 20000);


it('loads opt-in agent memory through the real CLI read policy without adding child write tools', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ocean-agent-memory-')));
  try {
    const workspace = join(root, 'project');
    const home = join(root, 'home');
    await mkdir(home);
    await mkdir(join(workspace, '.ocean', 'agents'), { recursive: true });
    const definitionPath = join(workspace, '.ocean', 'agents', 'review.md');
    const definition = '---\nname: review\ndescription: Review source\ntools: file_read,file_write,bash\nmemory: project\n---\nReview source.';
    await writeFile(definitionPath, definition);
    const dir = getAgentMemoryDir('review', 'project', workspace, home);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const file = getAgentMemoryEntrypoint('review', 'project', workspace, home);
    await writeFile(file, 'Remember the shared test convention.', { mode: 0o600 });
    const defs = loadSubagents(workspace, home);
    expect(defs).toMatchObject([{ name: 'review', memory: 'project', source: 'project' }]);
    const tools = await toAgentToolSet({ cwd: workspace, userId: 'tester', sessionId: 'agent-memory' });
    const run = vi.fn().mockResolvedValue({ text: 'done', responseMessages: [] });
    const parent = { model: {}, tools, systemPrompt: 'parent policy', run };
    const input = { agent: 'review', task: 'review a.ts' };
    const invoke = async (id: string) => createDelegationTool(defs, parent).execute(input, { toolCallId: id });
    await invoke('first');
    expect(run.mock.calls[0][0]).toEqual([
      { role: 'user', content: expect.stringContaining('Remember the shared test convention.') },
      { role: 'user', content: 'review a.ts' },
    ]);
    expect(Object.keys(run.mock.calls[0][1].tools)).toEqual(['file_read']);
    const settings = join(workspace, '.ocean', 'settings.json');
    await writeFile(settings, JSON.stringify({ deny: ['Read'] }));
    await invoke('deny');
    expect(run.mock.calls[1][0]).toEqual([{ role: 'user', content: 'review a.ts' }]);
    await writeFile(settings, JSON.stringify({ ask: ['Read'] }));
    await invoke('ask');
    expect(run.mock.calls[2][0]).toEqual([{ role: 'user', content: 'review a.ts' }]);
    await writeFile(settings, JSON.stringify({ mode: 'auto', autoPolicies: { dontAsk: true } }));
    await invoke('restricted');
    expect(run.mock.calls[3][0]).toEqual([{ role: 'user', content: 'review a.ts' }]);
    await writeFile(settings, '{}');
    // A project definition cannot opt into an unrelated user agent's memory.
    await writeFile(definitionPath, definition.replace('memory: project', 'memory: user'));
    expect(loadSubagents(workspace, home)[0].memory).toBeUndefined();
    if (process.platform !== 'win32') {
      await rm(file);
      const outside = join(root, 'unrelated.md');
      await writeFile(outside, 'must not be recalled');
      await symlink(outside, file);
      await invoke('symlink');
      expect(run.mock.calls[4][0]).toEqual([{ role: 'user', content: 'review a.ts' }]);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('resolves three agent memory scopes and rejects forged or unsafe identities', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ocean-agent-memory-scopes-')));
  try {
    const home = join(root, 'home');
    const workspace = join(root, 'project');
    await mkdir(home); await mkdir(workspace);
    expect(getAgentMemoryEntrypoint('review', 'user', workspace, home)).toBe(join(home, '.ocean', 'agent-memory', 'review', 'MEMORY.md'));
    expect(getAgentMemoryEntrypoint('review', 'project', workspace, home)).toBe(join(workspace, '.ocean', 'agent-memory', 'review', 'MEMORY.md'));
    expect(getAgentMemoryEntrypoint('review', 'local', workspace, home)).toBe(join(workspace, '.ocean', 'agent-memory-local', 'review', 'MEMORY.md'));
    expect(() => getAgentMemoryDir('../review', 'user', workspace, home)).toThrow();
    const authorize = vi.fn().mockReturnValue(true);
    expect(loadAgentMemoryPrompt({ name: 'review', scope: 'user', source: 'project' }, workspace, authorize, home)).toBeUndefined();
    expect(loadAgentMemoryPrompt({ name: 'review', scope: 'user', source: 'plugin' }, workspace, authorize, home)).toBeUndefined();
    expect(authorize).not.toHaveBeenCalled();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('passes only parent Skill-restricted tools to the child and does not read memory around mandatory approval', async () => {
  const run = vi.fn().mockResolvedValue({ text: 'done' });
  const readAgentMemory = vi.fn(async () => 'private memory');
  const inheritedSkills = [{ id: 'restricted', source: 'project' as const, revision: 'a'.repeat(64),
    allowedTools: ['file_read'], requiresApproval: ['file_read'] }];
  const tool = createDelegationTool([{ name: 'review', description: 'Review', prompt: '', tools: ['file_read', 'grep'],
    maxSteps: 2, memory: 'project', source: 'project' }], {
    model: {}, tools: { file_read: { readAgentMemory }, grep: {} }, systemPrompt: 'parent',
    inheritSkills: async () => inheritedSkills, run,
  });
  await tool.execute({ agent: 'review', task: 'review' }, { toolCallId: 'restricted-child' });
  expect(Object.keys(run.mock.calls[0][1].tools)).toEqual(['file_read']);
  expect(run.mock.calls[0][1].inheritedSkills).toEqual(inheritedSkills);
  expect(readAgentMemory).not.toHaveBeenCalled();
});

it('preloads declared Skills from the Host catalog before execution and intersects restrictions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-agent-skill-preload-'));
  try {
    const dir = join(root, '.ocean', 'agents');
    const home = join(root, 'home');
    await mkdir(dir, { recursive: true }); await mkdir(home);
    await writeFile(join(dir, 'review.md'), ['---', 'name: review', 'description: Review', 'tools: [Read, Grep, Glob]', 'skills: [review-skill, shared]', '---', 'Review'].join('\n'));
    const definitions = loadSubagents(root, home);
    expect(definitions[0].skills).toEqual(['review-skill', 'shared']);
    const run = vi.fn().mockResolvedValue({ text: 'done' });
    const readAgentMemory = vi.fn(async () => 'private');
    const tool = createDelegationTool([{ ...definitions[0], memory: 'project' }], {
      model: {}, systemPrompt: 'parent', tools: { file_read: { readAgentMemory }, grep: {}, glob: {}, bash: {} }, run,
      skills: [
        { manifest: { name: 'review-skill', description: 'Review', 'allowed-tools': ['file_read', 'glob'], 'requires-approval': ['file_read'] }, content: 'REVIEW_GUIDANCE', sourcePath: '/review', source: 'project' },
        { manifest: { name: 'plugin:shared', description: 'Shared', 'allowed-tools': ['file_read', 'grep'] }, content: 'SHARED_GUIDANCE', sourcePath: '/shared', source: 'plugin' },
      ],
      authorizeSkillPreload: async () => true,
      inheritSkills: async () => [{ id: 'review-skill', source: 'project', revision: 'a'.repeat(64), allowedTools: ['file_read', 'grep'], requiresApproval: ['grep'] }],
    });
    await tool.execute({ agent: 'review', task: 'Inspect' }, { toolCallId: 'preload' });
    expect(run.mock.calls[0][0].map((message: any) => message.content)).toEqual(['Preloaded Skill: review-skill\nREVIEW_GUIDANCE', 'Preloaded Skill: plugin:shared\nSHARED_GUIDANCE', 'Inspect']);
    expect(Object.keys(run.mock.calls[0][1].tools)).toEqual(['file_read']);
    expect(run.mock.calls[0][1].inheritedSkills).toMatchObject([
      { id: 'review-skill', allowedTools: ['file_read'], requiresApproval: ['grep', 'file_read'] },
      { id: 'plugin:shared', source: 'plugin', allowedTools: ['file_read', 'grep'] },
    ]);
    expect(readAgentMemory).not.toHaveBeenCalled();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each(['missing', 'ambiguous', 'manual', 'conditional'] as const)('rejects %s preload without starting a child model', async kind => {
  const run = vi.fn();
  const skills = [
    { manifest: { name: 'p:ambiguous', description: 'P' }, sourcePath: '/p', content: 'P', source: 'plugin' as const },
    { manifest: { name: 'q:ambiguous', description: 'Q' }, sourcePath: '/q', content: 'Q', source: 'plugin' as const },
    { manifest: { name: 'manual', description: 'Manual', 'disable-model-invocation': true }, sourcePath: '/manual', content: 'M' },
    { manifest: { name: 'conditional', description: 'Conditional', paths: ['src'] }, sourcePath: '/conditional', content: 'C' },
  ];
  const tool = createDelegationTool([{ name: 'review', description: 'Review', prompt: '', tools: ['*'], skills: [kind], maxSteps: 1 }], {
    model: {}, systemPrompt: '', tools: { file_read: {} }, skills, run,
  });
  await expect(tool.execute({ agent: 'review', task: 'Inspect' }, { toolCallId: kind })).rejects.toThrow(/subagent Skill|Subagent Skill/);
  expect(run).not.toHaveBeenCalled();
});


it('does not preload a Skill when the live Host activation decision is not allow', async () => {
  const run = vi.fn();
  const authorizeSkillPreload = vi.fn(async () => false);
  const tool = createDelegationTool([{ name: 'review', description: 'Review', prompt: '', tools: ['*'], skills: ['review'], maxSteps: 1 }], {
    model: {}, systemPrompt: '', tools: { file_read: {} }, run, authorizeSkillPreload,
    skills: [{ manifest: { name: 'review', description: 'Review' }, sourcePath: '/review', content: 'private guidance' }],
  });
  await expect(tool.execute({ agent: 'review', task: 'Inspect' }, { toolCallId: 'denied-preload' })).rejects.toThrow('Host authorization');
  expect(authorizeSkillPreload).toHaveBeenCalledWith('review');
  expect(run).not.toHaveBeenCalled();
});

it('loads named agent MCP references and exposes only selected Host adapters through child scope', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-agent-mcp-'));
  try {
    const dir = join(root, '.ocean', 'agents');
    const home = join(root, 'home');
    await mkdir(dir, { recursive: true }); await mkdir(home);
    await writeFile(join(dir, 'review.md'), ['---', 'name: review', 'description: Review',
      'mcpServers: [docs]', 'tools: ["*"]', 'disallowedTools: [mcp__docs__hidden]',
      '---', 'Review'].join('\n'));
    await writeFile(join(dir, 'inline.md'), ['---', 'name: inline', 'description: Unsafe inline',
      'mcpServers: [{unsafe: {args: []}}]', '---', 'Do not run'].join('\n'));
    const definitions = loadSubagents(root, home);
    expect(definitions).toHaveLength(1);
    expect(definitions[0].mcpServers).toEqual(['docs']);
    const run = vi.fn().mockResolvedValue({ text: 'done' });
    const docs = { permissionServer: 'docs', execute: vi.fn() };
    const tool = createDelegationTool(definitions, {
      model: {}, systemPrompt: 'parent', run,
      tools: { file_read: {}, mcp__docs__read: docs, mcp__docs__hidden: { permissionServer: 'docs' },
        mcp__other__read: { permissionServer: 'other' }, mcp__docs__forged: { permissionServer: 'other' },
        mcp__docs__unbound: {}, bash: {}, delegate_task: {} },
      inheritSkills: async () => [{ id: 'limit', source: 'project', revision: 'a'.repeat(64),
        allowedTools: ['mcp__docs__read', 'mcp__other__read', 'mcp__docs__hidden', 'mcp__docs__forged', 'mcp__docs__unbound'] }],
    });
    await tool.execute({ agent: 'review', task: 'Inspect' }, { toolCallId: 'named-mcp' });
    expect(run.mock.calls[0][1].tools).toEqual({ mcp__docs__read: docs });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('loads inline MCP config, rejects an absent Host, isolates same-name connections and cleans up on success and failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-inline-agent-mcp-'));
  try {
    const dir = join(root, '.ocean', 'agents');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'inline.md'), ['---', 'name: inline', 'description: Inline', 'mcpServers: [{docs: {command: node, args: [server.js]}}]', 'tools: ["*"]', '---', 'Inspect'].join('\n'));
    const [definition] = loadSubagents(root, join(root, 'home'));
    expect(definition.inlineMcpServers).toMatchObject([{ id: 'docs', command: 'node', args: ['server.js'] }]);
    const old = { permissionServer: 'docs', execute: vi.fn() };
    const fresh = { permissionServer: 'docs', execute: vi.fn() };
    const run = vi.fn().mockResolvedValue({ text: 'done' });
    const parent = { model: {}, systemPrompt: '', tools: { mcp__docs__old: old, mcp__docs__read: old, file_read: {} }, run };
    await expect(createDelegationTool([definition], parent).execute({ agent: 'inline', task: 'Read' }, { toolCallId: 'blocked' })).rejects.toThrow('authorized Host');
    expect(run).not.toHaveBeenCalled();
    const close = vi.fn(async () => {});
    const openInlineMcp = vi.fn(async () => ({ tools: { mcp__docs__read: fresh }, close }));
    const tool = createDelegationTool([definition], { ...parent, openInlineMcp });
    await tool.execute({ agent: 'inline', task: 'Read' }, { toolCallId: 'ok' });
    expect(run.mock.calls[0][1].tools).toEqual({ mcp__docs__read: fresh, file_read: {} });
    expect(close).toHaveBeenCalledOnce();
    run.mockRejectedValueOnce(Error('child failed'));
    await expect(tool.execute({ agent: 'inline', task: 'Read' }, { toolCallId: 'failed' })).rejects.toThrow('child failed');
    expect(close).toHaveBeenCalledTimes(2);
    expect(old.execute).not.toHaveBeenCalled();
  } finally { await rm(root, { recursive: true, force: true }); }
});
