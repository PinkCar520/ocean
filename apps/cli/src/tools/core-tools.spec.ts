import { mkdir, mkdtemp, readFile, realpath, rm, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFileReadTool, createFileEditTool, createFileWriteTool, createFilePatchTool } from '@ocean/local-tools/tools/core-tools.js';
import { createReadFileStateScope } from '@ocean/local-tools/utils/fileStateScope.js';
import { toAgentToolSet } from './index.js';
import { createCliToolAuthorization } from './core-tool-authorization.js';
import { ensureScratchpadDir, releaseScratchpadDir } from '../utils/permissions/scratchpad.js';
import { createOpenAI } from '@ai-sdk/openai';
import { generateText, stepCountIs, wrapLanguageModel } from 'ai';
import { chatImageMiddleware, getFileReadIgnorePatterns, normalizePatternsToPath, normalizeRules, generateSuggestions, createReadRuleSuggestion, parseSessionPermissionUpdate, applyPermissionUpdates } from '@ocean/core';
import { applyApprovalGate } from '../llm/chat.js';
import { SessionStore } from '../utils/session-store.js';
import { PermissionPolicy } from '@ocean/local-tools/utils/permission-policy.js';

describe('CLI file_read tool', () => {
  let tempRoot = '';

  afterEach(async () => {
    if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
    tempRoot = '';
  });

  async function createWorkspace(): Promise<string> {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ocean-file-read-'));
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace);
    return workspace;
  }

  it('shares observed file state across Read, Edit, Write and Patch without crossing sessions', async () => {
    const workspace = await createWorkspace();
    const file = path.join(workspace, 'observed.txt');
    const context = { cwd: workspace, userId: 'tester', sessionId: 'state-test' };
    const scope = createReadFileStateScope();
    const read = createFileReadTool(undefined, false, scope);
    const edit = createFileEditTool(scope);
    const write = createFileWriteTool(scope);
    const patch = createFilePatchTool(scope);
    await writeFile(file, 'before');
    await utimes(file, 1000, 1000);
    await expect(read.execute({ path: file }, context)).resolves.toMatchObject({ data: { content: 'before' } });
    await writeFile(file, 'before changed');
    await utimes(file, 2000, 2000);
    const error = expect.stringContaining('modified since read');
    await expect(edit.execute({ path: file, old_string: 'before', new_string: 'after' }, context)).resolves.toMatchObject({ error });
    await expect(write.execute({ path: file, content: 'after' }, context)).resolves.toMatchObject({ error });
    await expect(patch.execute({ path: file, edits: [{ old_string: 'before', new_string: 'after' }] }, context)).resolves.toMatchObject({ error });
    expect(await readFile(file, 'utf8')).toBe('before changed');
    const other = { ...context, sessionId: 'another-session' };
    expect(scope(other).size).toBe(0);
    expect(scope(context).size).toBe(0);
  });

  it('refreshes committed file state and detects a later external change', async () => {
    const workspace = await realpath(await createWorkspace());
    const file = path.join(workspace, 'refresh.txt');
    const context = { cwd: workspace, userId: 'tester', sessionId: 'state-refresh-test' };
    const scope = createReadFileStateScope();
    const write = createFileWriteTool(scope);
    const edit = createFileEditTool(scope);
    await expect(write.execute({ path: file, content: 'first' }, context)).resolves.toMatchObject({ data: { checkpointId: expect.any(String) } });
    expect(scope(context).get(file)).toMatchObject({ content: 'first', timestamp: expect.any(Number), offset: undefined, limit: undefined });
    await expect(edit.execute({ path: file, old_string: 'first', new_string: 'second' }, context)).resolves.toMatchObject({ data: { checkpointId: expect.any(String) } });
    expect(scope(context).get(file)?.content).toBe('second');
    await writeFile(file, 'second external');
    await utimes(file, 1000, 1000);
    await expect(write.execute({ path: file, content: 'third' }, context)).resolves.toMatchObject({ error: expect.stringContaining('modified since read') });
    expect(await readFile(file, 'utf8')).toBe('second external');
  });

  it('generates reference Read, directory and mode suggestions without mutating policy', async () => {
    const workspace = await realpath(await createWorkspace());
    const policy = new PermissionPolicy(workspace);
    const context = (target: string) => ({
      workspace, mode: 'manual' as const, pathsToCheck: [target, target],
      evaluate: (candidate: string) => policy.evaluateDecision('file_write', { path: candidate }),
    });
    expect(generateSuggestions(context(path.join(workspace, 'notes.txt')), 'write')).toEqual([
      { type: 'setAutoPolicy', policy: 'acceptEdits', enabled: true, destination: 'session' },
    ]);
    expect(generateSuggestions(context(path.join(workspace, '.gitconfig')), 'write')).toEqual([]);
    expect(generateSuggestions(context(path.join(workspace, 'notes.txt')), 'read')).toEqual([
      { type: 'setAutoPolicy', policy: 'acceptEdits', enabled: true, destination: 'session' },
    ]);
    expect(generateSuggestions({ ...context(path.join(workspace, 'notes.txt')), planning: true }, 'write')).toEqual([
      { type: 'setAutoPolicy', policy: 'acceptEdits', enabled: true, destination: 'session' },
    ]);
    const external = path.join(path.dirname(workspace), 'external');
    const target = path.join(external, 'notes.txt');
    const read = generateSuggestions(context(target), 'read');
    expect(read).toEqual([createReadRuleSuggestion(external)]);
    expect(read[0]).toMatchObject({ type: 'addRules', destination: 'session', behavior: 'allow', rules: [{ toolName: 'Read' }] });
    expect(generateSuggestions(context(target), 'write')).toEqual([
      { type: 'setAutoPolicy', policy: 'acceptEdits', enabled: true, destination: 'session' },
      { type: 'addDirectories', directories: [external], destination: 'session' },
    ]);
    expect(createReadRuleSuggestion(path.parse(workspace).root)).toBeUndefined();
    const initial = { settings: {}, additionalWorkingDirectories: new Map<string, { path: string; source: 'session' }>() };
    const updates = [...read, ...generateSuggestions(context(target), 'write')].map(parseSessionPermissionUpdate);
    const next = applyPermissionUpdates(initial, updates);
    expect(next.settings.mode).toBe('auto');
    expect(next.settings.autoPolicies).toEqual({ acceptEdits: true });
    expect(next.settings.allow).toHaveLength(1);
    expect(next.additionalWorkingDirectories.get(external)).toEqual({ path: external, source: 'session' });
    expect(initial.additionalWorkingDirectories.size).toBe(0);
    expect(policy.getSelectedMode()).toBe('auto'); // default mode
    expect(policy.isPlanning()).toBe(false);
    const cleared = applyPermissionUpdates(next, [
      parseSessionPermissionUpdate({ type: 'removeDirectories', directories: [external], destination: 'session' }),
      parseSessionPermissionUpdate({ type: 'replaceRules', rules: [], behavior: 'allow', destination: 'session' }),
    ]);
    expect(cleared.additionalWorkingDirectories.size).toBe(0);
    expect(cleared.settings.allow).toEqual([]);
    expect(() => parseSessionPermissionUpdate({ type: 'addDirectories', directories: [path.parse(workspace).root], destination: 'session' })).toThrow();
  });

  it('applies external Read suggestions without granting writes or another session', async () => {
    const workspace = await realpath(await createWorkspace());
    const external = path.join(path.dirname(workspace), 'outside');
    await mkdir(external);
    const file = path.join(external, 'notes.txt');
    await writeFile(file, 'external note');
    const sessionId = 'external-suggestion';
    const policy = new PermissionPolicy(workspace, undefined, { sessionId });
    const tools = await toAgentToolSet({ cwd: workspace, userId: 'tester', sessionId });
    const other = await toAgentToolSet({ cwd: workspace, userId: 'tester', sessionId: 'external-other' });
    const input = { path: file };
    try {
      expect(await tools.file_read.additionalPermission?.(input)).toMatchObject({ action: 'ask' });
      const read = await tools.file_read.permissionSuggestions?.(input);
      expect(read).toEqual([createReadRuleSuggestion(external)]);
      await expect(tools.file_read.execute(input, {})).resolves.toMatchObject({ error: expect.any(String) });
      policy.applySessionUpdates(read!);
      expect(policy.getAdditionalWorkingDirectories().size).toBe(0);
      expect(await tools.file_read.additionalPermission?.(input)).toBeUndefined();
      await expect(tools.file_read.execute(input, {})).resolves.toMatchObject({ data: { content: 'external note' } });
      await expect(other.file_read.execute(input, {})).resolves.toMatchObject({ error: expect.any(String) });
      const write = { path: file, content: 'changed' };
      expect(await tools.file_write.additionalPermission?.(write)).toMatchObject({ action: 'ask' });
      await expect(tools.file_write.execute(write, {})).resolves.toMatchObject({ error: expect.any(String) });
      const updates = await tools.file_write.permissionSuggestions?.(write);
      expect(updates).toEqual([
        { type: 'setAutoPolicy', policy: 'acceptEdits', enabled: true, destination: 'session' },
        { type: 'addDirectories', directories: [external], destination: 'session' },
      ]);
      policy.applySessionUpdates(updates!);
      expect(await tools.file_write.additionalPermission?.(write)).toBeUndefined();
      await expect(tools.file_write.execute(write, {})).resolves.toMatchObject({ data: { checkpointId: expect.any(String) } });
      policy.clearSessionUpdates();
      await expect(tools.file_read.execute(input, {})).resolves.toMatchObject({ error: expect.any(String) });
    } finally { policy.clearSessionUpdates(); }
  });

  it('applies Edit-implies-Read without expanding the authorized working directory', async () => {
    const workspace = await realpath(await createWorkspace());
    const outside = path.join(path.dirname(workspace), 'outside');
    await mkdir(outside);
    const target = path.join(outside, 'notes.txt');
    const sibling = path.join(outside, 'other.txt');
    await writeFile(target, 'original');
    await writeFile(sibling, 'unrelated');
    const sessionId = 'explicit-edit-target';
    const policy = new PermissionPolicy(workspace, undefined, { sessionId });
    const tools = await toAgentToolSet({ cwd: workspace, userId: 'tester', sessionId });
    const other = await toAgentToolSet({ cwd: workspace, userId: 'tester', sessionId: 'other-edit-target' });
    const suggested = createReadRuleSuggestion(outside);
    if (suggested?.type !== 'addRules') throw new Error('Expected rooted suggestion');
    const ruleContent = suggested.rules[0].ruleContent.replace(/\/\*\*$/, '/notes.txt');
    const rule = { toolName: 'Edit', ruleContent };
    const update = (behavior: 'allow' | 'deny' | 'ask', rules: readonly {toolName: string; ruleContent: string}[]) =>
      ({ type: 'replaceRules', behavior, rules, destination: 'session' });
    try {
      policy.applySessionUpdates([update('allow', [rule])]);
      expect(policy.getAdditionalWorkingDirectories().size).toBe(0);
      expect(await tools.file_read.additionalPermission?.({ path: target })).toBeUndefined();
      await expect(tools.file_read.execute({ path: target }, {})).resolves.toMatchObject({ data: { content: 'original' } });
      expect(await tools.file_write.additionalPermission?.({ path: target, content: 'modified' })).toBeUndefined();
      await expect(tools.file_edit.execute({ path: target, old_string: 'original', new_string: 'modified' }, {})).resolves.toMatchObject({ data: { checkpointId: expect.any(String) } });
      expect(await readFile(target, 'utf8')).toBe('modified');
      await expect(tools.file_read.execute({ path: sibling }, {})).resolves.toMatchObject({ error: expect.any(String) });
      await expect(other.file_read.execute({ path: target }, {})).resolves.toMatchObject({ error: expect.any(String) });
      await expect(tools.file_write.execute({ path: sibling, content: 'no' }, {})).resolves.toMatchObject({ error: expect.any(String) });
      expect(await readFile(sibling, 'utf8')).toBe('unrelated');
      policy.applySessionUpdates([update('deny', [{ toolName: 'Read', ruleContent }])]);
      expect(await tools.file_read.additionalPermission?.({ path: target })).toMatchObject({ action: 'deny' });
      await expect(tools.file_read.execute({ path: target }, {})).resolves.toMatchObject({ error: expect.any(String) });
      await expect(tools.file_edit.execute({ path: target, old_string: 'modified', new_string: 'no' }, {})).resolves.toMatchObject({ error: expect.any(String) });
      policy.applySessionUpdates([update('deny', []), update('ask', [{ toolName: 'Read', ruleContent }])]);
      expect(await tools.file_read.additionalPermission?.({ path: target })).toMatchObject({ action: 'ask' });
      await expect(tools.file_read.execute({ path: target }, {})).resolves.toMatchObject({ error: expect.any(String) });
      policy.clearSessionUpdates();
      expect(await tools.file_write.additionalPermission?.({ path: target, content: 'revoked' })).toMatchObject({ action: 'ask' });
      await expect(tools.file_write.execute({ path: target, content: 'revoked' }, {})).resolves.toMatchObject({ error: expect.any(String) });
      expect(await readFile(target, 'utf8')).toBe('modified');
    } finally { policy.clearSessionUpdates(); }
  });

  it('shares explicit additional roots with file tools but not another session or workspace', async () => {
    const workspace = await realpath(await createWorkspace());
    const external = path.join(path.dirname(workspace), 'external');
    await mkdir(external);
    const file = path.join(external, 'notes.txt');
    await writeFile(file, 'external fixture');
    const sessionId = 'additional-root-test';
    const policy = new PermissionPolicy(workspace, undefined, { sessionId });
    const tools = await toAgentToolSet({ cwd: workspace, userId: 'tester', sessionId });
    const other = await toAgentToolSet({ cwd: workspace, userId: 'tester', sessionId: 'other-root-test' });
    try {
      await expect(tools.file_read.execute({ path: file }, {})).resolves.toMatchObject({ error: expect.any(String) });
      const before = policy.getPolicyVersion();
      policy.applySessionUpdates([{ type: 'addDirectories', destination: 'session', directories: [external] }], { sessionId, policyVersion: before });
      expect(policy.getPolicyVersion()).not.toBe(before);
      expect(() => policy.applySessionUpdates([{ type: 'setAutoPolicy', destination: 'session', policy: 'acceptEdits', enabled: true }], { sessionId, policyVersion: before })).toThrow('changed');
      await expect(tools.file_read.execute({ path: file }, {})).resolves.toMatchObject({ data: { content: 'external fixture' } });
      await expect(tools.glob.execute({ pattern: '*.txt', path: external }, {})).resolves.toMatchObject({ data: { files: ['notes.txt'] } });
      await expect(tools.grep.execute({ pattern: 'external fixture', path: external }, {})).resolves.toMatchObject({ data: { count: 1 } });
      await expect(other.file_read.execute({ path: file }, {})).resolves.toMatchObject({ error: expect.any(String) });
      expect(new PermissionPolicy(external, undefined, { sessionId }).getAdditionalWorkingDirectories().size).toBe(0);
      expect(tools.file_write.requiresApproval({ path: file, content: 'changed' })).toBe(true);
      policy.applySessionUpdates([{ type: 'setAutoPolicy', destination: 'session', policy: 'acceptEdits', enabled: true }]);
      expect(tools.file_write.requiresApproval({ path: file, content: 'changed' })).toBe(false);
      expect(await tools.file_write.additionalPermission?.({ path: file, content: 'changed' })).toBeUndefined();
      const written = await tools.file_write.execute({ path: file, content: 'changed' }, {});
      expect(written).toMatchObject({ data: { checkpointId: expect.any(String) } });
      expect(await readFile(file, 'utf8')).toBe('changed');
      const edited = await tools.file_edit.execute({ path: file, old_string: 'changed', new_string: 'edited' }, {});
      expect(edited).toMatchObject({ data: { checkpointId: expect.any(String) } });
      const patched = await tools.file_patch.execute({ path: file, edits: [{ old_string: 'edited', new_string: 'patched' }] }, {});
      expect(patched).toMatchObject({ data: { checkpointId: expect.any(String) } });
      expect(await readFile(file, 'utf8')).toBe('patched');
      await expect(tools.checkpoint.execute({ action: 'diff', id: patched.data.checkpointId }, {})).resolves.toMatchObject({ data: expect.any(Array) });
      await expect(tools.checkpoint.execute({ action: 'rollback', id: patched.data.checkpointId }, {})).resolves.toMatchObject({ data: { status: 'rolled_back' } });
      expect(await readFile(file, 'utf8')).toBe('edited');
      policy.applySessionUpdates([{ type: 'removeDirectories', destination: 'session', directories: [external] }]);
      await expect(tools.file_read.execute({ path: file }, {})).resolves.toMatchObject({ error: expect.any(String) });
      await expect(tools.file_write.execute({ path: file, content: 'revoked' }, {})).resolves.toMatchObject({ error: expect.any(String) });
      await expect(tools.checkpoint.execute({ action: 'rollback', id: edited.data.checkpointId }, {})).resolves.toMatchObject({ error: expect.any(String) });
      expect(await readFile(file, 'utf8')).toBe('edited');
    } finally { policy.clearSessionUpdates(); }
  });

  it('binds Bash cwd to a validated invocation root, not an arbitrary outside directory', async () => {
    const workspace = await realpath(await createWorkspace());
    const external = path.join(path.dirname(workspace), 'external');
    await mkdir(external);
    const denied = await toAgentToolSet({ cwd: workspace, userId: 'tester', sessionId: 'shell-root-denied' });
    const allowed = await toAgentToolSet({ cwd: workspace, userId: 'tester', sessionId: 'shell-root-allowed', commandAdditionalDirectories: [external] });
    const input = { command: 'echo ocean-root-fixture', cwd: external };
    await expect(denied.bash.execute(input, {})).resolves.toMatchObject({ error: expect.any(String) });
    await expect(allowed.bash.execute(input, {})).resolves.toMatchObject({ data: { stdout: expect.stringContaining('ocean-root-fixture') } });
  });

  it('checks current session plan backing file rules through the native tool adapter', async () => {
    const workspace = await realpath(await createWorkspace());
    const store = new SessionStore(path.join(workspace, 'session-store'));
    const session = await store.create(workspace);
    await mkdir(path.join(workspace, '.ocean'));
    const settings = path.join(workspace, '.ocean', 'settings.json');
    await writeFile(settings, JSON.stringify({ deny: ['Edit(/session-store/**)'] }));
    const tools = await toAgentToolSet({ cwd: workspace, userId: 'tester', sessionId: session.id }, undefined, [], store);
    const input = { action: 'start', subjects: ['inspect'] };
    expect(await tools.task_plan.additionalPermission?.(input)).toBe('deny');
    await expect(tools.task_plan.execute(input, {})).resolves.toMatchObject({ error: expect.any(String) });
    expect(await tools.task_plan.additionalPermission?.({ action: 'list' })).toBeUndefined();
  });

  it('projects rooted Read deny patterns without allowing negation to cancel a deny', async () => {
    const workspace = await createWorkspace();
    const nested = path.join(workspace, 'src');
    const origin = { settingsRoot: workspace, workspaceRoot: workspace };
    const rules = normalizeRules({
      deny: ['Read(/src/private/**)', 'Read(!private/**)', 'Read(/elsewhere/**)', 'Edit(/src/edits/**)'],
      allow: ['Read(/src/visible/**)'],
    }, origin);
    const patterns = getFileReadIgnorePatterns(rules, nested);
    expect(normalizePatternsToPath(patterns, nested)).toEqual(['/private/**']);
  });

  it('enforces Read and Edit denies on resolved aliases in actual CLI file tools', async () => {
    const workspace = await realpath(await createWorkspace());
    if (process.platform === 'win32') return;
    await mkdir(path.join(workspace, '.ocean'));
    await mkdir(path.join(workspace, 'private'));
    await writeFile(path.join(workspace, '.ocean', 'settings.json'), JSON.stringify({
      mode: 'auto', autoPolicies: { acceptEdits: true },
      deny: ['Read(/private/**)', 'Edit(/private/**)'],
    }));
    await writeFile(path.join(workspace, 'private', 'hidden.txt'), 'private content');
    await symlink(path.join(workspace, 'private', 'hidden.txt'), path.join(workspace, 'alias.txt'));
    const tools = await toAgentToolSet({ cwd: workspace, userId: 'tester', sessionId: 'file-policy-test' });
    expect(await tools.file_read.additionalPermission?.({ path: 'alias.txt' }))
      .toMatchObject({ action: 'deny', kind: 'restriction', notice: 'rule-denied' });
    expect(await tools.file_write.additionalPermission?.({ path: 'alias.txt', content: 'changed' }))
      .toMatchObject({ action: 'deny', kind: 'restriction', notice: 'rule-denied' });
    await expect(tools.file_read.execute({ path: 'alias.txt' }, {})).resolves.toMatchObject({ error: expect.any(String) });
    await expect(tools.file_write.execute({ path: 'alias.txt', content: 'changed' }, {})).resolves.toMatchObject({ error: expect.any(String) });
    expect(await tools.file_write.additionalPermission?.({ path: '.gitconfig', content: 'config' }))
      .toMatchObject({ action: 'ask', kind: 'restriction', notice: 'restriction-ask' });
    expect(await tools.file_write.additionalPermission?.({ path: 'public.txt', content: 'ok' })).toBeUndefined();
  });

  it('uses the migrated Glob module for modification-time ordering and hidden file discovery', async () => {
    const workspace = await realpath(await createWorkspace());
    await writeFile(path.join(workspace, 'a.txt'), 'new');
    await writeFile(path.join(workspace, '.z.txt'), 'old');
    await utimes(path.join(workspace, 'a.txt'), 2000, 2000);
    await utimes(path.join(workspace, '.z.txt'), 1000, 1000);
    const tools = await toAgentToolSet({ cwd: workspace, userId: 'tester', sessionId: 'glob-reference' });
    await expect(tools.glob.execute({ pattern: '*.txt' }, {})).resolves.toMatchObject({
      data: { files: ['.z.txt', 'a.txt'], count: 2, durationMs: expect.any(Number) },
    });
    await expect(tools.glob.execute({ pattern: '{../outside,src}/**/*.txt' }, {})).resolves.toMatchObject({ error: expect.any(String) });
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(tools.glob.execute({ pattern: '*.txt' }, { abortSignal: cancelled.signal })).resolves.toMatchObject({ error: expect.any(String) });
  });

  it('filters denied and ask-only files from actual CLI Grep and Glob results', async () => {
    const workspace = await realpath(await createWorkspace());
    await mkdir(path.join(workspace, '.ocean'));
    await mkdir(path.join(workspace, 'private'));
    await writeFile(path.join(workspace, '.ocean', 'settings.json'), JSON.stringify({
      deny: ['Read(/private/**)'],
      ask: ['Read(/approval.txt)'],
    }));
    await writeFile(path.join(workspace, 'private', 'hidden.txt'), 'needle forbidden');
    await writeFile(path.join(workspace, 'approval.txt'), 'needle approval');
    await writeFile(path.join(workspace, 'public.txt'), 'needle public');
    if (process.platform !== 'win32') {
      await symlink(path.join(workspace, 'private', 'hidden.txt'), path.join(workspace, 'alias.txt'));
    }
    const tools = await toAgentToolSet({ cwd: workspace, userId: 'tester', sessionId: 'read-policy-test' });
    const listed = await tools.glob.execute({ pattern: '**/*.txt' }, {});
    expect(listed).toMatchObject({ data: { files: ['public.txt'] } });
    await expect(tools.glob.execute({ pattern: '**/*.txt', path: '.' }, {}))
      .resolves.toMatchObject({ data: { files: ['public.txt'] } });
    const searched = await tools.grep.execute({ pattern: 'needle', glob: '**/*.txt', output_mode: 'content' }, {});
    expect(searched).toMatchObject({ data: { matches: ['public.txt:1:needle public'] } });
    await expect(tools.grep.execute({ pattern: 'needle', path: '.', glob: '**/*.txt', output_mode: 'content' }, {}))
      .resolves.toMatchObject({ data: { matches: ['public.txt:1:needle public'] } });
    await expect(tools.grep.execute({ pattern: 'needle', path: 'private' }, {}))
      .resolves.toMatchObject({ error: 'Search path denied by active read policy.' });
  });

  it('uses shared Read decisions for external Grep and Glob without granting a working root', async () => {
    const workspace = await realpath(await createWorkspace());
    const outside = path.join(path.dirname(workspace), 'outside');
    const sibling = path.join(path.dirname(workspace), 'sibling');
    await mkdir(outside);
    await mkdir(sibling);
    await writeFile(path.join(outside, 'public.txt'), 'needle public');
    await writeFile(path.join(outside, 'private.txt'), 'needle private');
    await writeFile(path.join(outside, 'approval.txt'), 'needle approval');
    await writeFile(path.join(sibling, 'hidden.txt'), 'needle sibling');
    if (process.platform !== 'win32') await symlink(path.join(sibling, 'hidden.txt'), path.join(outside, 'alias.txt'));
    const sessionId = 'external-search';
    const policy = new PermissionPolicy(workspace, undefined, { sessionId });
    const tools = await toAgentToolSet({ cwd: workspace, userId: 'tester', sessionId });
    const other = await toAgentToolSet({ cwd: workspace, userId: 'tester', sessionId: 'external-search-other' });
    const input = { path: outside, pattern: '**/*.txt' };
    const suggested = createReadRuleSuggestion(outside);
    if (suggested?.type !== 'addRules') throw new Error('Expected rooted suggestion');
    const scoped = (name: string) => ({ toolName: 'Read', ruleContent: suggested.rules[0].ruleContent.replace(/\/\*\*$/, '/' + name) });
    try {
      expect(await tools.glob.additionalPermission?.(input)).toMatchObject({ action: 'ask' });
      expect(await tools.glob.permissionSuggestions?.(input)).toEqual([suggested]);
      expect(await tools.grep.permissionSuggestions?.({ path: outside, pattern: 'needle' })).toEqual([suggested]);
      await expect(tools.glob.execute(input, {})).resolves.toMatchObject({ error: expect.any(String) });
      policy.applySessionUpdates([suggested,
        { type: 'addRules', rules: [scoped('private.txt')], behavior: 'deny', destination: 'session' },
        { type: 'addRules', rules: [scoped('approval.txt')], behavior: 'ask', destination: 'session' },
      ]);
      expect(policy.getAdditionalWorkingDirectories().size).toBe(0);
      expect(await tools.glob.additionalPermission?.(input)).toBeUndefined();
      expect(await tools.grep.additionalPermission?.({ path: outside, pattern: 'needle' })).toBeUndefined();
      await expect(tools.glob.execute(input, {})).resolves.toMatchObject({ data: { files: ['public.txt'] } });
      await expect(tools.grep.execute({ path: outside, pattern: 'needle', output_mode: 'content' }, {})).resolves.toMatchObject({
        data: { matches: [path.relative(workspace, path.join(outside, 'public.txt')) + ':1:needle public'] },
      });
      await expect(tools.glob.execute({ path: outside, pattern: '../sibling/*.txt' }, {})).resolves.toMatchObject({ error: expect.any(String) });
      await expect(other.glob.execute(input, {})).resolves.toMatchObject({ error: expect.any(String) });
      await expect(tools.grep.execute({ path: sibling, pattern: 'needle' }, {})).resolves.toMatchObject({ error: expect.any(String) });
      await expect(tools.file_write.execute({ path: path.join(outside, 'public.txt'), content: 'changed' }, {})).resolves.toMatchObject({ error: expect.any(String) });
      policy.clearSessionUpdates();
      await expect(tools.glob.execute(input, {})).resolves.toMatchObject({ error: expect.any(String) });
    } finally { policy.clearSessionUpdates(); }
  });

  it('exempts only the live Host-owned scratchpad from default file approval', async () => {
    const workspace = await realpath(await createWorkspace());
    const userId = 'tester';
    const sessionId = 'scratchpad-test';
    let activeSession = sessionId;
    const policy = new PermissionPolicy(workspace, undefined, { sessionId: () => activeSession });
    const tools = await toAgentToolSet({ cwd: workspace, userId, sessionId, getSessionId: () => activeSession });
    const other = await toAgentToolSet({ cwd: workspace, userId, sessionId: 'scratchpad-other' });
    const otherUser = await toAgentToolSet({ cwd: workspace, userId: 'another-user', sessionId });
    const root = ensureScratchpadDir(workspace, userId, sessionId);
    if (!root) throw new Error('Scratchpad not available');
    const target = path.join(root, 'notes.txt');
    const input = { path: target, content: 'temporary task note' };
    const authorize = createCliToolAuthorization(policy, undefined, tools);
    const decision = () => authorize.evaluate({ runId: 'run', invocationId: 'call', toolName: 'file_write', input });
    try {
      expect(tools.file_write.description).toContain(root);
      expect(await decision()).toBe('allow');
      expect(await tools.file_write.additionalPermission?.(input)).toBeUndefined();
      // Scratchpad writes are checkpoint-exempt (docs/specs/permissions-and-approval.md):
      // they execute without a snapshot or checkpoint id.
      const scratchpadWrite = await applyApprovalGate(tools).file_write.execute(input, {});
      expect(scratchpadWrite.error).toBeUndefined();
      expect(scratchpadWrite.data?.checkpointId).toBeUndefined();
      await expect(tools.file_read.execute({ path: target }, {})).resolves.toMatchObject({ data: { content: 'temporary task note' } });
      expect(policy.getAdditionalWorkingDirectories().size).toBe(0);
      await expect(other.file_read.execute({ path: target }, {})).resolves.toMatchObject({ error: expect.any(String) });
      await expect(otherUser.file_read.execute({ path: target }, {})).resolves.toMatchObject({ error: expect.any(String) });
      await expect(tools.file_read.execute({ path: path.join(root, '..', 'outside.txt') }, {})).resolves.toMatchObject({ error: expect.any(String) });
      if (process.platform !== 'win32') {
        const outside = path.join(workspace, 'outside.txt');
        await writeFile(outside, 'outside');
        await symlink(outside, path.join(root, 'alias.txt'));
        await expect(tools.file_read.execute({ path: path.join(root, 'alias.txt') }, {})).resolves.toMatchObject({ error: expect.any(String) });
      }
      await mkdir(path.join(workspace, '.ocean'), { recursive: true });
      const settings = path.join(workspace, '.ocean', 'settings.json');
      await writeFile(settings, JSON.stringify({ ask: ['Edit'] }));
      expect(await decision()).toBe('ask');
      await expect(tools.file_write.execute(input, {})).resolves.toMatchObject({ error: expect.any(String) });
      await writeFile(settings, JSON.stringify({ deny: ['Read'] }));
      await expect(tools.file_read.execute({ path: target }, {})).resolves.toMatchObject({ error: expect.any(String) });
      await writeFile(settings, JSON.stringify({ mode: 'auto', autoPolicies: { dontAsk: true } }));
      expect(await decision()).toBe('deny');
      await writeFile(settings, JSON.stringify({}));
      activeSession = 'scratchpad-other';
      await expect(tools.file_read.execute({ path: target }, {})).resolves.toMatchObject({ error: expect.any(String) });
    } finally {
      releaseScratchpadDir(workspace, userId, sessionId);
      releaseScratchpadDir(workspace, userId, 'scratchpad-other');
      releaseScratchpadDir(workspace, 'another-user', sessionId);
    }
  });

  it('reads a bounded 0-based line range and reports omitted lines', async () => {
    const workspace = await createWorkspace();
    await writeFile(path.join(workspace, 'notes.txt'), 'first\r\nsecond\r\nthird', 'utf8');
    const result = await createFileReadTool().execute(
      { path: 'notes.txt', offset: 1, limit: 1 },
      { cwd: workspace, userId: 'tester', sessionId: 'read-test' },
    );

    expect(result).toMatchObject({
      data: { content: 'second', offset: 1, linesRead: 1, totalLines: 3, truncated: true },
    });
  });

  it('rejects binary data, invalid UTF-8, oversized files, and directories', async () => {
    const workspace = await createWorkspace();
    const tool = createFileReadTool();
    const context = { cwd: workspace, userId: 'tester', sessionId: 'read-test' };
    await writeFile(path.join(workspace, 'binary.bin'), Buffer.from([0x61, 0x00, 0x62]));
    await writeFile(path.join(workspace, 'archive.zip'), 'plain text pretending to be an archive');
    await writeFile(path.join(workspace, 'invalid.txt'), Buffer.from([0xc3, 0x28]));
    const oversizedPath = path.join(workspace, 'large.txt');
    await writeFile(oversizedPath, '');
    await truncate(oversizedPath, 2 * 1024 * 1024 + 1);
    await mkdir(path.join(workspace, 'directory'));

    await expect(tool.execute({ path: 'binary.bin' }, context)).resolves.toMatchObject({ error: 'Binary files cannot be read as text.' });
    await expect(tool.execute({ path: 'archive.zip' }, context)).resolves.toMatchObject({ error: 'Binary files cannot be read as text.' });
    await expect(tool.execute({ path: 'invalid.txt' }, context)).resolves.toMatchObject({ error: 'File is not valid UTF-8 text.' });
    await expect(tool.execute({ path: 'large.txt' }, context)).resolves.toMatchObject({ error: expect.stringContaining('maximum allowed size') });
    await expect(tool.execute({ path: 'directory' }, context)).resolves.toMatchObject({ error: 'Path is not a regular file.' });
  });

  it('enforces the reference whole-file byte limit unless an explicit line range is supplied', async () => {
    const workspace = await createWorkspace();
    const file = path.join(workspace, 'range.txt');
    await writeFile(file, 'first\n' + 'x'.repeat(256 * 1024));
    const context = { cwd: workspace, userId: 'tester', sessionId: 'read-test' };
    const tool = createFileReadTool();
    await expect(tool.execute({ path: 'range.txt' }, context)).resolves.toMatchObject({ error: expect.stringContaining('maximum allowed size') });
    await expect(tool.execute({ path: 'range.txt', limit: 1 }, context)).resolves.toMatchObject({ data: { content: 'first', linesRead: 1, totalLines: 2 } });
  });

  it('rejects selected output exceeding the reference token budget', async () => {
    const workspace = await createWorkspace();
    await writeFile(path.join(workspace, 'dense.txt'), 'a b c d '.repeat(10_000));
    const result = await createFileReadTool().execute({ path: 'dense.txt', limit: 1 }, { cwd: workspace, userId: 'tester', sessionId: 'read-test' });
    expect(result.error).toContain('maximum allowed tokens');
  });

  it('caps returned UTF-8 bytes at complete line boundaries and reports an empty range past EOF', async () => {
    const workspace = await createWorkspace();
    await writeFile(path.join(workspace, 'long.txt'), 'x'.repeat(100_001), 'utf8');
    await writeFile(path.join(workspace, 'short.txt'), 'one\ntwo', 'utf8');
    const tool = createFileReadTool();
    const context = { cwd: workspace, userId: 'tester', sessionId: 'read-test' };

    const capped = await tool.execute({ path: 'long.txt' }, context);
    expect(capped.data.content).toBe('');
    expect(capped.data.linesRead).toBe(0);
    expect(capped.data.truncated).toBe(true);

    await expect(tool.execute({ path: 'short.txt', offset: 10, limit: 2 }, context)).resolves.toMatchObject({
      data: { content: '', offset: 10, linesRead: 0, totalLines: 2, truncated: true },
    });
  });

  it('reads requested ranges from large files with bounded output', async () => {
    const workspace = await createWorkspace();
    const file = path.join(workspace, 'large.txt');
    await writeFile(file, `${'skip\n'.repeat(500_000)}你好 🌊\r\nlast`);
    const context = { cwd: workspace, userId: 'tester', sessionId: 'read-test' };
    const tool = createFileReadTool();
    await expect(tool.execute({ path: 'large.txt', offset: 500_000, limit: 1 }, context)).resolves.toMatchObject({
      data: { content: '你好 🌊', linesRead: 1, totalLines: 500_002, truncated: true },
    });
    await expect(tool.execute({ path: 'large.txt', offset: 500_001, limit: 2 }, context)).resolves.toMatchObject({
      data: { content: 'last', linesRead: 1, totalLines: 500_002, truncated: true },
    });
    await writeFile(file, `${'x'.repeat(2 * 1024 * 1024)}\nlast`);
    const capped = await tool.execute({ path: 'large.txt', limit: 1 }, context);
    expect(capped.data.content).toBe('');
    expect(capped.data).toMatchObject({ linesRead: 0, totalLines: 2, truncated: true });
    await expect(tool.execute({ path: 'large.txt', offset: 1, limit: 1 }, context)).resolves.toMatchObject({
      data: { content: 'last', linesRead: 1, totalLines: 2 },
    });
    await writeFile(file, `${'x'.repeat(100_000)}\r\n${'y'.repeat(2 * 1024 * 1024)}`);
    const exact = await tool.execute({ path: 'large.txt', limit: 1 }, context);
    expect(exact.data.content).toHaveLength(100_000);
    expect(exact.data.partialLine).toBeUndefined();
  });

  it('uses the streaming branch for a file exceeding 10 MiB', async () => {
    const workspace = await createWorkspace();
    const file = path.join(workspace, 'stream.txt');
    await writeFile(file, `${'skip\n'.repeat(2_200_000)}last`);
    const context = { cwd: workspace, userId: 'tester', sessionId: 'read-test' };
    await expect(createFileReadTool().execute({ path: 'stream.txt', offset: 1, limit: 1 }, context)).resolves.toMatchObject({
      data: { content: 'skip', linesRead: 1, totalLines: 2_200_001, truncated: true },
    });
  });

  it('preserves an exact-budget CRLF line split at the streaming chunk boundary', async () => {
    const workspace = await createWorkspace();
    const file = path.join(workspace, 'stream-crlf.txt');
    const chunkSize = 512 * 1024;
    const exactLine = 'x'.repeat(100_000);
    // CR is the last byte of the first read chunk; LF starts the next.
    const prefix = 'p'.repeat(chunkSize - exactLine.length - 2) + '\n';
    await writeFile(file, prefix + exactLine + '\r\n' + 'z'.repeat(11 * 1024 * 1024));
    const context = { cwd: workspace, userId: 'tester', sessionId: 'read-test' };
    await expect(createFileReadTool().execute({ path: 'stream-crlf.txt', offset: 1, limit: 1 }, context)).resolves.toMatchObject({
      data: { content: exactLine, linesRead: 1, totalLines: 3, truncated: true },
    });
  });

  it('validates UTF-8 when scanning a large text range', async () => {
    const workspace = await createWorkspace();
    await writeFile(path.join(workspace, 'large.txt'), Buffer.concat([Buffer.from('x'.repeat(2 * 1024 * 1024)), Buffer.from([0xc3, 0x28])]));
    const result = await createFileReadTool().execute({ path: 'large.txt', offset: 1, limit: 1 }, { cwd: workspace, userId: 'tester', sessionId: 'read-test' });
    expect(result.error).toBe('File is not valid UTF-8 text.');
  });

  it('reads notebook cells, text outputs and images in order for the model', async () => {
    const workspace = await createWorkspace();
    const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aV0AAAAASUVORK5CYII=';
    const notebook = { metadata: { language_info: { name: 'julia' } }, cells: [
      { cell_type: 'markdown', id: 'intro', source: ['# Title\n', 'Notes'] },
      { cell_type: 'code', id: 'compute', source: ['plot()'], execution_count: 2, outputs: [
        { output_type: 'stream', text: ['finished\n'] },
        { output_type: 'display_data', data: { 'text/plain': 'chart', 'image/png': image } },
        { output_type: 'error', ename: 'Error', evalue: 'failed', traceback: ['trace'] },
      ] },
    ] };
    await writeFile(path.join(workspace, 'analysis.ipynb'), JSON.stringify(notebook));
    const tools = await toAgentToolSet({ cwd: workspace, userId: 'tester', sessionId: 'read-test' });
    const result = await tools.file_read.execute({ path: 'analysis.ipynb' }, {});
    expect(result.data).toMatchObject({ kind: 'notebook', cellCount: 2, language: 'julia', truncated: false });
    const parts = tools.file_read.toModelOutput({ output: result }).value;
    expect(parts.map((part: any) => part.type)).toEqual(['text', 'file', 'text']);
    expect(parts[0].text).toContain('# Title\nNotes');
    expect(parts[0].text).toContain('finished');
    expect(parts[0].text).toContain('chart');
    expect(parts[1]).toMatchObject({ mediaType: 'image/png', data: { type: 'data', data: image } });
    expect(parts[2].text).toContain('Error: failed\ntrace');
    await expect(tools.file_read.execute({ path: 'analysis.ipynb', limit: 1 }, {})).resolves.toMatchObject({ error: 'Line ranges cannot be used with notebooks.' });
    await writeFile(path.join(workspace, 'broken.ipynb'), '{oops');
    await expect(tools.file_read.execute({ path: 'broken.ipynb' }, {})).resolves.toMatchObject({ error: 'Notebook is not valid JSON.' });
  });

  it('omits oversized notebook cell outputs using the reference per-cell rule', async () => {
    const workspace = await createWorkspace();
    await writeFile(path.join(workspace, 'output.ipynb'), JSON.stringify({ metadata: {}, cells: [
      { cell_type: 'code', id: 'large', source: 'print(data)', outputs: [{ output_type: 'stream', text: 'x'.repeat(10_001) }] },
    ] }));
    const result = await createFileReadTool().execute({ path: 'output.ipynb' }, { cwd: workspace, userId: 'tester', sessionId: 'read-test' });
    expect(result.data.parts[0].text).toContain('Outputs are too large to include');
    expect(result.data.parts[0].text).toContain('print(data)');
    expect(result.data.parts[0].text).not.toContain('x'.repeat(10_001));
  });

  it('bounds notebook text and omits invalid embedded images', async () => {
    const workspace = await createWorkspace();
    await writeFile(path.join(workspace, 'large.ipynb'), JSON.stringify({ cells: [
      { cell_type: 'code', source: 'x'.repeat(110_000), outputs: [{ output_type: 'display_data', data: { 'image/png': Buffer.from('not image').toString('base64') } }] },
    ] }));
    const result = await createFileReadTool().execute({ path: 'large.ipynb' }, { cwd: workspace, userId: 'tester', sessionId: 'read-test' });
    expect(result.data.truncated).toBe(true);
    expect(result.data.parts.every((part: any) => part.type === 'text')).toBe(true);
    expect(result.data.parts.map((part: any) => part.text).join('').length).toBeLessThan(100_100);
    await writeFile(path.join(workspace, 'empty.ipynb'), JSON.stringify({ cells: [] }));
    const tool = createFileReadTool();
    const empty = await tool.execute({ path: 'empty.ipynb' }, { cwd: workspace, userId: 'tester', sessionId: 'read-test' });
    expect(tool.toModelOutput({ output: empty })).toEqual({ type: 'text', value: 'Notebook contains no cells.' });
  });

  it('validates PDF headers, ranges and non-PDF pages before native execution', async () => {
    const workspace = await createWorkspace();
    const context = { cwd: workspace, userId: 'tester', sessionId: 'pdf-test' };
    const tool = createFileReadTool();
    await writeFile(path.join(workspace, 'bad.pdf'), 'not a pdf');
    await writeFile(path.join(workspace, 'header.pdf'), '%PDF-1.4\n');
    await writeFile(path.join(workspace, 'notes.txt'), 'hello');
    await expect(tool.execute({ path: 'bad.pdf' }, context)).resolves.toMatchObject({ error: expect.stringContaining('missing %PDF- header') });
    await expect(tool.execute({ path: 'header.pdf', pages: '1-21' }, context)).resolves.toMatchObject({ error: expect.stringContaining('at most 20') });
    await expect(tool.execute({ path: 'header.pdf', pages: '1junk' }, context)).resolves.toMatchObject({ error: 'Invalid PDF page range.' });
    await expect(tool.execute({ path: 'notes.txt', pages: '1' }, context)).resolves.toMatchObject({ error: 'pages is only valid for PDFs.' });
    await expect(tool.execute({ path: 'header.pdf', limit: 1 }, context)).resolves.toMatchObject({ error: expect.stringContaining('Line ranges cannot be used with PDFs') });
  });

  it('honors cancellation before opening a file', async () => {
    const workspace = await createWorkspace();
    const controller = new AbortController();
    controller.abort(new Error('cancelled by caller'));
    const result = await createFileReadTool().execute(
      { path: 'missing.txt' },
      { cwd: workspace, userId: 'tester', sessionId: 'read-test', signal: controller.signal },
    );

    expect(result.error).toBe('cancelled by caller');
  });

  it('forwards image bytes as a multimodal tool result through the agent adapter', async () => {
    const workspace = await createWorkspace();
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aV0AAAAASUVORK5CYII=', 'base64');
    await writeFile(path.join(workspace, 'pixel.png'), image);
    const tools = await toAgentToolSet({ cwd: workspace, userId: 'tester', sessionId: 'read-test' });
    const result = await tools.file_read.execute({ path: 'pixel.png' }, {});
    expect(result.data).toMatchObject({ kind: 'image', mediaType: 'image/png', size: image.length });
    expect(tools.file_read.toModelOutput({ output: result })).toMatchObject({
      type: 'content',
      value: [{ type: 'text' }, { type: 'file', mediaType: 'image/png', data: { type: 'data', data: image.toString('base64') } }],
    });
    await expect(tools.file_read.execute({ path: 'pixel.png', offset: 0 }, {})).resolves.toMatchObject({ error: 'Line ranges cannot be used with images.' });
    await writeFile(path.join(workspace, 'fake.png'), 'not an image');
    await expect(tools.file_read.execute({ path: 'fake.png' }, {})).resolves.toMatchObject({ error: 'Unsupported or invalid image format.' });
  });

  it('carries a real image tool call into the next model request', async () => {
    const workspace = await createWorkspace();
    const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aV0AAAAASUVORK5CYII=';
    await writeFile(path.join(workspace, 'pixel.png'), Buffer.from(base64, 'base64'));
    const requests: any[] = [];
    const model = wrapLanguageModel({ model: createOpenAI({ apiKey: 'test', fetch: async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)));
      const message = requests.length === 1
        ? { role: 'assistant', tool_calls: [{ id: 'image-call', type: 'function', function: { name: 'file_read', arguments: '{"path":"pixel.png"}' } }] }
        : { role: 'assistant', content: 'Image received' };
      return new Response(JSON.stringify({ id: 'reply', model: 'test', choices: [{ index: 0, message, finish_reason: requests.length === 1 ? 'tool_calls' : 'stop' }] }), { headers: { 'content-type': 'application/json' } });
    } }).chat('test'), middleware: chatImageMiddleware });
    const tools = await toAgentToolSet({ cwd: workspace, userId: 'tester', sessionId: 'read-test' });
    await generateText({ model, prompt: 'Read pixel.png', tools: applyApprovalGate(tools), stopWhen: stepCountIs(2) });
    expect(requests).toHaveLength(2);
    expect(requests[1].messages.at(-1).content[1].image_url.url).toBe(`data:image/png;base64,${base64}`);
  });
});
