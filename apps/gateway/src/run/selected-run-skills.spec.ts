import { selectedRunSkillMetadata } from './selected-run-skills';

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
      selectedSkillGuidance: 'unresolved text', selectedSkillApprovalTools: ['echo'], toolNames: [],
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
});
