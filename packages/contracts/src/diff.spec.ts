import { describe, expect, it } from 'vitest';
import { diffCardSchema, type DiffCard } from './diff.js';

const card: DiffCard = {
  diffId: 'diff-1',
  repositoryLabel: 'ocean',
  branch: 'feat/x',
  baseRef: 'main',
  headRef: 'feat/x',
  files: [
    {
      path: 'src/a.ts',
      status: 'modified',
      additions: 1,
      deletions: 1,
      hunks: [
        {
          header: '@@ -1,2 +1,2 @@',
          lines: [
            { lineNumber: 1, type: 'context', content: 'const a = 1;' },
            { lineNumber: 2, type: 'deletion', content: 'const b = 2;' },
            { lineNumber: 2, type: 'addition', content: 'const b = 3;' },
          ],
        },
      ],
      truncated: false,
    },
    {
      path: 'assets/logo.png',
      status: 'added',
      additions: 0,
      deletions: 0,
      hunks: [],
      truncated: false,
      binary: true,
    },
    {
      path: 'src/huge.ts',
      status: 'modified',
      additions: 900,
      deletions: 800,
      hunks: [],
      truncated: true,
    },
  ],
  totalAdditions: 901,
  totalDeletions: 801,
  truncated: true,
};

describe('diffCardSchema', () => {
  it('accepts a card with hunks, a binary file and a truncated file', () => {
    expect(diffCardSchema.parse(card)).toEqual(card);
  });

  it('accepts a local tool-result card without a persisted diff id', () => {
    const { diffId: _diffId, ...local } = card;
    expect(diffCardSchema.parse(local).diffId).toBeUndefined();
  });

  it('rejects unknown fields, bad statuses and negative counts', () => {
    expect(
      diffCardSchema.safeParse({ ...card, extra: true }).success,
    ).toBe(false);
    expect(
      diffCardSchema.safeParse({
        ...card,
        files: [{ ...card.files[0], status: 'copied' }],
      }).success,
    ).toBe(false);
    expect(
      diffCardSchema.safeParse({ ...card, totalAdditions: -1 }).success,
    ).toBe(false);
    expect(
      diffCardSchema.safeParse({
        ...card,
        files: [
          {
            ...card.files[0],
            hunks: [
              {
                header: '@@',
                lines: [{ lineNumber: 1, type: 'moved', content: 'x' }],
              },
            ],
          },
        ],
      }).success,
    ).toBe(false);
  });
});
