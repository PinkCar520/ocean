import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diffCardSchema } from '@ocean/contracts';
import {
  buildDiffCard,
  createBoundWorkspaceReader,
  createCodeReadTools,
  type CodeReadDb,
} from './code-read.tools';
import type { Tool, ToolContext } from './tool.types';

const ctx: ToolContext = { runId: 'run-1', userId: 'user-1' };

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

describe('code read tools against a real git repository', () => {
  let repoPath: string;
  let db: CodeReadDb & {
    codeDiff: { create: jest.Mock };
    session: { findFirst: jest.Mock };
    membership: { findUnique: jest.Mock };
    codeRepository: { findUnique: jest.Mock };
  };
  let tools: Map<string, Tool>;

  function sessionRow(overrides: Record<string, unknown> = {}) {
    return {
      bindingEnvironment: 'cloud',
      bindingBranch: 'feature',
      bindingRepository: {
        id: 'repo-1',
        name: 'fixture',
        path: repoPath,
        defaultBranch: 'main',
        spaceId: 'code',
      },
      ...overrides,
    };
  }

  beforeAll(() => {
    repoPath = mkdtempSync(join(tmpdir(), 'ocean-code-read-'));
    git(repoPath, 'init', '-b', 'main');
    git(repoPath, 'config', 'user.email', 'test@example.com');
    git(repoPath, 'config', 'user.name', 'Test');
    mkdirSync(join(repoPath, 'src'));
    writeFileSync(join(repoPath, 'src/a.ts'), 'export const a = 1;\n');
    writeFileSync(join(repoPath, 'src/b.md'), '# hello needle\n');
    writeFileSync(join(repoPath, 'del.txt'), 'to be deleted\n');
    writeFileSync(
      join(repoPath, 'many.txt'),
      Array.from({ length: 250 }, (_, i) => `needle line ${i}`).join('\n'),
    );
    writeFileSync(join(repoPath, 'big.txt'), 'x'.repeat(300 * 1024));
    writeFileSync(join(repoPath, 'bin.dat'), Buffer.from([0, 1, 2, 0, 3]));
    writeFileSync(join(repoPath, '.DS_Store'), 'junk');
    writeFileSync(join(repoPath, '.gitignore'), 'generated/\n*.log\n!keep.log\n');
    writeFileSync(
      join(repoPath, 'logo.png'),
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
        'base64',
      ),
    );
    git(repoPath, 'add', '-A');
    git(repoPath, 'commit', '-m', 'main commit');

    git(repoPath, 'checkout', '-b', 'feature');
    writeFileSync(join(repoPath, 'src/a.ts'), 'export const a = 2;\n');
    writeFileSync(join(repoPath, 'src/c.ts'), 'export const c = 3;\n');
    writeFileSync(join(repoPath, 'bin2.dat'), Buffer.from([9, 0, 9]));
    writeFileSync(join(repoPath, 'src/needle.txt'), 'export const n = 1;\n');
    mkdirSync(join(repoPath, 'generated'), { recursive: true });
    writeFileSync(join(repoPath, 'generated/needle.txt'), 'ignored\n');
    mkdirSync(join(repoPath, 'node_modules/pkg'), { recursive: true });
    writeFileSync(join(repoPath, 'node_modules/pkg/needle.txt'), 'dep\n');
    writeFileSync(join(repoPath, 'keep.log'), 'keep\n');
    writeFileSync(join(repoPath, 'drop.log'), 'drop\n');
    git(repoPath, 'add', '-f', 'generated/needle.txt',
      'node_modules/pkg/needle.txt', 'keep.log', 'drop.log');
    git(repoPath, 'rm', '-q', 'del.txt');
    git(repoPath, 'mv', 'src/b.md', 'src/b2.md');
    git(repoPath, 'add', '-A');
    git(repoPath, 'commit', '-m', 'feature commit');
  });

  afterAll(() => {
    rmSync(repoPath, { recursive: true, force: true });
  });

  beforeEach(() => {
    db = {
      agentRun: {
        findUnique: jest
          .fn()
          .mockResolvedValue({
            userId: 'user-1',
            metadata: { sessionId: 'session-1' },
          }),
      },
      session: { findFirst: jest.fn().mockResolvedValue(sessionRow()) },
      codeRepository: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'repo-1',
          name: 'fixture',
          path: repoPath,
          defaultBranch: 'main',
          spaceId: 'code',
        }),
      },
      membership: {
        findUnique: jest.fn().mockResolvedValue({ id: 'membership-1', status: 'active' }),
      },
      codeDiff: {
        create: jest.fn().mockResolvedValue({ id: 'diff-1' }),
      },
    } as never;
    tools = new Map(createCodeReadTools(db).map((tool) => [tool.name, tool]));
  });

  it('code.read reads the bound branch by default and honors branch override', async () => {
    await expect(
      tools.get('code.read')!.execute({ path: 'src/c.ts' }, ctx),
    ).resolves.toMatchObject({
      path: 'src/c.ts',
      branch: 'feature',
      content: 'export const c = 3;\n',
      truncated: false,
    });
    await expect(
      tools
        .get('code.read')!
        .execute({ path: 'src/c.ts', branch: 'main' }, ctx),
    ).resolves.toMatchObject({ error: { code: 'PATH_NOT_FOUND' } });
  });

  it('code.read rejects path traversal and absolute paths', async () => {
    for (const path of ['../secret', 'src/../../secret', '/etc/passwd', 'a\\b']) {
      await expect(
        tools.get('code.read')!.execute({ path }, ctx),
      ).resolves.toMatchObject({ error: { code: 'INVALID_PATH' } });
    }
  });

  it('rejects branch option injection', async () => {
    for (const branch of ['-x', '--upload-pack=touch pwned', 'a..b', 'a:b']) {
      await expect(
        tools.get('code.read')!.execute({ path: 'src/a.ts', branch }, ctx),
      ).resolves.toMatchObject({ error: { code: 'INVALID_BRANCH' } });
    }
  });

  it('reports BRANCH_NOT_FOUND for a deleted branch', async () => {
    await expect(
      tools
        .get('code.read')!
        .execute({ path: 'src/a.ts', branch: 'gone' }, ctx),
    ).resolves.toMatchObject({ error: { code: 'BRANCH_NOT_FOUND' } });
  });

  it('code.read truncates at 256KB and flags binary files', async () => {
    const big = (await tools
      .get('code.read')!
      .execute({ path: 'big.txt' }, ctx)) as {
      content: string;
      truncated: boolean;
      sizeBytes: number;
    };
    expect(big.truncated).toBe(true);
    expect(big.sizeBytes).toBe(300 * 1024);
    expect(Buffer.byteLength(big.content)).toBeLessThanOrEqual(256 * 1024);
    await expect(
      tools.get('code.read')!.execute({ path: 'bin.dat' }, ctx),
    ).resolves.toMatchObject({ binary: true });
  });

  it('url-only repository returns REPOSITORY_NOT_MATERIALIZED', async () => {
    db.session.findFirst.mockResolvedValue(
      sessionRow({
        bindingRepository: {
          id: 'repo-1',
          name: 'fixture',
          path: null,
          defaultBranch: 'main',
          spaceId: 'code',
        },
      }),
    );
    await expect(
      tools.get('code.read')!.execute({ path: 'src/a.ts' }, ctx),
    ).resolves.toMatchObject({
      error: { code: 'REPOSITORY_NOT_MATERIALIZED' },
    });
    await expect(tools.get('code.diff')!.execute({}, ctx)).resolves.toMatchObject(
      { error: { code: 'REPOSITORY_NOT_MATERIALIZED' } },
    );
  });

  it('requires a cloud binding and current space membership', async () => {
    db.session.findFirst.mockResolvedValue(
      sessionRow({ bindingEnvironment: 'local', bindingRepository: null }),
    );
    await expect(
      tools.get('code.grep')!.execute({ pattern: 'needle' }, ctx),
    ).resolves.toMatchObject({ error: { code: 'NO_CLOUD_BINDING' } });

    db.session.findFirst.mockResolvedValue(sessionRow());
    db.membership.findUnique.mockResolvedValue(null);
    await expect(
      tools.get('code.grep')!.execute({ pattern: 'needle' }, ctx),
    ).resolves.toMatchObject({ error: { code: 'SPACE_ACCESS_DENIED' } });
  });

  it('code.grep caps hits at 200 and flags truncation', async () => {
    const result = (await tools
      .get('code.grep')!
      .execute({ pattern: 'needle' }, ctx)) as {
      hits: Array<{ path: string; lineNumber: number; content: string }>;
      truncated: boolean;
    };
    expect(result.hits).toHaveLength(200);
    expect(result.truncated).toBe(true);
    expect(result.hits[0]).toMatchObject({ path: expect.any(String) });

    const scoped = (await tools
      .get('code.grep')!
      .execute({ pattern: 'needle', path: 'src/b2.md' }, ctx)) as {
      hits: unknown[];
      truncated: boolean;
    };
    expect(scoped.hits).toHaveLength(1);
    expect(scoped.truncated).toBe(false);

    await expect(
      tools.get('code.grep')!.execute({ pattern: 'absent-string' }, ctx),
    ).resolves.toMatchObject({ hits: [], truncated: false });
  });

  it('code.glob matches paths and basenames', async () => {
    await expect(
      tools.get('code.glob')!.execute({ pattern: 'src/**/*.ts' }, ctx),
    ).resolves.toMatchObject({ paths: ['src/a.ts', 'src/c.ts'] });
    await expect(
      tools.get('code.glob')!.execute({ pattern: '*.md' }, ctx),
    ).resolves.toMatchObject({ paths: ['src/b2.md'] });
  });

  it('code.diff returns diff card data and persists a CodeDiff record', async () => {
    const result = await tools.get('code.diff')!.execute({}, ctx);
    const card = diffCardSchema.parse(result);
    expect(card.diffId).toBe('diff-1');
    expect(card.baseRef).toBe('main');
    expect(card.headRef).toBe('feature');
    expect(card.repositoryLabel).toBe('fixture');

    const byPath = new Map(card.files.map((file) => [file.path, file]));
    expect(byPath.get('src/a.ts')?.status).toBe('modified');
    expect(byPath.get('src/a.ts')?.hunks[0].lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'deletion', content: 'export const a = 1;' }),
        expect.objectContaining({ type: 'addition', content: 'export const a = 2;' }),
      ]),
    );
    expect(byPath.get('src/c.ts')?.status).toBe('added');
    expect(byPath.get('del.txt')?.status).toBe('deleted');
    expect(byPath.get('src/b2.md')).toMatchObject({
      status: 'renamed',
      previousPath: 'src/b.md',
    });
    expect(byPath.get('bin2.dat')).toMatchObject({ binary: true, hunks: [] });

    const additions = card.files.reduce((sum, f) => sum + f.additions, 0);
    const deletions = card.files.reduce((sum, f) => sum + f.deletions, 0);
    expect(card.totalAdditions).toBe(additions);
    expect(card.totalDeletions).toBe(deletions);
    expect(db.codeDiff.create).toHaveBeenCalledWith({
      data: {
        repositoryId: 'repo-1',
        baseRef: 'main',
        headRef: 'feature',
        filesChanged: card.files.length,
        additions,
        deletions,
      },
      select: { id: true },
    });
  });

  it('bound workspace reader lists one level and reads files (A7 user surface)', async () => {
    const reader = createBoundWorkspaceReader(db);
    const root = await reader.listBoundFiles('user-1', 'session-1', '');
    expect(root).toMatchObject({ branch: 'feature', repository: 'fixture' });
    if ('error' in root) throw new Error(root.error.code);
    expect(root.entries).toContainEqual(
      expect.objectContaining({ name: 'src', path: 'src', kind: 'directory' }),
    );
    // System files never listed; dot files (project config) are.
    const rootNames = root.entries.map((entry) => entry.name);
    expect(rootNames).not.toContain('.DS_Store');
    expect(rootNames).toContain('.gitignore');
    expect(root.entries[0].kind).toBe('directory');
    expect(rootNames).toContain('src');
    const image = await reader.readBoundFile('user-1', 'session-1', 'logo.png');
    if ('error' in image) throw new Error(image.error.code);
    expect(image.mediaType).toBe('image/png');
    expect(image.dataUrl).toMatch(/^data:image\/png;base64,/);
    expect(image.truncated).toBe(false);
    const src = await reader.listBoundFiles('user-1', 'session-1', 'src');
    if ('error' in src) throw new Error(src.error.code);
    expect(src.entries.map((entry) => entry.path)).toContain('src/a.ts');
    await expect(
      reader.readBoundFile('user-1', 'session-1', 'src/a.ts'),
    ).resolves.toMatchObject({ content: 'export const a = 2;\n', binary: false });
    await expect(
      reader.listBoundFiles('user-1', 'session-1', '../outside'),
    ).resolves.toMatchObject({ error: { code: 'INVALID_PATH' } });
    await expect(
      reader.readBoundFile('user-1', 'session-1', '../../etc/passwd'),
    ).resolves.toMatchObject({ error: { code: 'INVALID_PATH' } });
  });

  it('bound workspace search ignores gitignore/common dirs, toggle off finds all', async () => {
    const reader = createBoundWorkspaceReader(db);
    const result = await reader.searchBoundFiles('user-1', 'session-1', {
      query: 'needle', respectIgnore: true, showDotFiles: true,
    });
    if ('error' in result) throw new Error(result.error.code);
    const paths = result.entries.map((entry) => entry.path);
    expect(paths).toContain('src/needle.txt');
    expect(paths).toContain('src');
    expect(paths.some((path) => path.includes('node_modules'))).toBe(false);
    expect(paths.some((path) => path.includes('generated'))).toBe(false);
    expect(result.truncated).toBe(false);

    const logs = await reader.searchBoundFiles('user-1', 'session-1', {
      query: '.log', respectIgnore: true, showDotFiles: true,
    });
    if ('error' in logs) throw new Error(logs.error.code);
    expect(logs.entries.filter((e) => e.kind === 'file')
      .map((e) => e.path)).toEqual(['keep.log']);

    const all = await reader.searchDraftRepositoryFiles(
      'user-1', 'repo-1', 'feature',
      { query: 'needle', respectIgnore: false, showDotFiles: true },
    );
    if ('error' in all) throw new Error(all.error.code);
    const allPaths = all.entries.map((entry) => entry.path);
    expect(allPaths).toContain('node_modules/pkg/needle.txt');
    expect(allPaths).toContain('generated/needle.txt');
  });

  it('code.edit proposes a diff without modifying the repository', async () => {
    const edit = tools.get('code.edit')!;
    expect(edit.effect).toBe('non-idempotent-write');
    const result = await edit.execute(
      { path: 'src/a.ts', oldText: 'export const a = 2;', newText: 'export const a = 3;' },
      ctx,
    ) as Record<string, unknown>;
    expect(diffCardSchema.parse(result)).toMatchObject({
      diffId: 'diff-1',
      proposal: true,
      baseRef: 'feature',
      headRef: 'feature',
      totalAdditions: 1,
      totalDeletions: 1,
    });
    expect(db.codeDiff.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        repositoryId: 'repo-1', filesChanged: 1,
      }),
    }));
    // Proposal only: the bound branch content is unchanged.
    await expect(
      tools.get('code.read')!.execute({ path: 'src/a.ts' }, ctx),
    ).resolves.toMatchObject({ content: 'export const a = 2;\n' });
  });

  it('code.edit rejects missing, ambiguous, binary and escaping edits', async () => {
    const edit = tools.get('code.edit')!;
    await expect(edit.execute(
      { path: 'src/a.ts', oldText: 'nope', newText: 'x' }, ctx,
    )).resolves.toMatchObject({ error: { code: 'OLD_TEXT_NOT_FOUND' } });
    await expect(edit.execute(
      { path: 'many.txt', oldText: 'needle line', newText: 'x' }, ctx,
    )).resolves.toMatchObject({ error: { code: 'OLD_TEXT_NOT_UNIQUE' } });
    await expect(edit.execute(
      { path: 'bin2.dat', oldText: 'x', newText: 'y' }, ctx,
    )).resolves.toMatchObject({ error: { code: 'BINARY_FILE' } });
    await expect(edit.execute(
      { path: '../secret', oldText: 'x', newText: 'y' }, ctx,
    )).resolves.toMatchObject({ error: { code: 'INVALID_PATH' } });
    await expect(edit.execute(
      { path: 'src/a.ts', oldText: 'same', newText: 'same' }, ctx,
    )).resolves.toMatchObject({ error: { code: 'NO_CHANGE' } });
    expect(db.codeDiff.create).not.toHaveBeenCalled();
  });

  it('draft repository reader reads the picked repo/branch without a session', async () => {
    const reader = createBoundWorkspaceReader(db);
    const root = await reader.listDraftRepositoryFiles(
      'user-1', 'repo-1', 'feature', '');
    expect(root).toMatchObject({ branch: 'feature', repository: 'fixture' });
    if ('error' in root) throw new Error(root.error.code);
    expect(root.entries.map((entry) => entry.path)).toContain('src');
    await expect(
      reader.readDraftRepositoryFile('user-1', 'repo-1', 'feature', 'src/a.ts'),
    ).resolves.toMatchObject({ content: 'export const a = 2;\n' });
    // No branch picked: the repository default branch.
    await expect(
      reader.readDraftRepositoryFile('user-1', 'repo-1', undefined, 'src/a.ts'),
    ).resolves.toMatchObject({ branch: 'main', content: 'export const a = 1;\n' });
    // Same guards as the bound surface: path, branch, existence.
    await expect(
      reader.listDraftRepositoryFiles('user-1', 'repo-1', 'feature', '../x'),
    ).resolves.toMatchObject({ error: { code: 'INVALID_PATH' } });
    await expect(
      reader.listDraftRepositoryFiles('user-1', 'repo-1', '--upload-pack=x', ''),
    ).resolves.toMatchObject({ error: { code: 'INVALID_BRANCH' } });
    db.codeRepository.findUnique.mockResolvedValue(null);
    await expect(
      reader.listDraftRepositoryFiles('user-1', 'gone', undefined, ''),
    ).resolves.toMatchObject({ error: { code: 'REPOSITORY_NOT_FOUND' } });
  });

  it('draft repository reader rechecks space membership', async () => {
    db.membership.findUnique.mockResolvedValue(null);
    const reader = createBoundWorkspaceReader(db);
    await expect(
      reader.listDraftRepositoryFiles('user-1', 'repo-1', undefined, ''),
    ).resolves.toMatchObject({ error: { code: 'SPACE_ACCESS_DENIED' } });
  });

  it('bound changes: branch compares bound branch vs base, working tree states shared checkout', async () => {
    const reader = createBoundWorkspaceReader(db);
    const branch = await reader.listBoundChanges(
      'user-1', 'session-1', 'branch');
    expect(branch).toMatchObject({
      git: true, branch: 'feature', defaultBranch: 'main', scope: 'branch',
    });
    if (!('files' in branch)) throw new Error('expected snapshot');
    const paths = branch.files.map((file) => file.path);
    expect(paths).toContain('src/a.ts');
    expect(paths).toContain('src/c.ts');
    expect(branch.files.every((file) => file.group === 'branch')).toBe(true);
    await expect(reader.listBoundChanges(
      'user-1', 'session-1', 'working-tree')).resolves.toMatchObject({
      git: true, reason: 'shared-checkout', files: [],
    });
    await expect(reader.revertBoundChange('user-1', 'session-1'))
      .resolves.toMatchObject({ error: { code: 'REVERT_UNAVAILABLE' } });
    const draft = await reader.listDraftRepositoryChanges(
      'user-1', 'repo-1', 'feature', 'branch');
    expect(draft).toMatchObject({ git: true, scope: 'branch' });
  });

  it('bound workspace reader rechecks space membership', async () => {
    db.membership.findUnique.mockResolvedValue(null);
    const reader = createBoundWorkspaceReader(db);
    await expect(
      reader.listBoundFiles('user-1', 'session-1', ''),
    ).resolves.toMatchObject({ error: { code: 'SPACE_ACCESS_DENIED' } });
  });
});

describe('buildDiffCard truncation', () => {
  it('files over the per-file line cap keep stats only and flag truncated', () => {
    const patchLines = Array.from({ length: 250 }, (_, i) => `+line ${i}`);
    const card = buildDiffCard({
      repositoryLabel: 'fixture',
      branch: 'feature',
      baseRef: 'main',
      headRef: 'feature',
      numstat: '250\t0\thuge.ts\0',
      nameStatus: 'M\0huge.ts\0',
      patch: [
        'diff --git a/huge.ts b/huge.ts',
        '--- a/huge.ts',
        '+++ b/huge.ts',
        '@@ -0,0 +1,250 @@',
        ...patchLines,
      ].join('\n'),
    });
    expect(card.files[0]).toMatchObject({
      path: 'huge.ts',
      additions: 250,
      hunks: [],
      truncated: true,
    });
    expect(card.truncated).toBe(true);
    expect(card.totalAdditions).toBe(250);
  });

  it('files beyond the 50-file hunk budget keep stats only', () => {
    const names = Array.from({ length: 55 }, (_, i) => `f${i}.ts`);
    const card = buildDiffCard({
      repositoryLabel: 'fixture',
      branch: 'feature',
      baseRef: 'main',
      headRef: 'feature',
      numstat: names.map((name) => `1\t0\t${name}`).join('\0') + '\0',
      nameStatus: names.map((name) => `A\0${name}`).join('\0') + '\0',
      patch: names
        .map(
          (name) =>
            `diff --git a/${name} b/${name}\n--- /dev/null\n+++ b/${name}\n@@ -0,0 +1 @@\n+x`,
        )
        .join('\n'),
    });
    expect(card.files).toHaveLength(55);
    expect(card.files[49].truncated).toBe(false);
    expect(card.files[50]).toMatchObject({ hunks: [], truncated: true });
    expect(card.truncated).toBe(true);
  });
});
