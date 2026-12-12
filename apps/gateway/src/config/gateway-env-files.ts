import { existsSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

/** HTTP and Worker share the repository layout without searching arbitrary ancestors. */
export function gatewayEnvFilePaths(cwd = process.cwd()): string[] {
  const directory = resolve(cwd);
  const localEnv = resolve(directory, '.env');
  const parent = dirname(directory);
  const repository = dirname(parent);
  if (basename(directory) === 'gateway' && basename(parent) === 'apps'
    && existsSync(resolve(repository, 'pnpm-workspace.yaml'))) {
    // The existing Worker and the documented repository-root .env take precedence.
    return [resolve(repository, '.env'), localEnv];
  }
  return [localEnv];
}
