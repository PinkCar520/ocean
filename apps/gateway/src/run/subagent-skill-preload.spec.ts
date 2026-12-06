import { preloadRegistrySubagentSkills, assertSubagentSkillPreloads, registrySkillCatalog, findRegistrySkill, registrySkillReceipt } from './registry-skill-activation';
import { assertSelectedSkillBindings } from './selected-run-skills';

describe('Gateway configured subagent Skill preload', () => {
  const row = { id: 'skill-id', slug: 'review', name: 'Review', description: 'Review', content: 'Review guidance', manifest: {
    'allowed-tools': ['echo', 'grep'], 'requires-approval': ['echo'],
  } };
  const allow = () => ({ action: 'allow' as const, source: 'rule' as const, reason: 'explicit', policyVersion: 'v1' });
  const database = () => ({ skill: { findMany: jest.fn().mockResolvedValue([row]), findFirst: jest.fn().mockResolvedValue({ id: row.id }) } });
  it('freezes owner-visible guidance and restricts tools without copying command grants', async () => {
    const db = database();
    const metadata = await preloadRegistrySubagentSkills(db as never, 'owner', ['review'], ['echo', 'counter.increment'], allow);
    expect(db.skill.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { slug: 'review', OR: [{ userId: 'owner' }, { isPublic: true }] } }));
    expect(metadata).toMatchObject({ toolNames: ['echo'], selectedSkillApprovalTools: ['echo'], subagentSkillPolicyVersion: 'v1' });
    expect(metadata).not.toHaveProperty('selectedSkillCommandPolicyVersion');
    expect(() => assertSelectedSkillBindings(metadata)).not.toThrow();
    await expect(assertSubagentSkillPreloads(db as never, 'owner', 'parent', metadata, allow)).resolves.toBeUndefined();
    await expect(assertSubagentSkillPreloads(db as never, 'owner', 'parent', metadata, () => ({ ...allow(), policyVersion: 'v2' }))).rejects.toThrow('changed');
    db.skill.findFirst.mockResolvedValue(null);
    await expect(assertSubagentSkillPreloads(db as never, 'owner', 'parent', metadata, allow)).rejects.toThrow('visibility');
  });
  it('rejects denied, approval-required, unavailable and manual-only Skills', async () => {
    const db = database();
    for (const action of ['deny', 'ask'] as const)
      await expect(preloadRegistrySubagentSkills(db as never, 'owner', ['review'], undefined, () => ({ ...allow(), action }))).rejects.toThrow('authorization');
    db.skill.findMany.mockResolvedValueOnce([]);
    await expect(preloadRegistrySubagentSkills(db as never, 'owner', ['review'], undefined, allow)).rejects.toThrow('unavailable');
    db.skill.findMany.mockResolvedValueOnce([{ ...row, manifest: { 'disable-model-invocation': true } }]);
    await expect(preloadRegistrySubagentSkills(db as never, 'owner', ['review'], undefined, allow)).rejects.toThrow('not model-invocable');
  });
});

it('binds fork context and agent to a revision and rejects inline or preload fallback', async () => {
  const row = { id: 'fork-id', slug: 'fork-review', name: 'Fork review', description: 'Fork review', content: 'Private $target', manifest: { context: 'fork', agent: 'reviewer', arguments: ['target'], 'allowed-tools': [] } };
  const db = { skill: { findMany: jest.fn().mockResolvedValue([row]), findFirst: jest.fn().mockResolvedValue(row) } };
  const allow = () => ({ action: 'allow' as const, source: 'rule' as const, reason: 'explicit', policyVersion: 'v1' });
  const [entry] = await registrySkillCatalog(db as never, 'owner', allow);
  const input = { skill_name: entry.name, revision: entry.revision, args: 'file' };
  const item = await findRegistrySkill(db as never, 'owner', input);
  expect(item?.forkAgent).toBe('reviewer');
  expect(registrySkillReceipt(item!, input)).toMatchObject({ instructions: 'Private file', allowedTools: [], forkAgent: 'reviewer' });
  await expect(preloadRegistrySubagentSkills(db as never, 'owner', [entry.name], undefined, allow)).rejects.toThrow('not model-invocable');
  const binding = { registryFork: { input, skillId: row.id, policyVersion: 'v1' } };
  await expect(assertSubagentSkillPreloads(db as never, 'owner', 'parent', binding, allow)).resolves.toBeUndefined();
  db.skill.findFirst.mockResolvedValue({ ...row, manifest: { ...row.manifest, agent: 'other' } });
  await expect(assertSubagentSkillPreloads(db as never, 'owner', 'parent', binding, allow)).rejects.toThrow('changed');
});
