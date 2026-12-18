import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { observeShellProgress, type ShellProgress } from '@ocean/local-tools/tools/shellProgress.js';

it('observes real child stdout and stderr before final receipt and preserves output', async () => {
  const snapshots: ShellProgress[] = [];
  let finished = false;
  const pending = observeShellProgress(promisify(execFile)(process.execPath, ['-e',
    "process.stdout.write('first\\n'); setTimeout(() => process.stderr.write('warning\\n'), 200); setTimeout(() => process.stdout.write('last\\n'), 450)"]),
    progress => { expect(finished).toBe(false); snapshots.push(progress); });
  const result = await pending;
  finished = true;
  expect(snapshots.some(s => s.stdout.includes('first') && !s.stdout.includes('last'))).toBe(true);
  expect(snapshots.some(s => s.stderr.includes('warning'))).toBe(true);
  expect(result.stdout).toBe('first\nlast\n');
  expect(result.stderr).toBe('warning\n');
});

it('bounds the transient tail without truncating the receipt or changing failure', async () => {
  const snapshots: ShellProgress[] = [];
  const pending = observeShellProgress(promisify(execFile)(process.execPath, ['-e',
    "process.stdout.write('a'.repeat(20000)); process.exitCode = 3"]),
    progress => snapshots.push(progress));
  await expect(pending).rejects.toMatchObject({ code: 3, stdout: 'a'.repeat(20000) });
  expect(snapshots.some(s => s.truncated && s.stdout.length <= 8192)).toBe(true);
});
