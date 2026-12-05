import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SkillLoader } from '../skill/skill.loader';
import { readSkillManifestPolicy } from '../skill/policy-tool-list';
import { SkillSyncService } from './skill-sync.service';

describe('disk Skill discovery and registry synchronization', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ocean-skill-sync-'));
    mkdirSync(join(root, 'fixture'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const writeSkill = (root: string, policy: string) => writeFileSync(join(root, 'fixture', 'SKILL.md'),
    ['---', 'name: fixture', 'description: Test skill', policy, '---', 'Use the fixture.', ''].join('\n'));

  function fixture(existing?: Record<string, unknown>) {
    const loader = new SkillLoader({} as never);
    const discover = loader.discover.bind(loader);
    jest.spyOn(loader, 'discover').mockImplementation(() => discover([root]));
    let row = existing;
    const registry = {
      getSkillBySlug: jest.fn(async () => row),
      createSkill: jest.fn(async (data: Record<string, unknown>) => (row = { id: 'fixture-id', userId: null, compatibility: null, ...data })),
      updateSkill: jest.fn(async (_id: string, data: Record<string, unknown>) => (row = { ...row, ...data })),
      refreshSkillEmbedding: jest.fn(async () => undefined),
    };
    return { loader, registry, sync: new SkillSyncService(loader, registry as never) };
  }

  it('preserves command patterns, empty lists and policy-only edits without refreshing unchanged embeddings', async () => {
    writeSkill(root, 'allowed-tools: "Bash(git status *) Read"\nrequires-approval: []');
    const { sync, registry } = fixture();
    await sync.onModuleInit();
    expect(registry.createSkill).toHaveBeenCalledWith(expect.objectContaining({
      manifest: { 'allowed-tools': ['Bash(git status *)', 'Read'], 'requires-approval': [] },
    }));
    await sync.onModuleInit();
    expect(registry.updateSkill).not.toHaveBeenCalled();
    writeSkill(root, 'allowed-tools: []\nrequires-approval: [Read]');
    await sync.onModuleInit();
    expect(registry.updateSkill).toHaveBeenCalledWith('fixture-id', expect.objectContaining({
      manifest: { 'allowed-tools': [], 'requires-approval': ['Read'] },
    }));
    expect(registry.refreshSkillEmbedding).toHaveBeenCalledTimes(1);
    writeSkill(root, 'compatibility: fixture');
    await sync.onModuleInit();
    expect(registry.updateSkill).toHaveBeenLastCalledWith('fixture-id', expect.objectContaining({
      manifest: { compatibility: 'fixture' },
    }));
  });

  it('normalizes legacy keys but never replaces a user-owned registry item', async () => {
    writeSkill(root, 'allowed-tools: [Read]');
    const existing = { id: 'legacy', userId: null, source: 'internal', name: 'fixture',
      description: 'Test skill', content: 'Use the fixture.', compatibility: null,
      manifest: { allowedTools: ['Read'], custom: 'keep' } };
    const { sync, registry } = fixture(existing);
    await sync.onModuleInit();
    expect(registry.updateSkill).toHaveBeenCalledWith('legacy', expect.objectContaining({
      manifest: { 'allowed-tools': ['Read'], custom: 'keep' },
    }));
    const owned = fixture({ ...existing, userId: 'other-user' });
    await owned.sync.onModuleInit();
    expect(owned.registry.updateSkill).not.toHaveBeenCalled();
    expect(owned.registry.createSkill).not.toHaveBeenCalled();
  });

  it('honors model and user invocation restrictions in the real disk loader and registry', async () => {
    writeSkill(root, 'disable-model-invocation: "true"');
    const { sync, loader, registry } = fixture();
    await sync.onModuleInit();
    expect(await loader.buildCatalogXml()).not.toContain('<name>fixture</name>');
    expect(await loader.activate('fixture')).toBeNull();
    expect(await loader.activate('fixture', 'user')).toContain('Use the fixture.');
    expect(registry.createSkill).toHaveBeenCalledWith(expect.objectContaining({
      manifest: { 'disable-model-invocation': true },
    }));
    writeSkill(root, 'user-invocable: false');
    await sync.onModuleInit();
    expect(await loader.activate('fixture', 'user')).toBeNull();
    expect(await loader.activate('fixture')).toContain('Use the fixture.');
  });

  it('skips invalid disk tool policies rather than silently dropping them', async () => {
    writeSkill(root, 'allowed-tools: [42]');
    const { sync, registry } = fixture();
    await sync.onModuleInit();
    expect(registry.createSkill).not.toHaveBeenCalled();
  });

  it('reads legacy policy safely and rejects contradictory aliases', () => {
    expect(readSkillManifestPolicy({ allowedTools: [] }, 'allowed-tools')).toEqual([]);
    expect(readSkillManifestPolicy({ requiresApproval: ['Read'] }, 'requires-approval')).toEqual(['Read']);
    expect(() => readSkillManifestPolicy({ 'allowed-tools': [], allowedTools: ['Read'] }, 'allowed-tools')).toThrow('Conflicting');
  });
});
