import { describe, expect, it, vi } from 'vitest';
import { parseSkillFrontmatter, saveSkillContent } from './skill-save';

const SKILL = [
  '---',
  'name: my-skill',
  'description: Does a thing',
  '---',
  '',
  '# My skill',
].join('\n');

describe('skill frontmatter', () => {
  it('parses name and description', () => {
    expect(parseSkillFrontmatter(SKILL)).toEqual({
      name: 'my-skill', description: 'Does a thing',
    });
    expect(parseSkillFrontmatter(
      '---\nname: "quoted"\ndescription: \'single\'\n---\nbody',
    )).toEqual({ name: 'quoted', description: 'single' });
  });

  it('rejects missing frontmatter or fields', () => {
    expect(parseSkillFrontmatter('# just markdown')).toBeNull();
    expect(parseSkillFrontmatter('---\nname: x\n---\nbody')).toBeNull();
    expect(parseSkillFrontmatter(
      '---\ndescription: x\n---\nbody')).toBeNull();
    expect(parseSkillFrontmatter('')).toBeNull();
  });
});

describe('saveSkillContent', () => {
  it('imports through the registry and returns the saved name', async () => {
    const post = vi.fn(async () => ({
      success: true,
      data: { skill: { name: 'my-skill' } },
    }));
    await expect(saveSkillContent(post, SKILL))
      .resolves.toEqual({ name: 'my-skill' });
    expect(post).toHaveBeenCalledWith('/api/skills/import', {
      source: 'local',
      fileContent: SKILL,
    });
  });

  it('surfaces registry errors instead of pretending success', async () => {
    const post = vi.fn(async () => ({
      success: false,
      error: 'Skill slug is already registered by another owner.',
    }));
    await expect(saveSkillContent(post, SKILL))
      .rejects.toThrow('already registered');
  });

  it('refuses invalid content before calling the registry', async () => {
    const post = vi.fn(async () => ({ success: true }));
    await expect(saveSkillContent(post, '# no frontmatter'))
      .rejects.toThrow('invalid-skill-frontmatter');
    expect(post).not.toHaveBeenCalled();
  });
});
