/**
 * Canonical names of the built-in tools covered by the RW01/RW02 migration.
 * A tool's identity must not depend on the model provider or execution host.
 * Execution location and invocation IDs are separate fields, not tool names.
 * Extend this catalog only when the corresponding tool contract is defined.
 */
export const BUILTIN_TOOL_NAMES = Object.freeze({
  Read: 'Read',
  Edit: 'Edit',
  Write: 'Write',
  Grep: 'Grep',
  Glob: 'Glob',
  Bash: 'Bash',
  PowerShell: 'PowerShell',
  NotebookRead: 'NotebookRead',
  NotebookEdit: 'NotebookEdit',
} as const);

export type BuiltinToolName = typeof BUILTIN_TOOL_NAMES[keyof typeof BUILTIN_TOOL_NAMES];

const builtinNames: ReadonlySet<string> = new Set(Object.values(BUILTIN_TOOL_NAMES));

export function isBuiltinToolName(name: string): name is BuiltinToolName {
  return builtinNames.has(name);
}
