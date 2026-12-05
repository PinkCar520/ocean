import { describe, expect, it } from 'vitest';
import { parseArgumentNames, parseArguments, generateProgressiveArgumentHint, substituteArguments } from '@ocean/core';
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
 it('ports named, indexed, shorthand and raw arguments without evaluating substitutions', () => {
  expect(parseArgumentNames(['target', '', '0', 'mode'])).toEqual(['target', 'mode']);
  expect(generateProgressiveArgumentHint(['target', 'mode'], ['one'])).toBe('[mode]');
  expect(parseArguments('one "two words" $HOME')).toEqual(['one', 'two words', '$HOME']);
  expect(substituteArguments('$target / $ARGUMENTS[1] / $0 / $ARGUMENTS', 'one "two words"', true, ['target'])).toBe('one / two words / one / one "two words"');
  expect(substituteArguments('$target $1', '"$1" next', true, ['target'])).toBe('$1 next');
  expect(substituteArguments('Plain body', 'one')).toBe('Plain body\n\nARGUMENTS: one');
 });
 it('restores argument-bearing activations with the original template revision and exact paired arguments', async () => {
  const templated = { ...skill, manifest: { ...skill.manifest, arguments: ['target'] }, content: 'Review $target' };
  const port = createSessionSkillPort([templated]);
  const receipt = await createSkillActivationTool([templated]).execute({ skill_name: 'review', args: '"two files"' });
  expect(receipt).toMatchObject({ instructions: 'Review two files', args: '"two files"' });
  const messages = (args: string) => [
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'a', toolName: 'activate_skill', input: { skill_name: 'review', args } }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'a', toolName: 'activate_skill', output: { type: 'json', value: receipt } }] },
  ] as ModelMessage[];
  expect(port.restoreSkills(messages('"two files"'))).toHaveLength(1);
  expect(() => port.restoreSkills(messages('different'))).toThrow('arguments changed');
 });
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
