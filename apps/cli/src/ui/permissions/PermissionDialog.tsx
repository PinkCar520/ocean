import React from 'react';
import { Box, Text } from 'ink';
import { cliColors } from '../design/tokens.js';
import type { ApprovalRequest } from '../../approval/types.js';
import { gitPullCommand } from '@ocean/local-tools/tools/local/git-agent.js';
import { sanitizeTerminalText as safe, toolTitle } from '../conversation/ToolCallDisplay.js';

/** Reference PermissionDialog: a top-only permission-colored rule,
 * independent title and content, then question and selection. */
export function PermissionDialog({ title, children }: { title: string; children: React.ReactNode }) {
  return <Box flexDirection="column" borderStyle="round" borderColor={cliColors.permission}
    borderLeft={false} borderRight={false} borderBottom={false} marginTop={1}>
    <Box paddingX={1}><Text bold color={cliColors.permission}>{title}</Text></Box>
    <Box flexDirection="column" paddingX={1}>{children}</Box>
  </Box>;
}
function json(value: unknown): string {
  try { return JSON.stringify(value, null, 2) ?? ''; } catch { return '[unavailable]'; }
}
export function permissionTitle(request: ApprovalRequest): string {
  switch (request.toolName) {
    case 'local_git': return request.args.action === 'pull' ? 'Git pull' : 'Git';
    case 'bash': return 'Bash command';
    case 'powershell': return 'PowerShell command';
    case 'file_read': return 'Read file';
    case 'grep': return 'Search files';
    case 'glob': return 'Find files';
    case 'file_write': return 'Write file';
    case 'file_edit': case 'file_patch': return 'Edit file';
    case 'activate_skill': return 'Activate Skill';
    case 'EnterPlanMode': return 'Enter plan mode';
    case 'ExitPlanMode': return 'Approve implementation plan';
    default: return toolTitle(request.toolName);
  }
}
/** FilesystemPermissionRequest / BashPermissionRequest presentation.
 * Full command and actual paths remain visible; no JSON string escaping
 * around shell commands. Untrusted controls cannot write to the terminal. */
export function PermissionRequestContent({ request }: { request: ApprovalRequest }) {
  const args = request.args;
  const shell = request.toolName === 'bash' || request.toolName === 'powershell';
  const read = request.toolName === 'file_read';
  return <Box flexDirection="column" paddingX={2} paddingY={1}>
    {request.toolName==='EnterPlanMode' ? <Text>Enter read-only planning for this session.</Text> : request.toolName==='ExitPlanMode' && typeof args.plan==='string' ? <>
      <Text>{safe(args.plan).replace(/[\u202a-\u202e\u2066-\u2069]/g,'')}</Text>
      <Text dimColor>Approval restores the prior permission mode; normal tool permissions still apply.</Text>
    </> : request.toolName === 'local_git' && args.action === 'pull' ? <>
      <Text>{gitPullCommand}</Text>
      <Text>Update {safe(String(args.branch))} from {safe(String(args.expectedUpstream))}</Text>
      <Text dimColor>Directory: {safe(request.workspace)}</Text>
    </> : shell && typeof args.command === 'string' ? <>
      <Text>{safe(args.command)}</Text>
      <Text dimColor>Directory: {safe(typeof args.cwd === 'string' ? args.cwd : request.workspace)}</Text>
      {args.timeout_ms !== undefined && <Text dimColor>Timeout: {String(args.timeout_ms)} ms</Text>}
    </> : read && typeof args.path === 'string' ? <>
      <Text>Read({safe(args.path)})</Text>
      {args.offset !== undefined && <Text dimColor>Offset: {String(args.offset)}</Text>}
      {args.limit !== undefined && <Text dimColor>Limit: {String(args.limit)}</Text>}
    </> : (request.toolName === 'grep' || request.toolName === 'glob') && typeof args.pattern === 'string' ? <>
      <Text>{toolTitle(request.toolName)}({safe(args.pattern)})</Text>
      <Text dimColor>Directory: {safe(typeof args.path === 'string' ? args.path : request.workspace)}</Text>
      {args.glob !== undefined && <Text dimColor>Filter: {safe(String(args.glob))}</Text>}
      {args.limit !== undefined && <Text dimColor>Limit: {safe(String(args.limit))}</Text>}
    </> : <>
      <Text dimColor>Workspace: {safe(request.workspace)}</Text>
      <Text>{safe(json(args))}</Text>
    </>}
  </Box>;
}
