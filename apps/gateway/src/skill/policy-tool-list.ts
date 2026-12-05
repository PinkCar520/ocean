import { BadRequestException } from '@nestjs/common';
import { parseSkillCommandRules } from '@ocean/core';

/** Parse exact tool names, retaining the distinction between absent and empty. */
export function parseSkillPolicyToolList(
  value: unknown,
  source: 'stored' | 'frontmatter' = 'stored',
): string[] | undefined {
  if (value === undefined) return;
  const separator = source === 'frontmatter' ? /[,\s]+/ : /\s+/;
  const names = typeof value === 'string' ? value.trim().split(separator).filter(Boolean) : value;
  if (!Array.isArray(names) || names.length > 128 ||
      !names.every((name): name is string => typeof name === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(name))) {
    throw new BadRequestException('Invalid selected skill tool policy.');
  }
  return names;
}

/** allowed-tools accepts permission patterns; requires-approval stays exact. */
export function parseSkillAllowedToolRules(value: unknown): string[] | undefined {
  try { return parseSkillCommandRules(value); }
  catch { throw new BadRequestException('Invalid selected skill tool policy.'); }
}

/** Older disk sync used camelCase keys. Accept valid legacy values, but never
 * silently discard a conflicting or malformed policy. Canonical writes use
 * the SKILL.md field names. */
export function readSkillManifestPolicy(
  manifest: unknown,
  field: 'allowed-tools' | 'requires-approval',
): string[] | undefined {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return;
  const data = manifest as Record<string, unknown>;
  const legacy = field === 'allowed-tools' ? 'allowedTools' : 'requiresApproval';
  const parse = field === 'allowed-tools' ? parseSkillAllowedToolRules : parseSkillPolicyToolList;
  const canonical = Object.hasOwn(data, field) ? parse(data[field]) : undefined;
  const old = Object.hasOwn(data, legacy) ? parse(data[legacy]) : undefined;
  if (canonical !== undefined && old !== undefined && JSON.stringify(canonical) !== JSON.stringify(old))
    throw new BadRequestException('Conflicting selected skill tool policy.');
  return canonical ?? old;
}
