import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

/** Launch the same CLI scenarios against source locally or compiled JS in CI. */
export function cliTestArgs(): string[] {
  const target = process.env.OCEAN_CLI_TEST_TARGET ?? 'source';
  if (target === 'dist') {
    const entry = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
    if (!existsSync(entry)) throw new Error('Compiled Ocean CLI missing; build @ocean/cli and its dependencies first.');
    return [entry];
  }
  if (target !== 'source') throw new Error('Unknown OCEAN_CLI_TEST_TARGET: ' + target);
  return ['--import', createRequire(import.meta.url).resolve('tsx'),
    fileURLToPath(new URL('../index.ts', import.meta.url))];
}
