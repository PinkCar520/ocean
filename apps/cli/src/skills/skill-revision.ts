import { skillRevisionDigest } from '@ocean/core';
import type { LoadedSkill } from '../types.js';

/** Bind the exact activated body and discovery policy, not an asserted version
 * from untrusted Skill text. Undefined and explicit empty policies differ. */
export function skillRevision(skill: LoadedSkill, content: string): string {
  return skillRevisionDigest([
    'ocean-cli-skill-v1', skill.manifest.name, skill.source ?? 'project',
    skill.sourcePath, skill.manifest.description,
    skill.manifest['allowed-tools'] ?? null,
    skill.manifest['requires-approval'] ?? null,
    skill.manifest.compatibility ?? null, content,
    ...(skill.manifest.context || skill.manifest.agent ? ['execution-context-v1', skill.manifest.context ?? null, skill.manifest.agent ?? null] : []),
    ...(skill.manifest.shell ? ['plugin-shell-v1',skill.manifest.shell] : []),
    ...(skill.pluginCommand?.dataDirectory ? ['plugin-data-v1',skill.pluginCommand.dataDirectory] : []),
    ...(skill.manifest.paths?.length ? ['conditional-paths-v1', skill.manifest.paths] : []),
    ...(skill.manifest.arguments !== undefined || skill.manifest['argument-hint'] !== undefined
      ? ['argument-policy-v1', skill.manifest.arguments ?? null, skill.manifest['argument-hint'] ?? null] : []),
    // Preserve existing default-policy revision hashes; restrictive controls
    // become part of the binding when present.
    ...(skill.manifest['disable-model-invocation'] || skill.manifest['user-invocable'] === false
      ? ['invocation-policy-v1', String(!!skill.manifest['disable-model-invocation']), String(skill.manifest['user-invocable'] !== false)] : []),
  ]);
}
