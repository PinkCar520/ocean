import { mkdtemp, mkdir, rm, symlink, writeFile, chmod, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PlanFile } from './planFile.js';
import { planningToolScope } from './planningToolScope.js';

describe('Core private plan document', () => {
  it('keeps stable session identity, separates generations and rejects stale writes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ocean-core-plan-'));
    try {
      await chmod(root, 0o700);
      const workspace = join(root, 'workspace');
      await mkdir(workspace);
      const a = new PlanFile(root, 's1', workspace);
      const b = new PlanFile(root, 's2', workspace);
      expect(new PlanFile(root, 's1', workspace).path).toBe(a.path);
      expect(new PlanFile(root, 's1', workspace, 'fork').path).not.toBe(a.path);
      expect(b.path).not.toBe(a.path);
      expect(a.read()).toBeUndefined();
      const first = await a.write('Plan A', undefined, () => {});
      expect(a.read()).toEqual(first);
      expect(b.read()).toBeUndefined();
      const next = await a.write('Plan B', first.digest, () => {});
      await expect(a.write('Stale', first.digest, () => {})).rejects.toThrow('Plan changed');
      expect(a.read()).toEqual(next);
      await expect(a.write('Denied', next.digest, () => { throw Error('denied'); })).rejects.toThrow('denied');
      expect(a.read()).toEqual(next);
      await expect(a.write('x'.repeat(16001), next.digest, () => {})).rejects.toThrow('16000 bytes');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it('heals a legacy 0755 storage root and plans directory', async () => {
    if (process.platform === 'win32') return;
    const root = await mkdtemp(join(tmpdir(), 'ocean-core-plan-legacy-'));
    try {
      await chmod(root, 0o755);
      await mkdir(join(root, 'plans'), { mode: 0o755 });
      const plan = new PlanFile(root, 's1', root);
      expect((await stat(root)).mode & 0o777).toBe(0o700);
      expect((await stat(join(root, 'plans'))).mode & 0o777).toBe(0o700);
      expect(plan.read()).toBeUndefined();
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it('rejects a redirected private document without touching its target', async () => {
    if (process.platform === 'win32') return;
    const root = await mkdtemp(join(tmpdir(), 'ocean-core-plan-link-'));
    try {
      await chmod(root, 0o700);
      const plan = new PlanFile(root, 's1', root);
      const target = join(root, 'target');
      await writeFile(target, 'private', { mode: 0o600 });
      await symlink(target, plan.path);
      expect(() => plan.read()).toThrow();
      await expect(plan.write('changed', undefined, () => {})).rejects.toThrow();
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it('never expands a hosted tool ceiling during planning', () => {
    expect(planningToolScope(undefined, true)).toEqual(['local_file_read', 'NotebookRead', 'artifact.load', 'code.read', 'code.grep', 'code.glob']);
    expect(planningToolScope(['code.read', 'code.diff'], true)).toEqual(['code.read']);
    expect(planningToolScope(['echo', 'NotebookRead'], true)).toEqual(['NotebookRead']);
    expect(planningToolScope([], true)).toEqual([]);
    expect(planningToolScope(['echo'], false)).toEqual(['echo']);
    expect(() => planningToolScope(undefined, 'true')).toThrow();
  });
});
