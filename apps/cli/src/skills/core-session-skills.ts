import type { ModelMessage } from 'ai';
import type { SkillBinding } from '@ocean/core';
import { renderSkillInstructions } from './pluginCommandContent.js';
import type { LoadedSkill } from '../types.js';
import { skillRevision } from './skill-revision.js';
import { manualSkillInput } from './manualInvocation.js';

export interface SessionSkillActivation extends Omit<SkillBinding, 'source' | 'revision'> {
  source: 'plugin' | 'user' | 'project';
  /** Live compatibility adapters may still provide unversioned results. */
  revision?: string;
}

/** Skills are discovered by the host. Activation results can only identify a
 * discovered skill; transcript text cannot introduce tools or permissions.
 */
export function createSessionSkillPort(skills: readonly LoadedSkill[],sessionId?:string) {
  const catalog = new Map(skills.map(skill => [skill.manifest.name, skill]));
  const describe = (name: string, revision?: string): SessionSkillActivation | undefined => {
    const skill = catalog.get(name);
    if (!skill) return undefined;
    const allowed = skill.manifest['allowed-tools'];
    const approval = skill.manifest['requires-approval'];
    return {
      id: skill.manifest.name,
      source: skill.source ?? 'project',
      ...(revision === undefined ? {} : { revision }),
      ...(allowed === undefined ? {} : { allowedTools: [...allowed] }),
      ...(approval === undefined ? {} : { requiresApproval: [...approval] }),
    };
  };
  const completedFork = (toolName: string, output: unknown, restoring = false, manual = false): string | undefined => {
    if (toolName !== 'activate_skill' || !output || typeof output !== 'object' || Array.isArray(output)) return;
    const result = output as Record<string, unknown>;
    if (result.status !== 'forked' || result.error) return;
    const skill = typeof result.skill === 'string' ? catalog.get(result.skill) : undefined;
    if (!skill || skill.manifest.context !== 'fork' || skill.sourcePath !== result.sourcePath ||
        (manual ? result.invocation !== 'user' || skill.manifest['user-invocable'] === false : result.invocation === 'user' || skill.manifest['disable-model-invocation']) ||
        result.skillRevision !== skillRevision(skill, skill.content) || typeof result.taskId !== 'string' || !result.taskId ||
        typeof result.agent !== 'string' || (skill.manifest.agent !== undefined && skill.manifest.agent !== result.agent) ||
        typeof result.result !== 'string' || (result.args !== undefined && typeof result.args !== 'string')) {
      if (restoring) throw new Error('Previously completed Fork Skill evidence is invalid or changed.');
      return;
    }
    return skill.manifest.name;
  };
  const activatedSkill = (toolName: string, output: unknown, restoring = false, manual = false): SessionSkillActivation | undefined => {
    if (toolName !== 'activate_skill' || !output || typeof output !== 'object' || Array.isArray(output))
      return undefined;
    const result = output as Record<string, unknown>;
    if (typeof result.skill !== 'string' || typeof result.sourcePath !== 'string' || result.error)
      return undefined;
    const skill = catalog.get(result.skill);
    if (!skill || skill.sourcePath !== result.sourcePath ||
        (manual ? result.invocation !== 'user' || skill.manifest['user-invocable'] === false : result.invocation === 'user' || skill.manifest['disable-model-invocation'])) {
      if (restoring) throw new Error('Previously activated Skill source is unavailable; start a new session.');
      return undefined;
    }
    if (skill.manifest.context === 'fork') {
      completedFork(toolName, result, restoring, manual);
      if (restoring && result.status !== 'forked') throw new Error('Previously activated Fork Skill has no child completion evidence.');
      return undefined;
    }
    if (result.status === 'forked') { if (restoring) throw new Error('Previously completed Fork Skill context changed.'); return; }
    if (result.skillRevision === undefined) {
      // Old results did not record the policy version. Live compatibility
      // adapters may still emit them, but recovery must not infer old scope
      // from a potentially changed catalog.
      if (restoring || manual) throw new Error('Previously activated Skill has no version evidence; start a new session.');
      return describe(result.skill);
    }
    const body = skill.content;
    if (typeof result.skillRevision !== 'string' || typeof result.instructions !== 'string' ||
        (result.args !== undefined && typeof result.args !== 'string') ||
        renderSkillInstructions(skill,body,result.args as string|undefined,sessionId) !== result.instructions ||
        skillRevision(skill, body) !== result.skillRevision)
      throw new Error('Previously activated Skill version changed; start a new session.');
    return describe(result.skill, result.skillRevision);
  };
  const restoreSkills = (messages: readonly ModelMessage[], onlyInvocationId?: string, includeForkCompletion = false): SessionSkillActivation[] => {
    const calls = new Map<string, { name: string; args?: string; manual: boolean }>();
    let userInput: ReturnType<typeof manualSkillInput>;
    const active = new Map<string, SessionSkillActivation>();
    for (const message of messages) {
      if (message.role === 'user') userInput = manualSkillInput(message.content, skills);
      if (!Array.isArray(message.content)) continue;
      for (const part of message.content) {
        if (message.role === 'assistant' && part.type === 'tool-call' && part.toolName === 'activate_skill' &&
            part.input && typeof part.input === 'object' && !Array.isArray(part.input)) {
          const { skill_name: name, args } = part.input as Record<string, unknown>;
          if (typeof name === 'string' && (args === undefined || typeof args === 'string') && !calls.has(part.toolCallId))
            calls.set(part.toolCallId, { name, args, manual: part.toolCallId.startsWith('manual-skill-') && userInput?.skill_name === name && userInput?.args === args });
        } else if (message.role === 'tool' && part.type === 'tool-result') {
          const requested = calls.get(part.toolCallId);
          if (!requested) continue;
          const output = part.output as unknown;
          const value = output && typeof output === 'object' && 'type' in output &&
            output.type === 'json' && 'value' in output ? output.value : output;
          // Only a correctly paired successful receipt can create a binding.
          if (part.toolName === 'activate_skill' && value && typeof value === 'object' &&
              'skill' in value && value.skill === requested.name) {
            const receiptArgs = 'args' in value ? value.args : undefined;
            if (receiptArgs !== requested.args) throw new Error('Previously activated Skill arguments changed; start a new session.');
            const fork = completedFork('activate_skill', value, true, requested.manual);
            if (fork) {
              if (includeForkCompletion && onlyInvocationId === part.toolCallId) {
                const receipt = describe(fork);
                if (receipt) active.set(fork, { id: receipt.id, source: receipt.source });
              }
              calls.delete(part.toolCallId);
              continue;
            }
            const skill = activatedSkill('activate_skill', value, true, requested.manual);
            if (skill && (onlyInvocationId === undefined || onlyInvocationId === part.toolCallId)) active.set(skill.id, skill);
          }
          calls.delete(part.toolCallId);
        }
      }
    }
    return [...active.values()];
  };
  return { activatedSkill, restoreSkills, completedFork };
}
