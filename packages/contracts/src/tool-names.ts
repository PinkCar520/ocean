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

/**
 * Cloud 代码工具（绑定 cloud 仓库时才加载，见 Gateway tool-groups）。
 * 名字与本地 Read/Grep/Glob 区分：执行面是服务端仓库的只读 git，
 * 不是本地 workspace 文件面。code.edit 只生成待审 diff 提案，
 * 不直写共享仓库（编号 7）。
 */
export const CODE_TOOL_NAMES = Object.freeze({
  Read: 'code.read',
  Grep: 'code.grep',
  Glob: 'code.glob',
  Diff: 'code.diff',
  Edit: 'code.edit',
} as const);

export type CodeToolName = typeof CODE_TOOL_NAMES[keyof typeof CODE_TOOL_NAMES];

const codeNames: ReadonlySet<string> = new Set(Object.values(CODE_TOOL_NAMES));

export function isCodeToolName(name: string): name is CodeToolName {
  return codeNames.has(name);
}
