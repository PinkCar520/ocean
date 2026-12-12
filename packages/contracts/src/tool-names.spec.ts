import { describe, expect, it } from 'vitest';
import { BUILTIN_TOOL_NAMES, isBuiltinToolName } from './tool-names.js';

describe('canonical built-in tool identity', () => {
  it('defines one distinct exact name for each migrated tool', () => {
    expect(Object.values(BUILTIN_TOOL_NAMES)).toEqual(['Read', 'Edit', 'Write', 'Grep', 'Glob', 'Bash', 'PowerShell']);
    expect(new Set(Object.values(BUILTIN_TOOL_NAMES)).size).toBe(7);
    expect(Object.isFrozen(BUILTIN_TOOL_NAMES)).toBe(true);
    for (const name of Object.values(BUILTIN_TOOL_NAMES)) expect(isBuiltinToolName(name)).toBe(true);
  });

  it('does not accept historical or transport-prefixed names as canonical identities', () => {
    for (const name of ['file_read', 'file_edit', 'file_write', 'grep', 'glob', 'bash', 'powershell', 'local_file_read', 'local_bash', 'mcp__server__Read', 'read', 'constructor', '__proto__']) {
      expect(isBuiltinToolName(name)).toBe(false);
    }
  });
});
