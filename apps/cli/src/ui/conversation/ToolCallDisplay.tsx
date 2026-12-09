import { cliSymbols } from '../design/symbols.js';
import { cliColors } from '../design/tokens.js';
import React from 'react';
import { Box, Text } from 'ink';
import type { ModelMessage } from 'ai';

export interface DisplayToolCall { id: string; name: string; args: unknown }
export interface DisplayToolResult { id: string; name: string; result: unknown }
export interface ToolGroup { calls: DisplayToolCall[]; results: DisplayToolResult[] }

/** Reference Messages.tsx builds lookups by tool_use_id. Adapt that projection
 * to AI SDK messages already persisted by Core. IDs are scoped to an actual
 * invocation: clear unresolved pairs at the next user message and never
 * associate a receipt with a different tool name. */
export function projectToolHistory(messages: readonly ModelMessage[]): Map<number, ToolGroup> {
  const groups = new Map<number, ToolGroup>();
  const pending = new Map<string, { name: string; group: ToolGroup }>();
  messages.forEach((message, index) => {
    if (message.role === 'user') pending.clear();
    if (!Array.isArray(message.content)) return;
    if (message.role === 'assistant') {
      const group: ToolGroup = { calls: [], results: [] };
      for (const part of message.content) {
        if (part.type !== 'tool-call') continue;
        group.calls.push({ id: part.toolCallId, name: part.toolName, args: part.input });
        pending.set(part.toolCallId, { name: part.toolName, group });
      }
      if (group.calls.length) groups.set(index, group);
    } else if (message.role === 'tool') {
      for (const part of message.content) {
        if (part.type !== 'tool-result') continue;
        const owner = pending.get(part.toolCallId);
        if (!owner || owner.name !== part.toolName) continue;
        const output = part.output;
        const result = output.type === 'json' ? output.value
          : output.type === 'text' ? output.value
          : output.type === 'error-text' || output.type === 'error-json' ? { error: output.value }
          : { summary: 'Structured tool output' };
        owner.group.results.push({ id: part.toolCallId, name: part.toolName, result });
        pending.delete(part.toolCallId);
      }
    }
  });
  return groups;
}

const names: Record<string, string> = { bash: 'Bash', powershell: 'PowerShell', file_read: 'Read',
  file_write: 'Write', file_edit: 'Edit', file_patch: 'Patch', notebook_edit: 'Edit notebook',
  grep: 'Search', glob: 'Find files', task_plan: 'Plan', activate_skill: 'Skill', local_git: 'Git' };
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
// Tool output is untrusted. Never write terminal control sequences to Ink.
export function sanitizeTerminalText(value: string): string {
  return value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, char => char === '\r' ? ' ' : '\\x' + char.charCodeAt(0).toString(16).padStart(2, '0'));
}
function bounded(value: string, limit = 160): string {
  const safe = sanitizeTerminalText(value);
  return safe.length > limit ? safe.slice(0, limit) + '…' : safe;
}
function json(value: unknown): string {
  try { return JSON.stringify(value) ?? ''; } catch { return '[unavailable]'; }
}
export function toolTitle(name: string): string { return names[name] ?? sanitizeTerminalText(name); }
export function toolArgument(name: string, args: unknown): string {
  const data = record(args);
  const value = name === 'bash' || name === 'powershell' ? data.command
    : name === 'grep' || name === 'glob' ? [data.pattern, data.path].filter(v => typeof v === 'string').join(' · ')
    : name === 'activate_skill' ? data.skill_name
    : name === 'local_git' ? [data.action, data.remote, data.branch].filter(part => typeof part === 'string').join(' ')
    : data.path;
  return bounded(typeof value === 'string' && value ? value : json(args));
}
function resultSummary(name: string, result: unknown, expanded: boolean): string {
  const value = record(result);
  const data = record(value.data);
  if (value.error) return cliSymbols.danger + ' ' + bounded(typeof value.error === 'string' ? value.error : json(value.error), expanded ? 2000 : 320);
  if (!expanded && name === 'local_git' && typeof data.head === 'string' && typeof data.previousHead === 'string') {
    return data.head === data.previousHead ? 'Already up to date' : 'Fast-forwarded to ' + bounded(data.head.slice(0, 8));
  }
  if (!expanded && name === 'local_git' && typeof value.isClean === 'boolean' && typeof value.branch === 'string') {
    const head = typeof value.sha === 'string' ? ' · ' + value.sha.slice(0, 8) : '';
    const tracking = typeof value.upstream === 'string' ? ' → ' + value.upstream : '';
    return bounded(value.branch + tracking + head + ' · ' + (value.isClean ? 'Working tree clean' : 'Working tree has changes'));
  }
  if (name === 'activate_skill' && typeof value.skill === 'string') return 'Activated ' + bounded(value.skill);
  if (name === 'file_read') {
    if (data.kind === 'image') return 'Read image (' + String(data.size ?? '?') + ' bytes)';
    if (data.kind === 'notebook') return 'Read ' + String(data.cellCount ?? '?') + ' cells';
    if (typeof data.linesRead === 'number') return 'Read ' + data.linesRead + (data.truncated ? '+' : '') + ' lines' +
      (expanded && typeof data.content === 'string' ? '\n' + bounded(data.content, 2000) : '');
  }
  if (name === 'grep' || name === 'glob') {
    const entries = name === 'grep' ? data.matches : data.files;
    if (Array.isArray(entries)) return (name === 'grep' ? 'Found ' + entries.length + ' matches' : 'Found ' + entries.length + ' files') +
      (expanded ? '\n' + bounded(entries.map(String).join('\n'), 2000) : '');
  }
  if (name === 'bash' || name === 'powershell') {
    if (typeof data.stdout === 'string' || typeof data.stderr === 'string') {
      const output = [data.stdout, data.stderr].filter(v => typeof v === 'string' && v.length).join('\n');
      return output ? bounded(output, expanded ? 2000 : 160) : 'Completed (no output)';
    }
  }
  if (Array.isArray(value.tasks) && typeof value.mode === 'string') {
    const icons: Record<string, string> = { todo: cliSymbols.inactive, doing: cliSymbols.working, done: cliSymbols.success, failed: cliSymbols.danger };
    return bounded([value.message ?? 'Plan mode: ' + value.mode, ...value.tasks.map(task => {
      const t = record(task); return (icons[String(t.status)] ?? cliSymbols.inactive) + ' ' + String(t.id) + '. ' + String(t.subject);
    })].join('\n'), expanded ? 2000 : 320);
  }
  return bounded(typeof result === 'string' ? result : json(value.data ?? result), expanded ? 2000 : 80);
}

/** Only successful, completed native read/search calls may be collapsed.
 * Failed, missing, unrecognized and permission-pending calls stay visible. */
function successfulReadSearch(call: DisplayToolCall, receipt?: DisplayToolResult): boolean {
  if (!receipt || receipt.name !== call.name) return false;
  const result = record(receipt.result);
  if (result.error || result.success === false) return false;
  const data = record(result.data);
  return call.name === 'file_read'
    ? typeof data.linesRead === 'number' || data.kind === 'image' || data.kind === 'notebook'
    : call.name === 'grep' ? Array.isArray(data.matches)
    : call.name === 'glob' && Array.isArray(data.files);
}
function isReadSearchGroup(group: ToolGroup): boolean {
  return group.calls.length > 0 && group.calls.every(call =>
    successfulReadSearch(call, group.results.find(result => result.id === call.id)));
}

/** Reference collapseReadSearchGroups preserves message boundaries and
 * underlying tool-use IDs. Only adjacent completed read/search pairs without
 * intervening assistant text are merged; the original messages are untouched. */
export function groupReadSearchHistory(messages: readonly ModelMessage[], history: Map<number, ToolGroup>, start = 0) {
  const groups = new Map<number, ToolGroup>();
  const hidden = new Set<number>();
  let owner: number | undefined;
  for (let index = start; index < messages.length; index++) {
    const message = messages[index];
    if (message.role === 'tool') continue;
    const group = history.get(index);
    const onlyCalls = message.role === 'assistant' && Array.isArray(message.content) &&
      message.content.every(part => part.type === 'tool-call' || (part.type === 'text' && !part.text.trim()));
    if (!group || !onlyCalls || !isReadSearchGroup(group)) {
      owner = undefined;
      if (group) groups.set(index, group);
      continue;
    }
    const previous = owner === undefined ? undefined : groups.get(owner);
    if (previous && owner !== undefined &&
        !group.calls.some(call => previous.calls.some(old => old.id === call.id))) {
      groups.set(owner, { calls: [...previous.calls, ...group.calls], results: [...previous.results, ...group.results] });
      hidden.add(index);
    } else {
      groups.set(index, group);
      owner = index;
    }
  }
  return { groups, hidden };
}
function summarizeReadSearch(calls: readonly DisplayToolCall[]): string {
  const paths = new Set<string>();
  let anonymousReads = 0, searches = 0;
  for (const call of calls) {
    if (call.name !== 'file_read') { searches++; continue; }
    const path = record(call.args).path;
    if (typeof path === 'string' && path) paths.add(path); else anonymousReads++;
  }
  const reads = paths.size + anonymousReads;
  return [reads ? 'Read ' + reads + (reads === 1 ? ' file' : ' files') : '',
    searches ? 'Searched ' + searches + (searches === 1 ? ' time' : ' times') : ''].filter(Boolean).join(', ');
}

export function ToolCallDisplay({ toolCalls, toolResults, historical = false, expanded = false, approvalCallId }: {
  toolCalls: readonly DisplayToolCall[]; toolResults: readonly DisplayToolResult[]; historical?: boolean; expanded?: boolean; approvalCallId?: string;
}) {
  const receipts = new Map(toolResults.map(result => [result.id, result]));
  const collapsible = !expanded && toolCalls.length > 1 && toolCalls.every(call => successfulReadSearch(call, receipts.get(call.id)));
  if (collapsible) return <Box flexDirection="column"><Text><Text color={cliColors.success}>{cliSymbols.success} </Text>{summarizeReadSearch(toolCalls)}</Text></Box>;
  return <Box flexDirection="column">
    {toolCalls.map((call, index) => {
      const candidate = receipts.get(call.id);
      const receipt = candidate?.name === call.name ? candidate : undefined;
      const result = record(receipt?.result);
      const failed = !!receipt && (Boolean(result.error) || result.success === false);
      const color = failed ? cliColors.danger : receipt ? cliColors.success : historical ? cliColors.muted : cliColors.warning;
      if (!receipt && approvalCallId === call.id && (['bash', 'powershell'].includes(call.name) || (call.name === 'local_git' && record(call.args).action === 'pull'))) return null;
      if (!receipt && approvalCallId === call.id) return <Box key={call.id + ':' + index} flexDirection="column">
        <Text dimColor>{call.name === 'file_read' ? '● Reading 1 file…' :  '● ' + toolTitle(call.name) + ' (awaiting approval)'}</Text>
        {call.name === 'file_read' && <Box paddingLeft={2}><Text dimColor>└ {toolArgument(call.name, call.args)}</Text></Box>}
      </Box>;
      return <Box key={call.id + ':' + index} flexDirection="column">
        <Text><Text color={color}>{failed ? cliSymbols.danger : receipt ? cliSymbols.success : historical ? cliSymbols.inactive : cliSymbols.working} </Text><Text bold>{toolTitle(call.name)}</Text>({toolArgument(call.name, call.args)})</Text>
        {receipt ? <Box paddingLeft={2}><Text color={failed ? cliColors.danger : undefined} dimColor={!failed}>{'└ ' + resultSummary(call.name, receipt.result, expanded)}</Text></Box>
          : <Box paddingLeft={2}><Text dimColor>{historical ? '└ Result unavailable' : '└ Running…'}</Text></Box>}
      </Box>;
    })}
  </Box>;
}

/** Use the recorded tool payload for review, independent of the compact preview. */
export function detailedToolText(call: DisplayToolCall, receipt?: DisplayToolResult, live = false): string {
  const shell = ['bash', 'powershell'].includes(call.name) ? record(call.args).command : undefined;
  const payload = receipt?.name === call.name ? receipt.result : undefined;
  const result = record(payload);
  const status = !receipt || receipt.name !== call.name ? (live ? 'Awaiting result' : 'Result unavailable')
    : result.error || result.success === false ? 'Failed' : 'Completed';
  const format = (value: unknown) => {
    if (typeof value === 'string') return value;
    try { return JSON.stringify(value, null, 2) ?? ''; } catch { return '[unavailable]'; }
  };
  const shellResult = record(result.data);
  const output = typeof shell === 'string' && (typeof shellResult.stdout === 'string' || typeof shellResult.stderr === 'string')
    ? [
      ...(typeof shellResult.exitCode === 'number' ? ['Exit code ' + shellResult.exitCode] : []),
      ...(shellResult.stdout ? ['Stdout', String(shellResult.stdout)] : []),
      ...(shellResult.stderr ? ['Stderr', String(shellResult.stderr)] : []),
      ...(result.error ? [format(result.error)] : []),
    ]
    : payload === undefined ? [] : [format(payload)];
  return sanitizeTerminalText([typeof shell === 'string' ? shell : format(call.args), status, ...output].join('\n'));
}
