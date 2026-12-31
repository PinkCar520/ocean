/**
 * Human presentation of a tool call for approval and activity surfaces.
 * Pure derivation from the proposed call; never invents a target, path or
 * rule that the call does not carry.
 */
export type ToolKind =
  | 'command' | 'edit' | 'write' | 'read' | 'search'
  | 'git' | 'web' | 'skill' | 'other';

export interface ToolPresentation {
  kind: ToolKind;
  /** Short human target (file base name, URL host, skill name). */
  target?: string;
  /** Full path as proposed. */
  path?: string;
  command?: string;
  /** Model-provided human title for a command call; presentation only. */
  description?: string;
  /** Command with leading `cd <dir> &&` prefixes folded for display. */
  displayCommand?: string;
  /** Directory folded out of the command prefix, when folded. */
  foldedCwd?: string;
  cwd?: string;
  url?: string;
  query?: string;
  edits: Array<{ old_string: string; new_string: string }>;
  /** Proposed file content for write calls. */
  content?: string;
}

const COMMAND = new Set(['bash', 'local_bash', 'Bash', 'powershell', 'local_powershell', 'PowerShell']);
const EDIT = new Set(['file_edit', 'local_file_edit', 'Edit', 'file_patch', 'local_file_patch', 'NotebookEdit']);
const WRITE = new Set(['file_write', 'local_file_write', 'Write']);
const READ = new Set(['file_read', 'local_file_read', 'Read', 'NotebookRead']);
const SEARCH = new Set(['glob', 'Glob', 'grep', 'Grep', 'grep_search', 'list_directory', 'local_glob', 'local_grep']);
const GIT = new Set(['local_git', 'Git', 'git']);
const WEB = new Set(['web_fetch', 'web_search', 'WebFetch', 'WebSearch', 'rag_search']);

export function toolKind(toolName: string): ToolKind {
  const name = toolName.replace(/^tool-/, '');
  if (COMMAND.has(name)) return 'command';
  if (EDIT.has(name)) return 'edit';
  if (WRITE.has(name)) return 'write';
  if (READ.has(name)) return 'read';
  if (SEARCH.has(name)) return 'search';
  if (GIT.has(name)) return 'git';
  if (WEB.has(name)) return 'web';
  if (name === 'activate_skill') return 'skill';
  return 'other';
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function baseName(path: string): string {
  const trimmed = path.replace(/[/\\]+$/, '');
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return cut >= 0 ? trimmed.slice(cut + 1) || trimmed : trimmed;
}


/** One-line human title: collapsed whitespace, bounded length. */
export function humanTitle(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const title = value.replace(/\s+/g, ' ').trim();
  return title ? title.slice(0, 200) : undefined;
}

const CD_PREFIX = /^\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))\s*(?:&&|;)\s*/;

/**
 * Fold leading `cd <dir> &&` / `cd <dir>;` prefixes for display. Only
 * literal directories fold; anything dynamic is shown as-is. The executed
 * command is unchanged.
 */
export function foldCdPrefix(command: string): { display: string; cwd?: string } {
  let display = command;
  let cwd: string | undefined;
  for (;;) {
    const match = CD_PREFIX.exec(display);
    if (!match) break;
    const dir = match[1] ?? match[2] ?? match[3];
    if (!dir || dir.includes('$') || dir.includes('`')) break;
    cwd = dir;
    display = display.slice(match[0].length);
    if (!display.trim()) { display = command; cwd = undefined; break; }
  }
  return cwd ? { display, cwd } : { display: command };
}

/**
 * Literal files a shell command writes: redirection, tee, cp/mv target.
 * Dynamic targets are not guessed. Returns base names, de-duplicated.
 */
export function shellWrittenFiles(command: string | undefined): string[] {
  if (!command) return [];
  const found = new Set<string>();
  const literal = (raw: string | undefined) => {
    if (!raw) return;
    const target = raw.replace(/^["']|["']$/g, '');
    if (!target || target.includes('$') || target.includes('`')
      || target.includes('*') || target.startsWith('&')
      || target === '/dev/null' || target.startsWith('/dev/')) return;
    found.add(baseName(target));
  };
  for (const match of command.matchAll(/(?:^|[\s;&|])(?:\d*>>?|&>)\s*("[^"]+"|'[^']+'|[^\s;&|]+)/g)) {
    literal(match[1]);
  }
  for (const match of command.matchAll(/(?:^|[\s;&|])tee\s+(?:-a\s+)?("[^"]+"|'[^']+'|[^\s;&|]+)/g)) {
    literal(match[1]);
  }
  for (const match of command.matchAll(/(?:^|[\s;&|])(?:cp|mv|install)\s+(?:-\S+\s+)*\S+\s+("[^"]+"|'[^']+'|[^\s;&|]+)/g)) {
    literal(match[1]);
  }
  for (const match of command.matchAll(/(?:^|[\s;&|])touch\s+(?:-\S+\s+)*("[^"]+"|'[^']+'|[^\s;&|]+)/g)) {
    literal(match[1]);
  }
  return [...found];
}

export function presentToolCall(
  toolName: string,
  args: Record<string, unknown> | undefined,
): ToolPresentation {
  const kind = toolKind(toolName);
  const input = args ?? {};
  const path = str(input.path) ?? str(input.file_path) ?? str(input.filePath);
  const command = str(input.command);
  const description = kind === 'command' ? humanTitle(input.description) : undefined;
  const folded = command ? foldCdPrefix(command) : undefined;
  const cwd = str(input.cwd) ?? str(input.workingDirectory) ?? str(input.working_directory);
  const url = str(input.url);
  const query = str(input.query) ?? str(input.pattern) ?? str(input.glob);
  const rawEdits = Array.isArray(input.edits) ? input.edits
    : kind === 'edit' ? [input] : [];
  const edits = rawEdits.filter(
    (edit): edit is { old_string: string; new_string: string } =>
      !!edit && typeof edit === 'object'
      && typeof (edit as { old_string?: unknown }).old_string === 'string'
      && typeof (edit as { new_string?: unknown }).new_string === 'string',
  );
  let target: string | undefined;
  if (path) target = baseName(path);
  else if (kind === 'skill') target = str(input.skill_name) ?? str(input.skillName) ?? str(input.name);
  else if (url) {
    try { target = new URL(url).host; } catch { target = undefined; }
  } else if (kind === 'git') target = str(input.action);
  return {
    kind, target, path, command, description,
    displayCommand: folded?.display, foldedCwd: folded?.cwd,
    cwd, url, query, edits,
    content: kind === 'write' ? str(input.content) : undefined,
  };
}

/** i18n key for the approval question, by kind and target presence. */
export function approvalTitleKey(presentation: ToolPresentation): string {
  const base = `approval.ask.${presentation.kind}`;
  return presentation.target && ['edit', 'write', 'read', 'skill', 'git'].includes(presentation.kind)
    ? `${base}_target` : base;
}

export function approvalConsequenceKey(kind: ToolKind): string {
  return `approval.consequence.${kind}`;
}

/**
 * A hard policy denial carried in a tool error: the rule that matched, when
 * the host named one. Hard denials never offer an allow path.
 */
export interface HardDenial { ruleId?: string; reason?: string }

export function parseHardDenial(errorText: string | undefined): HardDenial | null {
  if (!errorText) return null;
  if (/denied by policy|Permission Denied:|policy denial/i.test(errorText)) {
    const match = /Permission Denied: [^(]+\(([^)]*)\)/.exec(errorText);
    const parts = match?.[1]?.split(';').map(part => part.trim()).filter(Boolean) ?? [];
    const ruleId = parts[1] && !parts[1].startsWith('policy ') ? parts[1] : undefined;
    return { reason: parts[0], ruleId };
  }
  return null;
}

/** True when an error is a permission refusal the user can re-approve. */
export function isApprovalRefusal(errorText: string | undefined): boolean {
  if (!errorText) return false;
  return /approval required|requires approval|Permission denied by user|denied by host|did not authorize|auto-denied|timed out.*approval|approval.*expired/i
    .test(errorText);
}

/**
 * Human error line for a failed tool call. Every failure maps to localized
 * copy; the raw error belongs in details, never as the primary line.
 */
export function toolErrorKey(errorText: string | undefined): string {
  if (!errorText) return 'chat.tool_activity.error_generic';
  if (parseHardDenial(errorText)) return 'chat.tool_activity.error_hard_denied';
  if (/Permission denied by user|rejected by user|user rejected/i.test(errorText)) {
    return 'chat.tool_activity.error_denied_by_user';
  }
  if (isApprovalRefusal(errorText)) return 'chat.tool_activity.error_needs_approval';
  if (/cancelled|canceled|aborted|interrupt/i.test(errorText)) {
    return 'chat.tool_activity.error_cancelled';
  }
  if (/output exceeded|buffer limit|maxBuffer|too large/i.test(errorText)) {
    return 'chat.tool_activity.error_output_limit';
  }
  if (/\binvalid\b|validation failed|schema|must be (a|an|between)|expected .+ but/i.test(errorText)) {
    return 'chat.tool_activity.error_invalid';
  }
  if (/timed out|timeout|deadline/i.test(errorText)) return 'chat.tool_activity.error_timeout';
  if (/already exists|EEXIST/i.test(errorText)) return 'chat.tool_activity.error_exists';
  if (/is a directory|EISDIR/i.test(errorText)) return 'chat.tool_activity.error_is_directory';
  if (/not a directory|ENOTDIR/i.test(errorText)) return 'chat.tool_activity.error_not_directory';
  if (/not found|no such file|ENOENT|does not exist/i.test(errorText)) {
    return 'chat.tool_activity.error_not_found';
  }
  if (/permission denied|EACCES|EPERM|not permitted|unauthorized|forbidden/i.test(errorText)) {
    return 'chat.tool_activity.error_permission';
  }
  if (/rate limit|too many requests|429/i.test(errorText)) {
    return 'chat.tool_activity.error_rate_limit';
  }
  if (/network|fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|socket|dns/i.test(errorText)) {
    return 'chat.tool_activity.error_network';
  }
  if (/exited with code|exit code|non-zero|terminated by/i.test(errorText)) {
    return 'chat.tool_activity.error_exit_code';
  }
  if (/server error|internal error|5\d\d/i.test(errorText)) {
    return 'chat.tool_activity.error_server';
  }
  return 'chat.tool_activity.error_generic';
}

export interface ToolActivitySummary {
  editedFiles: string[];
  writtenFiles: string[];
  readFiles: string[];
  commands: number;
  searches: number;
  other: number;
  additions: number;
  deletions: number;
  running?: ToolPresentation & { toolName: string };
  failed: number;
}

function countLines(text: string): number {
  return text.length === 0 ? 0 : text.split('\n').length;
}

/** Line delta of one call from its proposed edits or diff result. */
export function callLineDelta(
  presentation: ToolPresentation,
  result: unknown,
): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const edit of presentation.edits) {
    deletions += countLines(edit.old_string);
    additions += countLines(edit.new_string);
  }
  if (presentation.content !== undefined) additions += countLines(presentation.content);
  const record = result && typeof result === 'object'
    ? result as Record<string, unknown> : undefined;
  const diff = record?.diff && typeof record.diff === 'object'
    ? record.diff as Record<string, unknown> : record;
  const files = Array.isArray(diff?.files) ? diff.files : [];
  for (const file of files) {
    if (!file || typeof file !== 'object') continue;
    const entry = file as Record<string, unknown>;
    if (typeof entry.additions === 'number') additions += entry.additions;
    if (typeof entry.deletions === 'number') deletions += entry.deletions;
  }
  return { additions, deletions };
}
