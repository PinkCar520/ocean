import { describe, expect, it } from 'vitest';
import type { LocalWorkspaceEntry } from './local-session';
import {
  ancestorDirs, classifyFilesError, DEFAULT_FILE_TREE_POSITION,
  entryIconKind, FILE_TREE_POSITIONS, fileIconKind,
  fileLanguage, filePreviewKind, filterTreePaths, firstTreeFilterMatch,
  hasVisibleTreeChild, isDotEntryName, isPackageDirName,
  isSystemEntryName, neighborAfterClose, tabTitle,
  visibleEntries,
} from './files-pane';

const entry = (
  name: string,
  kind: LocalWorkspaceEntry['kind'] = 'file',
): LocalWorkspaceEntry => ({ name, path: name, kind });

describe('files pane entry caliber', () => {
  it('never shows system files, whatever the dot-file toggle says', () => {
    const entries = [
      entry('.DS_Store'), entry('Thumbs.db'), entry('desktop.ini'),
      entry('._icon.png'), entry('.git', 'directory'),
      entry('src', 'directory'), entry('a.ts'),
    ];
    expect(visibleEntries(entries).map((e) => e.name))
      .toEqual(['src', 'a.ts']);
    expect(visibleEntries(entries, { showDotFiles: true }).map((e) => e.name))
      .toEqual(['src', 'a.ts']);
    expect(isSystemEntryName('.DS_Store')).toBe(true);
    expect(isSystemEntryName('.gitignore')).toBe(false);
  });

  it('shows dot files by default and hides them on toggle', () => {
    const entries = [
      entry('.gitignore'), entry('.env'), entry('.github', 'directory'),
      entry('README.md'),
    ];
    expect(visibleEntries(entries).map((e) => e.name))
      .toEqual(['.github', '.env', '.gitignore', 'README.md']);
    expect(visibleEntries(entries, { showDotFiles: false }).map((e) => e.name))
      .toEqual(['README.md']);
    expect(isDotEntryName('.env')).toBe(true);
    expect(isDotEntryName('.DS_Store')).toBe(false);
  });

  it('sorts directories first, then natural name order; packages are leaves', () => {
    const entries = [
      entry('file10.ts'), entry('file2.ts'), entry('Zeta', 'directory'),
      entry('alpha', 'directory'), entry('App.xcodeproj', 'directory'),
      entry('b.ts'),
    ];
    expect(visibleEntries(entries).map((e) => e.name)).toEqual([
      'alpha', 'Zeta', 'App.xcodeproj', 'b.ts', 'file2.ts', 'file10.ts',
    ]);
    expect(isPackageDirName('App.xcodeproj')).toBe(true);
    expect(isPackageDirName('src')).toBe(false);
    expect(entryIconKind(entry('App.xcodeproj', 'directory'), true))
      .toBe('package');
  });

  it('classifies icons by type, not one generic file', () => {
    expect(fileIconKind('README.md')).toBe('markdown');
    expect(fileIconKind('logo.PNG')).toBe('image');
    expect(fileIconKind('main.tsx')).toBe('code');
    expect(fileIconKind('package.json')).toBe('config');
    expect(fileIconKind('pnpm-lock.yaml')).toBe('lockfile');
    expect(fileIconKind('.env.local')).toBe('secret');
    expect(fileIconKind('.gitignore')).toBe('git');
    expect(fileIconKind('archive.zip')).toBe('archive');
    expect(fileIconKind('notes.txt')).toBe('text');
    expect(fileIconKind('mystery.qqq')).toBe('generic');
    expect(entryIconKind(entry('src', 'directory'), false)).toBe('folder');
    expect(entryIconKind(entry('src', 'directory'), true)).toBe('folder-open');
    expect(entryIconKind(entry('link', 'symlink'), false)).toBe('symlink');
  });

  it('splits preview facets: markdown, image, code, text, binary', () => {
    expect(filePreviewKind('docs/a.md', false)).toBe('markdown');
    expect(filePreviewKind('img/a.png', true)).toBe('image');
    expect(filePreviewKind('src/a.ts', false)).toBe('code');
    expect(filePreviewKind('a.txt', false)).toBe('text');
    expect(filePreviewKind('a.dat', true)).toBe('binary');
    expect(fileLanguage('src/a.tsx')).toBe('tsx');
    expect(fileLanguage('a.unknownext')).toBe('text');
  });

  it('expands only the ancestor chain of an opened file', () => {
    expect(ancestorDirs('a/b/c/file.ts')).toEqual(['a', 'a/b', 'a/b/c']);
    expect(ancestorDirs('file.ts')).toEqual([]);
  });

  it('disambiguates same-name tabs and picks the close neighbor', () => {
    const paths = ['src/index.ts', 'lib/index.ts', 'src/app.ts'];
    expect(tabTitle('src/index.ts', paths))
      .toEqual({ name: 'index.ts', parent: 'src' });
    expect(tabTitle('src/app.ts', paths))
      .toEqual({ name: 'app.ts', parent: null });
    expect(neighborAfterClose(paths, 'lib/index.ts')).toBe('src/app.ts');
    expect(neighborAfterClose(paths, 'src/app.ts')).toBe('lib/index.ts');
    expect(neighborAfterClose(['only.ts'], 'only.ts')).toBeNull();
  });

  it('classifies empty/error reasons instead of one generic empty', () => {
    expect(classifyFilesError(Object.assign(new Error('x'), { code: 'EACCES' })))
      .toBe('no-permission');
    expect(classifyFilesError(new Error('Permission denied: /repo')))
      .toBe('no-permission');
    expect(classifyFilesError(new Error('Path not found: a/b')))
      .toBe('not-found');
    expect(classifyFilesError(new Error('boom'))).toBe('load-failed');
  });

});

describe('file tree position and name filter', () => {
  const at = (
    path: string,
    kind: LocalWorkspaceEntry['kind'] = 'file',
  ): LocalWorkspaceEntry => ({
    name: path.split('/').pop()!, path, kind,
  });
  const dirs: Record<string, LocalWorkspaceEntry[]> = {
    '': [
      at('src', 'directory'), at('docs', 'directory'),
      at('README.md'), at('.DS_Store'), at('.gitignore'),
    ],
    src: [at('src/components', 'directory'), at('src/index.ts')],
    'src/components': [
      at('src/components/FilePane.tsx'),
      at('src/components/ChangesPane.tsx'),
    ],
    docs: [at('docs/file-guide.md')],
  };

  it('offers left and right only, defaulting to left (no top)', () => {
    expect(FILE_TREE_POSITIONS).toEqual(['left', 'right']);
    expect(FILE_TREE_POSITIONS).not.toContain('top');
    expect(DEFAULT_FILE_TREE_POSITION).toBe('left');
  });

  it('filters by file name, case-insensitive, keeping ancestor context', () => {
    const result = filterTreePaths(dirs, 'filepane');
    expect(result?.matchCount).toBe(1);
    expect([...result!.visible].sort()).toEqual([
      '', 'src', 'src/components', 'src/components/FilePane.tsx',
    ]);
    // Ancestor directories auto-expand; siblings stay hidden.
    expect(hasVisibleTreeChild(dirs, result!.visible, 'src')).toBe(true);
    expect(hasVisibleTreeChild(
      dirs, result!.visible, 'src/components',
    )).toBe(true);
    expect(result!.visible.has('docs')).toBe(false);
    expect(result!.visible.has('README.md')).toBe(false);
  });

  it('shows the subtree of a directory whose name matches', () => {
    const result = filterTreePaths(dirs, 'components');
    expect(result?.matchCount).toBe(1);
    expect(result!.visible.has('src/components/FilePane.tsx')).toBe(true);
    expect(result!.visible.has('src/components/ChangesPane.tsx')).toBe(true);
    expect(result!.visible.has('src/index.ts')).toBe(false);
  });

  it('matches names only, never paths, and keeps the hidden caliber', () => {
    // "src/index" is a path fragment, not a file name.
    expect(filterTreePaths(dirs, 'src/index')?.matchCount).toBe(0);
    // System files stay excluded from search.
    expect(filterTreePaths(dirs, 'ds_store')?.matchCount).toBe(0);
    // Dot files follow the toggle, same as the unfiltered tree.
    expect(filterTreePaths(dirs, 'gitignore')?.matchCount).toBe(1);
    expect(filterTreePaths(dirs, 'gitignore', { showDotFiles: false })
      ?.matchCount).toBe(0);
  });

  it('reports no match as an empty result for the empty state', () => {
    const result = filterTreePaths(dirs, 'no-such-file');
    expect(result?.matchCount).toBe(0);
    expect([...result!.visible]).toEqual(['']);
  });

  it('clearing the query restores the full tree (null filter)', () => {
    expect(filterTreePaths(dirs, '')).toBeNull();
    expect(filterTreePaths(dirs, '   ')).toBeNull();
  });

  it('picks the first matching file in tree order for Enter', () => {
    expect(firstTreeFilterMatch(dirs, 'pane'))
      .toBe('src/components/ChangesPane.tsx');
    expect(firstTreeFilterMatch(dirs, 'components')).toBeNull();
    expect(firstTreeFilterMatch(dirs, '')).toBeNull();
  });
});
