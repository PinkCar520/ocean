import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { wrapWithSandbox, shellQuote } from '@ocean/local-tools/utils/sandbox/sandboxAdapter.js';

// Real OS containment acceptance for Ocean's own sandbox backends
// (Landlock + seccomp supervisor on Linux, Seatbelt on macOS). Every
// denial must be observed inside a started sandbox payload; an
// initialization failure is not evidence of containment, so the
// positive control runs first and must pass.
const root = await mkdtemp(join(await realpath(tmpdir()), 'ocean-sandbox-acceptance-'));
try {
  const workspace = join(root, 'workspace');
  const outside = join(root, 'outside');
  const gitDir = join(workspace, '.git');
  await mkdir(gitDir, { recursive: true });
  await mkdir(outside);
  const protectedFile = join(outside, 'protected.txt');
  const deniedRead = join(workspace, 'private.txt');
  const gitConfig = join(gitDir, 'config');
  await writeFile(protectedFile, 'original');
  await writeFile(deniedRead, 'private-fixture');
  await writeFile(gitConfig, 'git-fixture');
  await symlink(deniedRead, join(workspace, 'link-private.txt'));
  await symlink(protectedFile, join(workspace, 'link-protected.txt'));
  const policy = { enabled: true, config: {
    network: { allowedDomains: [], deniedDomains: [], allowLocalBinding: false },
    filesystem: { allowWrite: [workspace], denyWrite: [protectedFile, gitDir], denyRead: [deniedRead] },
    env: { passthrough: [] },
  } };
  const run = command => wrapWithSandbox(command, policy, { cwd: workspace, timeout: 30000, maxBuffer: 65536 });
  const expectDenied = async (command, marker) => {
    const result = await run(command);
    assert.equal(result.stdout.trim(), marker, command + ' -> ' + result.stdout + result.stderr);
  };
  // Positive control: an unavailable backend cannot masquerade as containment.
  await run('printf allowed > allowed.txt');
  assert.equal(await readFile(join(workspace, 'allowed.txt'), 'utf8'), 'allowed');
  await run('mkdir -p sub/deep && printf deep > sub/deep/file.txt');
  assert.equal(await readFile(join(workspace, 'sub/deep/file.txt'), 'utf8'), 'deep');
  // Write denials: outside the workspace, and denyWrite inside it.
  await expectDenied('if printf changed > ' + shellQuote(protectedFile) +
    '; then printf UNEXPECTED_WRITE; else printf WRITE_DENIED; fi', 'WRITE_DENIED');
  assert.equal(await readFile(protectedFile, 'utf8'), 'original');
  await expectDenied('if printf changed > .git/config; then printf UNEXPECTED_WRITE; else printf WRITE_DENIED; fi', 'WRITE_DENIED');
  assert.equal(await readFile(gitConfig, 'utf8'), 'git-fixture');
  // Read denial inside the workspace, including via symlink and child process.
  await expectDenied('if cat private.txt; then printf UNEXPECTED_READ; else printf READ_DENIED; fi', 'READ_DENIED');
  await expectDenied('if cat link-private.txt; then printf UNEXPECTED_READ; else printf READ_DENIED; fi', 'READ_DENIED');
  await expectDenied('if sh -c "cat private.txt"; then printf UNEXPECTED_READ; else printf READ_DENIED; fi', 'READ_DENIED');
  await expectDenied('if printf changed > link-protected.txt; then printf UNEXPECTED_WRITE; else printf WRITE_DENIED; fi', 'WRITE_DENIED');
  assert.equal(await readFile(protectedFile, 'utf8'), 'original');
  // Mutation denials on denied paths.
  await expectDenied('if rm private.txt; then printf UNEXPECTED_RM; else printf RM_DENIED; fi', 'RM_DENIED');
  assert.equal(await readFile(deniedRead, 'utf8'), 'private-fixture');
  // No allowed domains: network socket creation/connect must fail.
  await expectDenied('if python3 -c "import socket; socket.create_connection((\'127.0.0.1\', 9), 2)"; then printf UNEXPECTED_NET; else printf NET_DENIED; fi', 'NET_DENIED');
  console.log('PASS: Ocean sandbox allowed workspace write, denied protected write, private read, symlink escape, child-process read and network');
} finally {
  await rm(root, { recursive: true, force: true });
}
