import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SecurityEngine } from '@ocean/local-tools/utils/security.js';
import { createFileEditTool, createFilePatchTool, createFileWriteTool } from '@ocean/local-tools/tools/core-tools.js';
import { createGrepTool } from '@ocean/local-tools/tools/GrepTool/GrepTool.js';
import { createGlobTool } from '@ocean/local-tools/tools/GlobTool/GlobTool.js';
import { FileEditTool as LocalFileEditTool } from '@ocean/local-tools/tools/local/file-edit.js';

describe('CLI workspace security', () => {
  let parent: string;
  let workspace: string;
  let outside: string;

  beforeEach(async () => {
    parent = await mkdtemp(path.join(os.tmpdir(), 'ocean-cli-security-'));
    workspace = path.join(parent, 'workspace');
    outside = path.join(parent, 'outside');
    await mkdir(workspace);
    await mkdir(outside);
  });

  afterEach(async () => {
    await rm(parent, { recursive: true, force: true });
  });

  it('rejects traversal, absolute outside paths, and symlink escapes', async () => {
    const security = new SecurityEngine(workspace);
    expect(security.validatePath('../workspace-sibling/file')).toMatchObject({ isValid: false });
    await expect(security.resolveWorkspacePath('../outside/file')).rejects.toThrow('outside workspace');

    await symlink(outside, path.join(workspace, 'escape'), 'dir');
    await expect(security.resolveWorkspacePath('escape/secret.txt')).rejects.toThrow('resolves outside workspace');
  });

  it('resolves new nested paths inside the workspace', async () => {
    const resolved = await new SecurityEngine(workspace).resolveWorkspacePath('new/deep/file.ts');
    const canonicalWorkspace = await import('node:fs/promises').then(({ realpath }) => realpath(workspace));
    expect(resolved).toBe(path.join(canonicalWorkspace, 'new/deep/file.ts'));
  });

  it('keeps credential-like files out of model-visible reads while allowing templates', async () => {
    await writeFile(path.join(workspace, '.env'), 'SECRET=value');
    await writeFile(path.join(workspace, '.env.example'), 'KEY=placeholder');
    const security = new SecurityEngine(workspace);
    await expect(security.resolveReadablePath('.env')).rejects.toThrow('credential-like');
    await expect(security.resolveReadablePath('.env.example')).resolves.toContain('.env.example');
  });

  it('requires approval for file writes and edits', () => {
    expect(createFileWriteTool().requiresApproval).toBe(true);
    expect(createFileEditTool().requiresApproval).toBe(true);
    expect(createFilePatchTool().requiresApproval).toBe(true);
  });

  it('refuses ambiguous file edits without changing the target', async () => {
    const target = path.join(workspace, 'duplicate.txt');
    await writeFile(target, 'repeat repeat');
    const result = await createFileEditTool().execute(
      { path: 'duplicate.txt', old_string: 'repeat', new_string: 'changed' },
      { cwd: workspace, userId: 'u1', sessionId: 's1' },
    );
    expect(result.error).toContain('ambiguous');
    expect(await readFile(target, 'utf-8')).toBe('repeat repeat');
  });

  it('blocks legacy RPC edits through symlinks and rejects empty matches', async () => {
    const outsideFile = path.join(outside, 'protected.txt');
    await writeFile(outsideFile, 'do not change');
    await symlink(outsideFile, path.join(workspace, 'link.txt'));
    const tool = new LocalFileEditTool(workspace);

    const escaped = await tool.execute({ path: 'link.txt', oldString: 'do not', newString: 'changed' });
    const emptyMatch = await tool.execute({ path: 'protected.txt', oldString: '', newString: 'changed' });
    expect(escaped.success).toBe(false);
    expect(emptyMatch.error).toContain('must not be empty');
    expect(await readFile(outsideFile, 'utf-8')).toBe('do not change');
  });

  it('applies exact non-overlapping patches atomically and protects credential files', async () => {
    const target = path.join(workspace, 'patch.txt');
    await writeFile(target, 'alpha\nbeta\ngamma\n');
    const patch = createFilePatchTool();
    const result = await patch.execute({
      path: 'patch.txt',
      edits: [
        { old_string: 'alpha', new_string: 'first' },
        { old_string: 'gamma', new_string: 'last' },
      ],
    }, { cwd: workspace, userId: 'u1', sessionId: 's1' });
    expect(result.data.appliedEdits).toBe(2);
    expect(await readFile(target, 'utf-8')).toBe('first\nbeta\nlast\n');

    const envPath = path.join(workspace, '.env');
    await writeFile(envPath, 'TOKEN=secret');
    const deniedEdit = await createFileEditTool().execute({
      path: '.env', old_string: 'TOKEN', new_string: 'OTHER',
    }, { cwd: workspace, userId: 'u1', sessionId: 's1' });
    const deniedPatch = await patch.execute({
      path: '.env', edits: [{ old_string: 'TOKEN', new_string: 'OTHER' }],
    }, { cwd: workspace, userId: 'u1', sessionId: 's1' });
    expect(deniedEdit.error).toContain('credential-like');
    expect(deniedPatch.error).toContain('credential-like');
    expect(await readFile(envPath, 'utf-8')).toBe('TOKEN=secret');
  });

  it('rejects ambiguous and overlapping patch anchors without partial writes', async () => {
    const target = path.join(workspace, 'overlap.txt');
    await writeFile(target, 'abcd repeat repeat');
    const patch = createFilePatchTool();
    const ambiguous = await patch.execute({
      path: 'overlap.txt', edits: [{ old_string: 'repeat', new_string: 'once' }],
    }, { cwd: workspace, userId: 'u1', sessionId: 's1' });
    const overlapping = await patch.execute({
      path: 'overlap.txt', edits: [
        { old_string: 'abc', new_string: 'x' },
        { old_string: 'bcd', new_string: 'y' },
      ],
    }, { cwd: workspace, userId: 'u1', sessionId: 's1' });
    expect(ambiguous.error).toContain('ambiguous');
    expect(overlapping.error).toContain('overlap');
    expect(await readFile(target, 'utf-8')).toBe('abcd repeat repeat');
  });

  it('cancels a pending file patch before any write', async () => {
    const target = path.join(workspace, 'cancel.txt');
    await writeFile(target, 'before');
    const controller = new AbortController();
    controller.abort(new Error('cancelled by user'));
    const result = await createFilePatchTool().execute({
      path: 'cancel.txt',
      edits: [{ old_string: 'before', new_string: 'after' }],
    }, { cwd: workspace, userId: 'u1', sessionId: 's1', signal: controller.signal });

    expect(result.error).toBe('cancelled by user');
    expect(await readFile(target, 'utf-8')).toBe('before');
  });

  it('honors negative search globs while retaining per-file Read restrictions', async () => {
    await mkdir(path.join(workspace, 'excluded'));
    await writeFile(path.join(workspace, 'visible.txt'), 'needle');
    await writeFile(path.join(workspace, 'denied.txt'), 'needle');
    await writeFile(path.join(workspace, 'excluded', 'hidden.txt'), 'needle');
    const result = await createGrepTool(file => !file.endsWith('denied.txt')).execute(
      { pattern: 'needle', glob: '!**/excluded/**', output_mode: 'content' },
      { cwd: workspace, userId: 'u1', sessionId: 's1' },
    );
    expect(result.error).toBeUndefined();
    expect(result.data.matches).toHaveLength(1);
    expect(result.data.matches[0]).toMatch(/(?:^|[\\/])visible\.txt:1:needle$/);
  });

  it('bounds generated search lines and reports truncated glob results', async () => {
    await writeFile(path.join(workspace, 'long.txt'), 'needle' + 'x'.repeat(10000));
    const context = { cwd: workspace, userId: 'u1', sessionId: 's1' };
    const grep = await createGrepTool().execute({ pattern: 'needle', glob: 'long.txt', output_mode: 'content' }, context);
    expect(grep.error).toBeUndefined();
    expect(grep.data.matches[0]).toContain('Omitted long matching line');
    expect(grep.data.matches[0].length).toBeLessThan(500);
    await Promise.all(Array.from({ length: 101 }, (_, i) =>
      writeFile(path.join(workspace, 'match-' + i + '.txt'), 'sample')));
    const glob = await createGlobTool().execute({ pattern: 'match-*.txt' }, context);
    expect(glob.error).toBeUndefined();
    expect(glob.data).toMatchObject({ count: 100, truncated: true });
    expect(glob.data.files).toHaveLength(100);
    const discovery = await createGlobTool().execute({ pattern: 'match-*.txt' }, { ...context, referenceDiscovery: true });
    expect(discovery.data.files).toHaveLength(101);
    expect(discovery.data.truncated).toBeUndefined();
  });

  it('pages Grep results and supports filenames, counts, case and line-number controls', async () => {
    const cwd = await import('node:fs/promises').then(fs => fs.realpath(workspace));
    const ctx = { cwd, userId: 'u1', sessionId: 's1' };
    await writeFile(path.join(cwd, 'a.txt'), 'needle\nNEEDLE');
    await writeFile(path.join(cwd, 'b.txt'), 'needle');
    await writeFile(path.join(cwd, 'denied.txt'), 'needle');
    const tool = createGrepTool(file => !file.endsWith('denied.txt'));
    expect(await tool.execute({ pattern: 'needle', output_mode: 'files_with_matches', head_limit: 1 }, ctx)).toMatchObject({
      data: { matches: ['a.txt'], truncated: true, nextOffset: 1 },
    });
    expect(await tool.execute({ pattern: 'needle', output_mode: 'files_with_matches', head_limit: 1, offset: 1 }, ctx)).toMatchObject({
      data: { matches: ['b.txt'], count: 1 },
    });
    expect(await tool.execute({ pattern: 'needle', output_mode: 'count', '-i': true }, ctx)).toMatchObject({
      data: { matches: ['a.txt:2', 'b.txt:1'] },
    });
    expect(await tool.execute({ pattern: 'needle', output_mode: 'content', '-n': false }, ctx)).toMatchObject({
      data: { matches: ['a.txt:needle', 'b.txt:needle'] },
    });
  });

  it('applies Grep ignore rules but retains Glob discovery and Read policy', async () => {
    const cwd = await import('node:fs/promises').then(fs => fs.realpath(workspace));
    const ctx = { cwd, userId: 'u1', sessionId: 's1' };
    await writeFile(path.join(cwd, '.gitignore'), 'generated/\n');
    await writeFile(path.join(cwd, '.rgignore'), 'noise.txt\n');
    await mkdir(path.join(cwd, 'generated'));
    await writeFile(path.join(cwd, 'generated', 'bundle.txt'), 'needle');
    await writeFile(path.join(cwd, 'noise.txt'), 'needle');
    await writeFile(path.join(cwd, 'visible.txt'), 'needle');
    await writeFile(path.join(cwd, 'denied.txt'), 'needle');
    const canRead = (file: string) => !file.endsWith('denied.txt');
    expect(await createGrepTool(canRead).execute({ pattern: 'needle' }, ctx))
      .toMatchObject({ data: { matches: ['visible.txt'], mode: 'files_with_matches' } });
    expect(await createGlobTool(canRead).execute({ pattern: '**/*.txt' }, ctx))
      .toMatchObject({ data: { files: ['generated/bundle.txt', 'noise.txt', 'visible.txt'] } });
  });

  it('matches basename globs recursively and accepts multiple includes and excludes', async () => {
    const cwd = await import('node:fs/promises').then(fs => fs.realpath(workspace));
    const ctx = { cwd, userId: 'u1', sessionId: 's1' };
    await mkdir(path.join(cwd, 'nested'));
    await writeFile(path.join(cwd, 'a.ts'), 'needle');
    await writeFile(path.join(cwd, 'nested', 'b.ts'), 'needle');
    await writeFile(path.join(cwd, 'nested', 'c.js'), 'needle');
    await writeFile(path.join(cwd, 'nested', 'skip.ts'), 'needle');
    const result = await createGrepTool().execute({ pattern: 'needle', glob: '*.ts,*.js !skip.ts' }, ctx);
    expect(result.error).toBeUndefined();
    expect(result.data.matches.map((file: string) => file.split(path.sep).join('/')))
      .toEqual(['a.ts', 'nested/b.ts', 'nested/c.js']);
  });

  it('inherits workspace and nested ignore rules when searching a subdirectory', async () => {
    const cwd = await import('node:fs/promises').then(fs => fs.realpath(workspace));
    const ctx = { cwd, userId: 'u1', sessionId: 's1' };
    await mkdir(path.join(cwd, 'app', 'dist'), { recursive: true });
    await mkdir(path.join(cwd, 'app', 'nested'));
    await writeFile(path.join(cwd, '.gitignore'), 'dist/\n');
    await writeFile(path.join(cwd, 'app', 'nested', '.ignore'), 'generated.txt\n');
    await writeFile(path.join(cwd, 'app', 'dist', 'bundle.txt'), 'needle');
    await writeFile(path.join(cwd, 'app', 'nested', 'generated.txt'), 'needle');
    await writeFile(path.join(cwd, 'app', 'nested', 'source.txt'), 'needle');
    const result = await createGrepTool().execute({ pattern: 'needle', path: 'app' }, ctx);
    expect(result.error).toBeUndefined();
    expect(result.data.matches.map((file: string) => file.split(path.sep).join('/'))).toEqual(['app/nested/source.txt']);
  });

  it('supports reference context, multiline and native file-type filters', async () => {
    const cwd = await import('node:fs/promises').then(fs => fs.realpath(workspace));
    const ctx = { cwd, userId: 'u1', sessionId: 's1' };
    await writeFile(path.join(cwd, 'a.ts'), 'before\nstruct {\nfield\n}\nafter\n');
    await writeFile(path.join(cwd, 'b.txt'), 'struct {\nfield\n}\n');
    const tool = createGrepTool();
    const multi = await tool.execute({ pattern: 'struct .*field', multiline: true, type: 'ts', output_mode: 'content' }, ctx);
    expect(multi.error).toBeUndefined();
    expect(multi.data.matches).toEqual(['a.ts:2:struct {', 'a.ts:3:field']);
    const context = await tool.execute({ pattern: 'field', glob: '*.ts', output_mode: 'content', context: 1 }, ctx);
    expect(context.error).toBeUndefined();
    expect(context.data.matches).toEqual(['a.ts:2-struct {', 'a.ts:3:field', 'a.ts:4-}']);
    expect(tool.inputSchema.safeParse({ pattern: 'field', limit: 1 }).success).toBe(false);
    expect((await tool.execute({ pattern: 'field', head_limit: 0 }, ctx)).error).toBeUndefined();
  });

  it('searches patterns without invoking a shell', async () => {
    await writeFile(path.join(workspace, 'sample.txt'), 'needle here\n');
    const marker = path.join(outside, 'injected');
    const result = await createGrepTool().execute(
      { pattern: `needle'; touch ${marker}; echo '` },
      { cwd: workspace, userId: 'u1', sessionId: 's1' },
    );
    expect(result.error).toBeUndefined();
    expect(result.data.matches).toEqual([]);
    await expect(import('node:fs/promises').then(({ access }) => access(marker))).rejects.toThrow();
  });
});


it('permits literal git diff template pathspecs without weakening credential checks', () => {
  const security = new SecurityEngine(process.cwd());
  expect(security.auditCommand('git diff -- .env.example apps/gateway/prisma/schema.prisma').allowed).toBe(true);
  expect(security.auditCommand('git diff -- config/.env.sample .env.template').allowed).toBe(true);
  for (const command of [
    'git diff -- .env.example .env',
    'git diff -- .env.example.local',
    'git diff -- .env.example; cat .env',
    'git diff -- .env.example*',
    'git diff -- .env.example/secret',
    'git diff -- ../.env.example',
    'cat .env',
  ]) expect(security.auditCommand(command).allowed, command).toBe(false);
});


it('checks the actual Bash template path, including symlink targets and compound commands', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ocean-template-diff-'));
  try {
    const security = new SecurityEngine(root);
    expect(security.environmentTemplateDiffPaths("git diff -- '.env.example'")).toEqual(['.env.example']);
    expect(security.auditCommand('git diff -- .env/.env.example').allowed).toBe(false);
    expect(security.auditCommand('git diff -- .env.example && echo safe').allowed).toBe(false);
    await writeFile(path.join(root, '.env'), 'secret');
    await symlink(path.join(root, '.env'), path.join(root, '.env.example'));
    await expect(security.resolveReadablePath('.env.example')).rejects.toThrow('credential-like');
    const { createBashTool } = await import('@ocean/local-tools/tools/core-tools.js');
    const result = await createBashTool().execute({ command: 'git diff -- .env.example' }, { cwd: root, userId: 'u', sessionId: 's' });
    expect(result.error).toContain('credential-like');
  } finally { await rm(root, { recursive: true, force: true }); }
});
