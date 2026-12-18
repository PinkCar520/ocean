import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { expect, it, vi } from 'vitest';
import { ensureWorkspaceTrust, isPathTrusted } from './workspaceTrust.js';

it('requires explicit consent, persists canonical trust and inherits it only for descendants', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'ocean-trust-')));
  try {
    const home = path.join(root, 'home'), workspace = path.join(root, 'project'), child = path.join(workspace, 'child');
    const sibling = path.join(root, 'project-other');
    await mkdir(home); await mkdir(child, { recursive: true }); await mkdir(sibling);
    const deny = vi.fn().mockResolvedValue(false);
    await expect(ensureWorkspaceTrust(workspace, deny, home)).rejects.toThrow('declined');
    expect(isPathTrusted(workspace, home)).toBe(false);
    const accept = vi.fn().mockResolvedValue(true);
    await ensureWorkspaceTrust(workspace, accept, home);
    expect(accept).toHaveBeenCalledWith(workspace);
    expect(isPathTrusted(child, home)).toBe(true);
    expect(isPathTrusted(sibling, home)).toBe(false);
    await ensureWorkspaceTrust(child, deny, home);
    expect(deny).toHaveBeenCalledTimes(1);
    const record = JSON.parse(await readFile(path.join(home, '.ocean', 'workspace-trust.json'), 'utf8'));
    expect(record.projects[workspace].hasTrustDialogAccepted).toBe(true);
    await rename(workspace, workspace + '-old');
    await mkdir(workspace);
    expect(isPathTrusted(workspace, home)).toBe(false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('does not persist home or ancestor consent, and refuses substituted folders', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'ocean-trust-home-')));
  try {
    const home = path.join(root, 'home'), workspace = path.join(root, 'project');
    await mkdir(home); await mkdir(workspace);
    await ensureWorkspaceTrust(home, async () => true, home);
    await ensureWorkspaceTrust(root, async () => true, home);
    expect(isPathTrusted(home, home)).toBe(false);
    expect(isPathTrusted(workspace, home)).toBe(false);
    await expect(ensureWorkspaceTrust(workspace, async () => {
      await rename(workspace, workspace + '-old'); await mkdir(workspace); return true;
    }, home)).rejects.toThrow('changed');
    expect(isPathTrusted(workspace, home)).toBe(false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('does not treat malformed or symlinked trust storage as consent', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'ocean-trust-invalid-')));
  try {
    const home = path.join(root, 'home'), workspace = path.join(root, 'project');
    await mkdir(path.join(home, '.ocean'), { recursive: true }); await mkdir(workspace);
    const file = path.join(home, '.ocean', 'workspace-trust.json');
    await writeFile(file, '{');
    const confirm = vi.fn().mockResolvedValue(true);
    await expect(ensureWorkspaceTrust(workspace, confirm, home)).rejects.toThrow();
    expect(confirm).not.toHaveBeenCalled();
    await rm(file);
    const external = path.join(root, 'external.json');
    await writeFile(external, '{"version":1,"projects":{}}');
    await symlink(external, file, 'file');
    expect(() => isPathTrusted(workspace, home)).toThrow('Unsafe');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('invalidates a running Host after persisted trust is removed, even if restored', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'ocean-trust-revoke-')));
  try {
    const home = path.join(root, 'home'), workspace = path.join(root, 'project');
    await mkdir(home); await mkdir(workspace);
    const verify = await ensureWorkspaceTrust(workspace, async () => true, home);
    expect(() => verify()).not.toThrow();
    const file = path.join(home, '.ocean', 'workspace-trust.json');
    const original = await readFile(file, 'utf8');
    await rm(file);
    expect(() => verify()).toThrow('revoked');
    await writeFile(file, original, { mode: 0o600 });
    expect(() => verify()).toThrow('revoked');
    const next = await ensureWorkspaceTrust(workspace, async () => false, home);
    expect(() => next()).not.toThrow();
    await rename(workspace, workspace + '-old'); await mkdir(workspace);
    expect(() => next()).toThrow('changed');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('denies live project configuration decisions when the Host trust is revoked', async () => {
  const { PermissionPolicy } = await import('@ocean/local-tools/utils/permission-policy.js');
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'ocean-trust-policy-')));
  try {
    const home = path.join(root, 'home'), workspace = path.join(root, 'project');
    await mkdir(home); await mkdir(path.join(workspace, '.ocean'), { recursive: true });
    await writeFile(path.join(workspace, '.ocean', 'settings.json'), JSON.stringify({ allow: ['file_write'] }));
    const verifyWorkspaceTrust = await ensureWorkspaceTrust(workspace, async () => true, home);
    const policy = new PermissionPolicy(workspace, home, { verifyWorkspaceTrust });
    expect(policy.evaluate('file_write', {})).toBe('allow');
    await rm(path.join(home, '.ocean', 'workspace-trust.json'));
    expect(policy.evaluateDecision('file_write', {})).toMatchObject({ action: 'deny', source: 'invalid' });
    expect(policy.getPolicyVersion()).toBe('invalid');
    expect(() => policy.getSandboxPolicy(workspace)).toThrow();
    await expect(policy.setWorkspaceMode('auto')).rejects.toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});
