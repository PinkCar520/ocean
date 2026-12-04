import { cliSymbols } from './design/symbols.js';
import { cliColors } from './design/tokens.js';
import React from 'react';
import { Box, Text } from 'ink';

interface ToolCallDisplayProps {
  toolCalls: Array<{ name: string; args: any }>;
  toolResults: Array<{ name: string; result: any }>;
}

// Tool icon mapping
const TOOL_ICONS: Record<string, string> = {
  bash: '⌨',
  file_read: '▤',
  file_write: '✎',
  file_edit: '✎',
  notebook_edit: '✎',
  grep: '⌕',
  glob: '▤',
  task_plan: '☷',
};

function formatArgs(args: any): string {
  if (typeof args === 'string') return args.slice(0, 60);
  const str = JSON.stringify(args);
  if (str.length <= 60) return str;
  // Show key-value pairs compactly
  const entries = Object.entries(args);
  const compact = entries.map(([k, v]) => {
    const vs = typeof v === 'string' ? v : JSON.stringify(v);
    return `${k}=${vs.length > 30 ? vs.slice(0, 30) + '…' : vs}`;
  }).join(', ');
  return compact.length > 60 ? compact.slice(0, 60) + '…' : compact;
}

function formatResult(result: any): string {
  if (typeof result === 'string') return result.slice(0, 80);
  if (result?.error) return `${cliSymbols.danger} ${result.error}`;
  if (result?.data?.kind === 'image') return `Image: ${result.data.path} (${result.data.mediaType}, ${result.data.size} bytes)`;
  if (result?.data?.kind === 'notebook') return `Notebook: ${result.data.path} (${result.data.cellCount} cells)`;
  if (Array.isArray(result?.tasks) && typeof result?.mode === 'string') {
    const icons: Record<string, string> = { todo: cliSymbols.inactive, doing: cliSymbols.working, done: cliSymbols.success, failed: cliSymbols.danger };
    const lines = result.tasks.map((task: any) => `${icons[task.status] ?? cliSymbols.inactive} ${task.id}. ${task.subject}`);
    return [result.message ?? `Plan mode: ${result.mode}`, ...lines].join('\n').slice(0, 320);
  }
  if (result?.data) {
    const str = JSON.stringify(result.data);
    return str.length > 80 ? str.slice(0, 80) + '…' : str;
  }
  const str = JSON.stringify(result);
  return str.length > 80 ? str.slice(0, 80) + '…' : str;
}

export function ToolCallDisplay({ toolCalls, toolResults }: ToolCallDisplayProps) {
  return (
    <Box flexDirection="column" marginBottom={1}>
      {toolCalls.map((tc, i) => {
        const icon = TOOL_ICONS[tc.name] || '⚙';
        const result = toolResults[i];
        const isDone = !!result;
        const failed = isDone && (Boolean(result.result?.error) || result.result?.success === false);
        const statusColor = failed ? cliColors.danger : isDone ? cliColors.success : cliColors.warning;

        return (
          <Box key={i} flexDirection="column" marginBottom={1}>
            <Box>
              <Text bold color={statusColor}>
                {`${icon} ${tc.name}`}
              </Text>
              <Text>
                {` ${formatArgs(tc.args)}`}
              </Text>
              {isDone && (
                <Text bold color={statusColor}>{' ' + (failed ? cliSymbols.danger : cliSymbols.success)}</Text>
              )}
            </Box>
            {result && (
              <Box marginLeft={2}>
                <Text color={failed ? cliColors.danger : cliColors.info}>
                  {`↳ ${formatResult(result.result)}`}
                </Text>
              </Box>
            )}
          </Box>
        );
      })}
    </Box>
  );
}

