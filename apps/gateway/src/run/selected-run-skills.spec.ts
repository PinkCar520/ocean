import { selectedRunSkillMetadata, assertSelectedSkillBindings } from './selected-run-skills';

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
      selectedSkillBindings: [{ id: 'forged' }], toolNames: [],
    })).resolves.toEqual({ toolNames: [] });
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
