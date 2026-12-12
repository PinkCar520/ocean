import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { wrapWithSandbox, shellQuote, resolveSandboxRuntimeModule, getSandboxExecutable } from '../dist/utils/sandbox/sandboxAdapter.js';

// Compare only a failed positive control with the exact installed upstream
// CLI. The diagnostic cannot turn any failed Ocean assertion into a pass.
async function diagnoseUpstream(root, workspace, policy) {
  try {
    await resolveSandboxRuntimeModule(policy.config.filesystem.allowWrite);
    const executable = await getSandboxExecutable(policy.config.filesystem.allowWrite);
    const settings = join(root, 'upstream-settings.json');
    const marker = join(workspace, 'upstream-allowed.txt');
    await writeFile(settings, JSON.stringify(policy.config), { flag: 'wx', mode: 0o600 });
    await promisify(execFile)(process.execPath, [executable, '--settings', settings, '/usr/bin/touch', marker], {
      cwd: workspace, timeout: 30000, maxBuffer: 65536, encoding: 'utf8',
    });
    await access(marker);
    console.error('SRT_DIAGNOSTIC: upstream CLI positive control PASS; investigate Ocean adapter difference.');
  } catch (error) {
    const stderr = String(error?.stderr ?? error?.message ?? error).slice(0, 4096);
    console.error('SRT_DIAGNOSTIC: upstream CLI positive control FAIL:', stderr);
  }
}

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
  try {
    await run('printf allowed > allowed.txt');
    assert.equal(await readFile(join(workspace, 'allowed.txt'), 'utf8'), 'allowed');
  } catch (error) {
    if (process.platform === 'linux') await diagnoseUpstream(root, workspace, policy);
    throw error;
  }
  // Both denials must be observed inside a started sandbox payload;
  // an initialization failure is not evidence of denied file access.
  const writeDenied = await run('if printf changed > ' + shellQuote(protectedFile) +
    '; then printf UNEXPECTED_WRITE; else printf WRITE_DENIED; fi');
  assert.equal(writeDenied.stdout.trim(), 'WRITE_DENIED');
  assert.equal(await readFile(protectedFile, 'utf8'), 'original');
  const readDenied = await run('if cat ' + shellQuote(deniedRead) +
    '; then printf UNEXPECTED_READ; else printf READ_DENIED; fi');
  assert.equal(readDenied.stdout.trim(), 'READ_DENIED');
  console.log('PASS: real SRT allowed workspace write, denied protected write and denied private read');
} finally {
  await rm(root, { recursive: true, force: true });
}
