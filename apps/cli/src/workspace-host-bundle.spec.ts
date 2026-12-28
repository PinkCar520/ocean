import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { sandboxPackageFile } from '@ocean/sandbox';

// Desktop bundles the workspace host (apps/cli/src/workspace-host.ts)
// to a single CommonJS file with esbuild. In that bundle import-meta
// is an empty object, so any bundled module resolving paths or
// requires from import-meta.url throws at runtime and esbuild warns
// at build time. The two modules that did this must stay import-meta
// free; they anchor at their real package location instead.
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

describe('workspace host CJS bundle safety', () => {
  test.each([
    'packages/local-tools/src/utils/ripgrep.ts',
    'packages/sandbox/src/runner.ts',
  ])('%s does not use import.meta', (relative) => {
    const source = readFileSync(join(repoRoot, relative), 'utf8');
    expect(source).not.toContain('import.meta');
  });

  test('sandbox package files resolve without import.meta', () => {
    expect(sandboxPackageFile('worker.js')).toMatch(/worker\.js$/);
    expect(sandboxPackageFile(join('native', 'ocean-sandbox-helper')))
      .toContain(join('native', 'ocean-sandbox-helper'));
  });
});
