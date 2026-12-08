import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { wrapWithSandbox, shellQuote } from '../dist/utils/sandbox/sandboxAdapter.js';

const root = await mkdtemp(join(await realpath(tmpdir()), 'ocean-srt-acceptance-'));
try {
  const workspace = join(root, 'workspace');
  const outside = join(root, 'outside');
  await mkdir(workspace);
  await mkdir(outside);
  const protectedFile = join(outside, 'protected.txt');
  const deniedRead = join(workspace, 'private.txt');
  await writeFile(protectedFile, 'original');
  await writeFile(deniedRead, 'private-fixture');
  const policy = { enabled: true, config: {
    network: { allowedDomains: [], deniedDomains: [], allowLocalBinding: false },
    filesystem: { allowWrite: [workspace], denyWrite: [protectedFile], denyRead: [deniedRead], allowRead: [] },
  } };
  const run = command => wrapWithSandbox(command, policy, { cwd: workspace, timeout: 30000, maxBuffer: 65536 });
  // Positive control: an unavailable runtime cannot masquerade as containment.
  await run('printf allowed > allowed.txt');
  assert.equal(await readFile(join(workspace, 'allowed.txt'), 'utf8'), 'allowed');
  await assert.rejects(run('printf changed > ' + shellQuote(protectedFile)));
  assert.equal(await readFile(protectedFile, 'utf8'), 'original');
  await assert.rejects(run('cat ' + shellQuote(deniedRead)));
  console.log('PASS: real SRT allowed workspace write, denied protected write and denied private read');
} finally {
  await rm(root, { recursive: true, force: true });
}
