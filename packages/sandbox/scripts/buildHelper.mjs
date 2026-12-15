import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Compile Ocean's native Linux sandbox helper into dist/native so it
// ships with the CLI package. macOS uses /usr/bin/sandbox-exec and
// needs no helper. A missing C compiler on Linux only warns here: the
// sandbox fails closed at runtime when the helper is absent, it never
// silently runs unsandboxed.
if (process.platform !== 'linux') {
  console.log('Sandbox helper: not needed on ' + process.platform);
  process.exit(0);
}
const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const source = join(packageRoot, 'native', 'ocean-sandbox-helper.c');
const output = join(packageRoot, 'dist', 'native', 'ocean-sandbox-helper');
mkdirSync(dirname(output), { recursive: true });
for (const compiler of [process.env.CC, 'cc', 'clang', 'gcc'].filter(Boolean)) {
  const result = spawnSync(compiler, ['-O2', '-Wall', '-Wextra', '-Werror', '-o', output, source], { stdio: 'inherit' });
  if (result.status === 0) {
    chmodSync(output, 0o755);
    console.log('Sandbox helper: built ' + output + ' with ' + compiler);
    process.exit(0);
  }
  if (result.error?.code !== 'ENOENT') process.exit(result.status ?? 1);
}
console.warn('Sandbox helper: no C compiler found; Linux sandbox will fail closed until the helper is built');
