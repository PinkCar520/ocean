/**
 * Render the live tool registry for the `/tools` command.
 *
 * The registry is the same object handed to the model, so subagents, MCP tools
 * and `--tools` filtering show up here without a second source of truth.
 */

export interface ToolSummary {
  name: string;
  description: string;
}

const MAX_DESCRIPTION = 100;
const MAX_NAME_WIDTH = 24;

function summarizeDescription(value: unknown): string {
  if (typeof value !== 'string') return '';
  const firstLine = value.split(/\r?\n/).find(line => line.trim()) ?? '';
  const collapsed = firstLine.trim().replace(/\s+/g, ' ');
  if (collapsed.length <= MAX_DESCRIPTION) return collapsed;
  const clipped = collapsed.slice(0, MAX_DESCRIPTION - 1);
  const lastSpace = clipped.lastIndexOf(' ');
  // Prefer a word boundary unless it would throw away most of the summary.
  const body = lastSpace > MAX_DESCRIPTION * 0.6 ? clipped.slice(0, lastSpace) : clipped;
  return body.trimEnd() + '…';
}

export function summarizeTools(tools: Record<string, any> | undefined): ToolSummary[] {
  return Object.entries(tools ?? {})
    .filter(([, tool]) => tool && typeof tool === 'object')
    .map(([name, tool]) => ({ name, description: summarizeDescription(tool.description) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function formatToolList(tools: Record<string, any> | undefined): string {
  const entries = summarizeTools(tools);
  if (entries.length === 0) return '⚙ No tools available.';
  const width = Math.min(Math.max(...entries.map(entry => entry.name.length)), MAX_NAME_WIDTH);
  return [
    `⚙ Available Tools (${entries.length}):`,
    ...entries.map(({ name, description }) => description ? `  ${name.padEnd(width)} - ${description}` : `  ${name}`),
  ].join('\n');
}
