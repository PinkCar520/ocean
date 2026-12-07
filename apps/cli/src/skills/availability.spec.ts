import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SkillAvailability, catalogTokens } from './availability.js';
import { buildCatalogXml } from './loader.js';
import { createSkillActivationTool } from '../tools/skill-tool.js';
import type { LoadedSkill } from '../types.js';
describe('skill availability', () => {
  it('refreshes a live catalog when additional roots change without forgetting disabled identities', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ocean-skill-roots-'));
    try {
      const workspace = join(root, 'workspace'), home = join(root, 'home'), extra = join(root, 'extra');
      mkdirSync(workspace); mkdirSync(home);
      const directory = join(extra, '.ocean', 'skills', 'additional-fixture');
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'SKILL.md'), '---\nname: additional-fixture\ndescription: Additional fixture\n---\nADDITIONAL_GUIDANCE');
      const availability = new SkillAvailability([], workspace, home);
      const tool = createSkillActivationTool(availability.enabled);
      availability.refresh(workspace, [extra], home);
      const skill = availability.catalog.find(s => s.manifest.name === 'additional-fixture')!;
      expect(await tool.execute({ skill_name: 'additional-fixture' })).toMatchObject({ instructions: 'ADDITIONAL_GUIDANCE' });
      availability.toggle(skill);
      availability.refresh(workspace, [], home);
      expect(availability.catalog.some(s => s.manifest.name === 'additional-fixture')).toBe(false);
      availability.refresh(workspace, [extra], home);
      expect(availability.enabled.some(s => s.manifest.name === 'additional-fixture')).toBe(false);
      expect(await tool.execute({ skill_name: 'additional-fixture' })).toHaveProperty('error');
      availability.toggle(availability.catalog.find(s => s.manifest.name === 'additional-fixture')!);
      expect(await tool.execute({ skill_name: 'additional-fixture' })).toMatchObject({ instructions: 'ADDITIONAL_GUIDANCE' });
      availability.refresh(workspace, [], home);
      expect(await tool.execute({ skill_name: 'additional-fixture' })).toHaveProperty('error');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  it('persists disabling and updates existing activation tool and catalog without reading body', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ocean-skills-'));
    try {
      const skill: LoadedSkill = { manifest: {name:'demo',description:'Demo'}, sourcePath:root, get content(): string { throw new Error('lazy body'); } };
      const state = new SkillAvailability([skill],root,root);
      const tool = createSkillActivationTool(state.enabled);
      expect(catalogTokens(skill)).toBeGreaterThan(0);
      state.toggle(skill);
      expect(buildCatalogXml(state.enabled)).not.toContain('demo');
      expect(await tool.execute({skill_name:'demo'})).toHaveProperty('error');
      const restored = new SkillAvailability([skill],root,root);
      expect(restored.enabled).toEqual([]);
      restored.toggle(skill);
      expect(restored.enabled).toEqual([skill]);
    } finally { rmSync(root,{recursive:true,force:true}); }
  });
});
