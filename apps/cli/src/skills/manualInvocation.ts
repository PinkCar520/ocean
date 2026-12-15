import type { LoadedSkill } from '../types.js';
import { builtinCommandName, type CommandDescriptor } from '../ui/commands/slashCommands.js';

export interface ManualSkillInput { skill_name: string; args: string }

/** Only host user input is inspected; model tool inputs are never a source of
 * manual invocation authority. Built-in command names retain priority. */
export function manualSkillInput(prompt: unknown, skills: readonly LoadedSkill[]): ManualSkillInput | undefined {
  if (typeof prompt !== 'string' || builtinCommandName(prompt)) return;
  const match = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(prompt.trim());
  if (!match || !skills.some(skill => skill.manifest.name === match[1])) return;
  return { skill_name: match[1], args: match[2] ?? '' };
}

export function userSkillCommands(skills: readonly LoadedSkill[]): CommandDescriptor[] {
  return skills.filter(skill => skill.manifest['user-invocable'] !== false && !skill.manifest.paths?.length &&
    !builtinCommandName('/' + skill.manifest.name))
    .map(skill => ({ name: '/' + skill.manifest.name, source: skill.source ?? 'project', argumentHint: skill.manifest['argument-hint'], argNames: skill.manifest.arguments, desc: [skill.manifest.description, skill.manifest['argument-hint']].filter(Boolean).join(' ') }));
}
