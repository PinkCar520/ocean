import { describe, expect, it } from 'vitest';
import { formatToolList, summarizeTools } from '@ocean/local-tools/tools/tool-list.js';

describe('summarizeTools', () => {
  it('sorts by name and keeps the first description line', () => {
    const summary = summarizeTools({
      mcp_read_resource: { description: 'Read a resource URI\nsecond line is ignored' },
      bash: { description: 'Execute a shell command' },
    });
    expect(summary).toEqual([
      { name: 'bash', description: 'Execute a shell command' },
      { name: 'mcp_read_resource', description: 'Read a resource URI' },
    ]);
  });

  it('collapses whitespace and truncates long descriptions', () => {
    const summary = summarizeTools({ bash: { description: 'a'.repeat(150) + '\n   ' + 'b'.repeat(200) } });
    expect(summary[0].description).toHaveLength(100);
    expect(summary[0].description.endsWith('…')).toBe(true);
  });

  it('truncates on a word boundary when it keeps most of the summary', () => {
    const summary = summarizeTools({ bash: { description: 'word '.repeat(60) } });
    expect(summary[0].description).toBe('word '.repeat(19).trimEnd() + '…');
  });

  it('tolerates missing descriptions and non-object entries', () => {
    expect(summarizeTools({ no_description: {}, broken: null, text: 'nope' })).toEqual([
      { name: 'no_description', description: '' },
    ]);
  });
});

describe('formatToolList', () => {
  it('lists the live registry with a count', () => {
    const output = formatToolList({
      task_plan: { description: 'Track tasks' },
      bash: { description: 'Run shell commands' },
    });
    expect(output.split('\n')).toEqual([
      '⚙ Available Tools (2):',
      '  bash      - Run shell commands',
      '  task_plan - Track tasks',
    ]);
  });

  it('reports an empty registry', () => {
    expect(formatToolList({})).toBe('⚙ No tools available.');
    expect(formatToolList(undefined)).toBe('⚙ No tools available.');
  });
});
