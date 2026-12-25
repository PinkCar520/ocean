import { describe, expect, it } from 'vitest';
import { parseArgumentNames, parseArguments, generateProgressiveArgumentHint, substituteArguments } from '@ocean/core';
import type { ModelMessage } from 'ai';
import type { LoadedSkill } from '../types.js';
import { createSessionSkillPort } from './core-session-skills.js';
import { createSkillActivationTool } from '../tools/skill-tool.js';
import { manualSkillInput, userSkillCommands } from './manualInvocation.js';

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
 it('separates the trusted manual channel from model calls and requires exact paired user evidence', async () => {
  const manual = { ...skill, manifest: { ...skill.manifest, 'disable-model-invocation': true, arguments: ['target'] }, content: 'Review $target' };
  const hidden = { ...skill, manifest: { ...skill.manifest, name: 'hidden', 'user-invocable': false } };
  const collision = { ...skill, manifest: { ...skill.manifest, name: 'help' } };
  const skills = [manual, hidden, collision];
  expect(userSkillCommands(skills).map(x => x.name)).toEqual(['/review']);
  expect(manualSkillInput('/help', skills)).toBeUndefined();
  expect(manualSkillInput(
    [{ type: 'text', text: '/review attached' },
     { type: 'text', text: 'extracted attachment text' }], skills),
  ).toEqual({ skill_name: 'review', args: 'attached' });
  expect(manualSkillInput(
    [{ type: 'image', image: 'x' },
     { type: 'text', text: 'plain prompt' }], skills),
  ).toBeUndefined();
  const input = manualSkillInput('/review "two files"', skills)!;
  const tool = createSkillActivationTool(skills);
  await expect(tool.execute(input)).resolves.toMatchObject({ error: expect.stringContaining('disable-model-invocation') });
  await expect(tool.execute({ skill_name: 'hidden' }, { skillInvocation: 'user' })).resolves.toMatchObject({ error: expect.stringContaining('not user-invocable') });
  const result = await tool.execute(input, { skillInvocation: 'user' });
  expect(result).toMatchObject({ invocation: 'user', instructions: 'Review two files' });
  const port = createSessionSkillPort(skills);
  expect(port.activatedSkill('activate_skill', result)).toBeUndefined();
  expect(port.activatedSkill('activate_skill', result, false, true)?.id).toBe('review');
  const messages = (prompt: string) => [
    { role: 'user', content: prompt },
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'manual-skill-run', toolName: 'activate_skill', input }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'manual-skill-run', toolName: 'activate_skill', output: { type: 'json', value: result } }] },
  ] as ModelMessage[];
  expect(port.restoreSkills(messages('/review "two files"'), 'manual-skill-run')).toHaveLength(1);
  expect(port.restoreSkills(messages('/review "two files"'), 'different-run')).toHaveLength(0);
  expect(() => port.restoreSkills(messages('Please review'))).toThrow('source is unavailable');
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


it('binds plugin session variables to the host session and rejects cross-session replay',async()=>{
  const plugin={...skill,source:'plugin' as const,pluginCommand:{},content:'Session: ${CLAUDE_SESSION_ID}; Args: $ARGUMENTS'};
  const receipt=await createSkillActivationTool([plugin],()=>({workspace:process.cwd(),userId:'fixture',sessionId:'session-one'})).execute({skill_name:'review',args:'${CLAUDE_SESSION_ID}'});
  expect(receipt).toMatchObject({instructions:'Session: session-one; Args: ${CLAUDE_SESSION_ID}'});
  expect(createSessionSkillPort([plugin],'session-one').activatedSkill('activate_skill',receipt)?.id).toBe('review');
  expect(()=>createSessionSkillPort([plugin],'session-two').activatedSkill('activate_skill',receipt,true)).toThrow('version changed');
  await expect(createSkillActivationTool([plugin]).execute({skill_name:'review'})).rejects.toThrow('session identity');
});

it('runs fork Skills only through a trusted child channel and never restores their policy into the parent', async () => {
  const fork: LoadedSkill = { ...skill, manifest: { ...skill.manifest, context: 'fork', agent: 'reviewer', arguments: ['target'] }, content: 'PRIVATE $target' };
  const input = { skill_name: 'review', args: 'file.ts' };
  const tool = createSkillActivationTool([fork]);
  await expect(tool.execute(input)).resolves.toMatchObject({ error: expect.stringContaining('Core child') });
  const receipt = await tool.execute(input, { skillInvocation: 'user', skillFork: async (selected, instructions) => {
    expect(selected).toBe(fork); expect(instructions).toBe('PRIVATE file.ts');
    return { taskId: 'child', agent: 'reviewer', result: 'REVIEW_RESULT' };
  } });
  expect(receipt).toMatchObject({ status: 'forked', result: 'REVIEW_RESULT', taskId: 'child', invocation: 'user' });
  expect(JSON.stringify(receipt)).not.toContain('PRIVATE');
  const port = createSessionSkillPort([fork]);
  expect(port.activatedSkill('activate_skill', receipt, false, true)).toBeUndefined();
  expect(port.completedFork('activate_skill', receipt, false, true)).toBe('review');
  const messages = [
    { role: 'user', content: '/review file.ts' },
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'manual-skill-fork', toolName: 'activate_skill', input }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'manual-skill-fork', toolName: 'activate_skill', output: { type: 'json', value: receipt } }] },
  ] as ModelMessage[];
  expect(port.restoreSkills(messages)).toEqual([]);
  expect(port.restoreSkills(messages, 'manual-skill-fork', true)).toEqual([{ id: 'review', source: 'project' }]);
  expect(() => createSessionSkillPort([{ ...fork, content: 'Changed' }]).restoreSkills(messages)).toThrow('Fork Skill');
});
