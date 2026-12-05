import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { expect, it, vi } from 'vitest';
import { discoverSkills } from './loader.js';
import { getBundledSkillsRoot, registerBundledSkill, resolveSkillFilePath } from './bundledSkills.js';
import { toAgentToolSet } from '../tools/index.js';

it('extracts bundled references lazily and grants only the current session read access', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ocean-bundled-test-'));
  try {
    const skill = registerBundledSkill({
      name: 'test-bundled-reference', description: 'Test references', content: 'Read the reference.',
      files: { 'references/check.md': 'expected verification content' },
    });
    const tools = await toAgentToolSet({ cwd: root, userId: 'tester', sessionId: 'bundled-owner' }, undefined, [skill]);
    const other = await toAgentToolSet({ cwd: root, userId: 'tester', sessionId: 'bundled-other' }, undefined, [skill]);
    const forged = await toAgentToolSet({ cwd: root, userId: 'tester', sessionId: 'bundled-owner' }, undefined, [{ ...skill }]);
    const input = { skill_name: skill.manifest.name };
    const [first, second] = await Promise.all([tools.activate_skill.execute(input, {}), tools.activate_skill.execute(input, {})]);
    expect(first.resourceDirectory).toBeTruthy();
    expect(second.resourceDirectory).toBe(first.resourceDirectory);
    expect(first.sourcePath).toBe(skill.sourcePath);
    const file = path.join(first.resourceDirectory, 'references/check.md');
    expect(await readFile(file, 'utf8')).toBe('expected verification content');
    expect(await tools.file_read.additionalPermission?.({ path: file })).toBeUndefined();
    expect(await tools.file_read.execute({ path: file }, {})).toMatchObject({ data: { content: expect.stringContaining('expected verification content') } });
    expect(await other.file_read.execute({ path: file }, {})).toMatchObject({ error: expect.any(String) });
    expect(await forged.file_read.execute({ path: file }, {})).toMatchObject({ error: expect.any(String) });
    expect(await tools.file_write.execute({ path: file, content: 'modified' }, {})).toMatchObject({ error: expect.any(String) });
    await mkdir(path.join(root, '.ocean'));
    const settings = path.join(root, '.ocean', 'settings.json');
    await writeFile(settings, JSON.stringify({ deny: ['Read'] }));
    expect(await tools.file_read.execute({ path: file }, {})).toMatchObject({ error: expect.any(String) });
    await writeFile(settings, '{}');
    if (process.platform !== 'win32') {
      const alias = path.join(root, 'alias.md');
      await symlink(file, alias);
      expect(await tools.file_read.execute({ path: alias }, {})).toMatchObject({ error: expect.any(String) });
    }
    await writeFile(file, 'tampered');
    expect(await tools.file_read.execute({ path: file }, {})).toMatchObject({ error: expect.any(String) });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('registers the opt-in native example in the actual discovery catalog and rejects traversal', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ocean-bundled-catalog-'));
  try {
    const home = path.join(root, 'home'); const workspace = path.join(root, 'workspace');
    await mkdir(home); await mkdir(workspace);
    vi.stubEnv('OCEAN_ENABLE_BUNDLED_SKILLS', '1');
    expect(discoverSkills(workspace, home).some(skill => skill.manifest.name === 'ocean-verify')).toBe(true);
    for (const candidate of ['../escape', 'nested/../escape', '/absolute', 'C:/escape', 'a\\b'])
      expect(() => resolveSkillFilePath(getBundledSkillsRoot(), candidate)).toThrow();
  } finally { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); }
});
