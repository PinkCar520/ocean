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
