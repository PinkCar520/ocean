import { selectedRunSkillMetadata, assertSelectedSkillBindings, selectedSkillCommandScopes } from './selected-run-skills';

describe('selectedRunSkillMetadata', () => {
  const row = { id: 'skill-id', slug: 'owned-skill', name: '审阅指南', content: 'Review guidance',
    manifest: { 'allowed-tools': 'echo read', 'requires-approval': ['echo'] } };

  it('resolves only owner/public entries, freezes guidance, and intersects tool restrictions', async () => {
    const tx = { skill: { findMany: jest.fn().mockResolvedValue([row]) } };
    await expect(selectedRunSkillMetadata(tx as never, 'owner', {
      selectedSkillRefs: ['owned-skill', 'skill-id', '审阅指南'], toolNames: ['echo', 'other'],
    })).resolves.toEqual({
      toolNames: ['echo'], selectedSkillGuidance: JSON.stringify([{ skill: 'owned-skill', content: 'Review guidance' }]),
      selectedSkillApprovalTools: ['echo'],
      selectedSkillBindings: [{ id: 'skill-id', source: 'registry', slug: 'owned-skill',
        revision: expect.stringMatching(/^[a-f0-9]{64}$/), allowedTools: ['echo', 'read'], requiresApproval: ['echo'] }],
    });
    expect(tx.skill.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { AND: [
        { OR: [{ id: { in: ['owned-skill', 'skill-id', '审阅指南'] } }, { slug: { in: ['owned-skill', 'skill-id', '审阅指南'] } }, { name: { in: ['owned-skill', 'skill-id', '审阅指南'] } }] },
        { OR: [{ userId: 'owner' }, { isPublic: true }] },
      ] },
    }));
  });

  it('does not take protected skill values from the request', async () => {
    await expect(selectedRunSkillMetadata({} as never, 'owner', {
      selectedSkillGuidance: 'unresolved text', selectedSkillApprovalTools: ['echo'],
      selectedSkillBindings: [{ id: 'forged' }], selectedSkillCommandPolicyVersion: 'forged',
      selectedSkillActivationPolicyVersion: 'forged', selectedSkillActivationApprovalId: 'forged', toolNames: [],
    })).resolves.toEqual({ toolNames: [] });
  });

  it('builds a union of command permissions after explicit Host activation authorization', async () => {
    const other = { ...row, id: 'second', slug: 'second', manifest: { 'allowed-tools': ['other'] } };
    const tx = { skill: { findMany: jest.fn().mockResolvedValue([row, other]) } };
    const authorized = { action: 'allow', source: 'rule', reason: 'Skill activation', policyVersion: 'v1' } as const;
    const authorize = jest.fn(() => authorized);
    const saved = await selectedRunSkillMetadata(tx as never, 'owner',
      { selectedSkillRefs: ['owned-skill', 'second'], toolNames: ['echo', 'other', 'unrelated'] }, authorize);
    expect(saved).toMatchObject({ selectedSkillCommandPolicyVersion: 'v1', toolNames: ['echo', 'other', 'unrelated'] });
    expect(selectedSkillCommandScopes(saved, authorize)).toEqual([['echo', 'read'], ['other']]);
    expect(() => selectedSkillCommandScopes(saved, () => ({ ...authorized, policyVersion: 'v2' }))).toThrow('authorization changed');
    expect(() => selectedSkillCommandScopes(saved, () => ({ ...authorized, action: 'deny' }))).toThrow('authorization changed');
    expect(() => assertSelectedSkillBindings({ selectedSkillCommandPolicyVersion: 'v1' })).toThrow('Invalid persisted Skill binding');
    await expect(selectedRunSkillMetadata(tx as never, 'owner', { selectedSkillRefs: ['owned-skill', 'second'] },
      () => ({ ...authorized, action: 'deny' }))).rejects.toThrow('activation denied');
  });

  it('preserves parameterized rules in an authorized frozen binding', async () => {
    const tx = { skill: { findMany: jest.fn().mockResolvedValue([{ ...row, manifest: { 'allowed-tools': 'Bash(git diff:*) Read(src/**)' } }]) } };
    const metadata = await selectedRunSkillMetadata(tx as never, 'owner', { selectedSkillRefs: ['skill-id'] },
      () => ({ action: 'allow', source: 'rule', reason: 'explicit', policyVersion: 'v1' }));
    expect(metadata).toMatchObject({ selectedSkillBindings: [{ allowedTools: ['Bash(git diff:*)', 'Read(src/**)'] }] });
    expect(() => assertSelectedSkillBindings(metadata)).not.toThrow();
  });

  it('fails closed for unavailable selections, malformed tool rules, and oversized guidance', async () => {
    const tx = { skill: { findMany: jest.fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce([{ ...row, manifest: { 'allowed-tools': false } }])
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce([{ ...row, content: 'a'.repeat(16001) }]) } };
    const input = { selectedSkillRefs: ['owned-skill'] };
    await expect(selectedRunSkillMetadata(tx as never, 'owner', input)).rejects.toThrow('unavailable');
    await expect(selectedRunSkillMetadata(tx as never, 'owner', input)).rejects.toThrow('tool policy');
    await expect(selectedRunSkillMetadata(tx as never, 'owner', input)).rejects.toThrow('budget');
  });

  it('honors explicit user invocation policy without treating manual-only skills as model calls', async () => {
    const tx = { skill: { findMany: jest.fn().mockResolvedValue([{ ...row, manifest: { 'user-invocable': false } }]) } };
    await expect(selectedRunSkillMetadata(tx as never, 'owner', { selectedSkillRefs: ['skill-id'] })).rejects.toThrow('not user-invocable');
    tx.skill.findMany.mockResolvedValue([{ ...row, manifest: { 'disable-model-invocation': true } }]);
    await expect(selectedRunSkillMetadata(tx as never, 'owner', { selectedSkillRefs: ['skill-id'] })).resolves.toMatchObject({
      selectedSkillBindings: [{ id: 'skill-id' }],
    });
  });

  it('validates the frozen version and policy without consulting the mutable registry', async () => {
    const tx = { skill: { findMany: jest.fn().mockResolvedValue([row]) } };
    const original = await selectedRunSkillMetadata(tx as never, 'owner', { selectedSkillRefs: ['skill-id'] });
    expect(() => assertSelectedSkillBindings(original)).not.toThrow();
    const saved = original as Record<string, unknown>;
    expect(() => assertSelectedSkillBindings({ ...saved, toolNames: ['counter.increment'] })).toThrow('Invalid persisted Skill binding');
    expect(() => assertSelectedSkillBindings({ ...saved, selectedSkillApprovalTools: [] })).toThrow('Invalid persisted Skill binding');
    expect(() => assertSelectedSkillBindings({ ...saved, selectedSkillGuidance: JSON.stringify([{ skill: 'owned-skill', content: 'changed' }]) })).toThrow('Invalid persisted Skill binding');
    expect(() => assertSelectedSkillBindings({ selectedSkillGuidance: saved.selectedSkillGuidance, selectedSkillApprovalTools: ['echo'], toolNames: ['echo'] })).not.toThrow();
    tx.skill.findMany.mockResolvedValue([{ ...row, content: 'Updated guidance' }]);
    const revised = await selectedRunSkillMetadata(tx as never, 'owner', { selectedSkillRefs: ['skill-id'] });
    expect((revised as Record<string, unknown>).selectedSkillBindings).not.toEqual(saved.selectedSkillBindings);
    expect(() => assertSelectedSkillBindings(saved)).not.toThrow();
  });
});
