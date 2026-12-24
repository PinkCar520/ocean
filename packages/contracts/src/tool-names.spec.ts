import { describe, expect, it } from 'vitest';
import { BUILTIN_TOOL_NAMES, CODE_TOOL_NAMES, isBuiltinToolName, isCodeToolName } from './tool-names.js';

describe('canonical built-in tool identity', () => {
  it('defines one distinct exact name for each migrated tool', () => {
    expect(Object.values(BUILTIN_TOOL_NAMES)).toEqual(['Read', 'Edit', 'Write', 'Grep', 'Glob', 'Bash', 'PowerShell', 'NotebookRead', 'NotebookEdit']);
    expect(new Set(Object.values(BUILTIN_TOOL_NAMES)).size).toBe(9);
    expect(Object.isFrozen(BUILTIN_TOOL_NAMES)).toBe(true);
    for (const name of Object.values(BUILTIN_TOOL_NAMES)) expect(isBuiltinToolName(name)).toBe(true);
  });

  it('does not accept historical or transport-prefixed names as canonical identities', () => {
    for (const name of ['file_read', 'file_edit', 'file_write', 'grep', 'glob', 'bash', 'powershell', 'local_file_read', 'local_bash', 'local_notebook_read', 'local_notebook_edit', 'notebook_read', 'notebook_edit', 'mcp__server__Read', 'read', 'constructor', '__proto__']) {
      expect(isBuiltinToolName(name)).toBe(false);
    }
  });
});

describe('cloud code tool identity', () => {
  it('registers the five code.* names distinctly from local builtins', () => {
    expect(Object.values(CODE_TOOL_NAMES)).toEqual(['code.read', 'code.grep', 'code.glob', 'code.diff', 'code.edit']);
    expect(Object.isFrozen(CODE_TOOL_NAMES)).toBe(true);
    for (const name of Object.values(CODE_TOOL_NAMES)) {
      expect(isCodeToolName(name)).toBe(true);
      expect(isBuiltinToolName(name)).toBe(false);
    }
    expect(isCodeToolName('code.write')).toBe(false);
    expect(isCodeToolName('Read')).toBe(false);
  });
});
