import { createHash } from 'node:crypto';
import type { LoadedSkill } from '../types.js';

/** Bind the exact activated body and discovery policy, not an asserted version
 * from untrusted Skill text. Undefined and explicit empty policies differ. */
export function skillRevision(skill: LoadedSkill, content: string): string {
  return createHash('sha256').update(JSON.stringify([
    'ocean-cli-skill-v1', skill.manifest.name, skill.source ?? 'project',
    skill.sourcePath, skill.manifest.description,
    skill.manifest['allowed-tools'] ?? null,
    skill.manifest['requires-approval'] ?? null,
    skill.manifest.compatibility ?? null, content,
  ])).digest('hex');
}
