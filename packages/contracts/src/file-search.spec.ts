import { describe, expect, it } from 'vitest';
import {
  assembleFileSearchResult, GitignoreMatcher,
} from './file-search.js';

describe('GitignoreMatcher', () => {
  it('ignores common dependency/build dirs without a .gitignore', () => {
    const matcher = new GitignoreMatcher();
    expect(matcher.isIgnored('node_modules', true)).toBe(true);
    expect(matcher.isIgnored('packages/ui/node_modules', true)).toBe(true);
    expect(matcher.isIgnored('packages/ui/node_modules/react/index.js', false)).toBe(true);
    expect(matcher.isIgnored('src/dist.ts', false)).toBe(false);
  });

  it('applies unanchored, anchored and dir-only patterns', () => {
    const matcher = new GitignoreMatcher(false);
    matcher.addFile('', '*.log\n/build\ntemp/\ndoc/*.txt\n');
    expect(matcher.isIgnored('a/b/c.log', false)).toBe(true);
    expect(matcher.isIgnored('build', true)).toBe(true);
    expect(matcher.isIgnored('sub/build', true)).toBe(false);
    expect(matcher.isIgnored('temp', true)).toBe(true);
    expect(matcher.isIgnored('temp', false)).toBe(false);
    expect(matcher.isIgnored('doc/a.txt', false)).toBe(true);
    expect(matcher.isIgnored('doc/sub/a.txt', false)).toBe(false);
    expect(matcher.isIgnored('other/doc/a.txt', false)).toBe(false);
  });

  it('supports **, character classes and negation', () => {
    const matcher = new GitignoreMatcher(false);
    matcher.addFile('', '**/generated/**\n*.log\n!keep.log\nfile[0-9].txt\n');
    expect(matcher.isIgnored('a/generated/x/y.ts', false)).toBe(true);
    expect(matcher.isIgnored('generated/x.ts', false)).toBe(true);
    expect(matcher.isIgnored('a/generated', true)).toBe(true);
    expect(matcher.isIgnored('a/keep.log', false)).toBe(false);
    expect(matcher.isIgnored('a/drop.log', false)).toBe(true);
    expect(matcher.isIgnored('file3.txt', false)).toBe(true);
    expect(matcher.isIgnored('filex.txt', false)).toBe(false);
  });

  it('nested .gitignore overrides shallower rules below its base', () => {
    const matcher = new GitignoreMatcher(false);
    matcher.addFile('', '*.log\n');
    matcher.addFile('packages/ui', '!keep.log\nlocal-only/\n');
    expect(matcher.isIgnored('packages/ui/keep.log', false)).toBe(false);
    expect(matcher.isIgnored('packages/api/keep.log', false)).toBe(true);
    expect(matcher.isIgnored('packages/ui/local-only', true)).toBe(true);
    expect(matcher.isIgnored('local-only', true)).toBe(false);
  });

  it('re-including under an ignored dir requires negating the dir', () => {
    const matcher = new GitignoreMatcher();
    matcher.addFile('', '!dist/keep.js\n');
    expect(matcher.isIgnored('dist/keep.js', false)).toBe(true);
    const reopened = new GitignoreMatcher();
    reopened.addFile('', '!dist/\n');
    expect(reopened.isIgnored('dist', true)).toBe(false);
    expect(reopened.isIgnored('dist/keep.js', false)).toBe(false);
  });

  it('comments, escaped # and trailing spaces', () => {
    const matcher = new GitignoreMatcher(false);
    matcher.addFile('', '# comment\n\\#hash.txt\nspace.txt   \n');
    expect(matcher.isIgnored('#hash.txt', false)).toBe(true);
    expect(matcher.isIgnored('space.txt', false)).toBe(true);
    expect(matcher.isIgnored('comment', false)).toBe(false);
  });
});

describe('assembleFileSearchResult', () => {
  it('keeps matches, ancestors and matched-dir subtrees only', () => {
    const result = assembleFileSearchResult('needle', [
      { name: 'src', path: 'src', kind: 'directory' },
      { name: 'needle.ts', path: 'src/needle.ts', kind: 'file' },
      { name: 'other.ts', path: 'src/other.ts', kind: 'file' },
      { name: 'needle-dir', path: 'needle-dir', kind: 'directory' },
      { name: 'child.ts', path: 'needle-dir/child.ts', kind: 'file' },
      { name: 'unrelated.ts', path: 'unrelated.ts', kind: 'file' },
    ], 2);
    expect(result.matchCount).toBe(2);
    expect(result.unreadableDirs).toBe(2);
    expect(result.truncated).toBe(false);
    expect(result.entries.map((entry) => entry.path)).toEqual([
      'needle-dir', 'needle-dir/child.ts', 'src', 'src/needle.ts',
    ]);
  });
});
