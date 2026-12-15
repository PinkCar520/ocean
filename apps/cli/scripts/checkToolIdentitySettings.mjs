// Read-only preflight. Build @ocean/core first. This never rewrites a file.
import { readFile, lstat } from 'node:fs/promises';
import { prepareToolIdentitySettings } from '@ocean/core';

const paths = process.argv.slice(2);
if (!paths.length) {
  console.error('Usage: node apps/cli/scripts/checkToolIdentitySettings.mjs <settings.json> [...]');
  process.exitCode = 2;
} else {
  for (const [index, file] of paths.entries()) {
    try {
      const stat = await lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) throw new Error('unsafe input');
      const result = prepareToolIdentitySettings(JSON.parse(await readFile(file, 'utf8')));
      // Rule contents, settings values and absolute paths may be sensitive.
      const report = result.status === 'ready'
        ? { index, status: 'ready', changed: result.changed }
        : { index, status: 'blocked', blockers: result.blockers };
      console.log(JSON.stringify(report));
      if (result.status === 'blocked') process.exitCode = 1;
    } catch {
      console.log(JSON.stringify({ index, status: 'blocked', reason: 'unreadable-or-invalid-input' }));
      process.exitCode = 1;
    }
  }
}
