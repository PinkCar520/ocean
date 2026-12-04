import { describe, expect, it } from 'vitest';
import type { ModelMessage } from 'ai';
import type { LoadedSkill } from '../types.js';
import { createSessionSkillPort } from './core-session-skills.js';
import { createSkillActivationTool } from '../tools/skill-tool.js';

const skill: LoadedSkill = {
  manifest: { name: 'review', description: 'Reviews code', 'allowed-tools': ['file_read'] },
  sourcePath: '/workspace/.ocean/skills/review',
  source: 'project',
  content: 'Review instructions',
};

describe('durable session Skill activation', () => {
 it('accepts only successful activation output matching a discovered skill', () => {
  const port = createSessionSkillPort([skill]);
  expect(port.activatedSkill('activate_skill', {
   skill: 'review', sourcePath: skill.sourcePath,
  })).toEqual({ id: 'review', source: 'project', allowedTools: ['file_read'] });
  expect(port.activatedSkill('shell', { skill: 'review', sourcePath: skill.sourcePath })).toBeUndefined();
  expect(port.activatedSkill('activate_skill', { skill: 'review', sourcePath: '/malicious' })).toBeUndefined();
  expect(port.activatedSkill('activate_skill', { error: 'denied', skill: 'review', sourcePath: skill.sourcePath })).toBeUndefined();
 });
 it('reconstructs restrictions only from correctly paired versioned durable tool calls and results', async () => {
  const port = createSessionSkillPort([skill]);
  const receipt = await createSkillActivationTool([skill]).execute({ skill_name: 'review' });
  const messages = [
    { role: 'user', content: 'review the code' },
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'a', toolName: 'activate_skill', input: { skill_name: 'review' } }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'a', toolName: 'activate_skill',
      output: { type: 'json', value: receipt } }] },
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'b', toolName: 'activate_skill', input: { skill_name: 'unrelated' } }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'b', toolName: 'activate_skill',
      output: { type: 'json', value: receipt } }] },
  ] as ModelMessage[];
  expect(port.restoreSkills(messages)).toEqual([
   { id: 'review', source: 'project', allowedTools: ['file_read'], revision: expect.stringMatching(/^[a-f0-9]{64}$/) },
  ]);
 });
 it('does not elevate tool permissions from untrusted skill output', () => {
  const port = createSessionSkillPort([skill]);
  const result = port.activatedSkill('activate_skill', {
   skill: 'review', sourcePath: skill.sourcePath, allowedTools: ['shell', 'admin'],
  });
  expect(result?.allowedTools).toEqual(['file_read']);
 });
 it('refuses restoration after a policy or body edit, missing source, or legacy receipt', async () => {
  const receipt = await createSkillActivationTool([skill]).execute({ skill_name: 'review' });
  const messagesFor = (value: unknown) => [
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'a', toolName: 'activate_skill', input: { skill_name: 'review' } }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'a', toolName: 'activate_skill', output: { type: 'json', value } }] },
  ] as ModelMessage[];
  const wider = { ...skill, manifest: { ...skill.manifest, 'allowed-tools': ['file_read', 'shell'] } };
  expect(() => createSessionSkillPort([wider]).restoreSkills(messagesFor(receipt))).toThrow('version changed');
  expect(() => createSessionSkillPort([{ ...skill, content: 'Changed' }]).restoreSkills(messagesFor(receipt))).toThrow('version changed');
  expect(() => createSessionSkillPort([]).restoreSkills(messagesFor(receipt))).toThrow('source is unavailable');
  expect(() => createSessionSkillPort([skill]).restoreSkills(messagesFor({ skill: 'review', sourcePath: skill.sourcePath }))).toThrow('no version evidence');
 });
});
