import { describe, expect, it, vi } from 'vitest';
import { modelToolDefinitions, legacyModelToolSet } from './model-tool-names.js';

describe('provider tool usage guidance', () => {
  it('advertises actual dedicated tools and retains the original schema and shell restrictions', () => {
    const schema = {};
    const execute = vi.fn();
    const tools = {
      bash: { description: 'Do not skip hooks.', inputSchema: schema, execute },
      file_read: { inputSchema: schema, execute },
      grep: { inputSchema: schema, execute },
      glob: { inputSchema: schema, execute },
      file_edit: { inputSchema: schema, execute },
      file_write: { inputSchema: schema, execute },
    };
    const { definitions, hostName } = modelToolDefinitions(tools);
    expect(definitions.Bash.description).toContain('Never skip hooks');
    expect(definitions.Bash.description).not.toContain('Do not skip hooks.');
    for (const id of ['Read', 'Grep', 'Glob', 'Edit', 'Write']) {
      expect(definitions.Bash.description).toContain(id);
      expect(definitions[id].description).toBeTruthy();
    }
    expect(definitions.Bash.description).toContain('preserving their exit status');
    expect(definitions.Bash.inputSchema).toBe(schema);
    expect(definitions.Bash.execute).toBeUndefined();
    expect(hostName('Bash')).toBe('bash');
    expect(tools.bash.description).toBe('Do not skip hooks.');
    expect(execute).not.toHaveBeenCalled();
  });

  it('does not advertise unavailable dedicated operations or change MCP descriptions', () => {
    const { definitions } = modelToolDefinitions({
      bash: { inputSchema: {} },
      mcp__demo__read: { description: 'Original', inputSchema: {} },
    });
    expect(definitions.Bash.description).not.toMatch(/use (Read|Grep|Glob|Edit|Write) when exposed/);
    expect(definitions.mcp__demo__read.description).toBe('Original');
  });

  it('preserves the wrapped legacy executor and its original arguments', async () => {
    const execute = vi.fn().mockResolvedValue({ ok: true });
    const { tools } = legacyModelToolSet({ bash: { inputSchema: {}, execute }, file_read: { inputSchema: {} } });
    const input = { command: 'git status' };
    const options = { toolCallId: 'call' };
    expect(tools.Bash.description).toContain('Read');
    await expect(tools.Bash.execute(input, options)).resolves.toEqual({ ok: true });
    expect(execute).toHaveBeenCalledWith(input, options);
  });
});

it('does not advertise unsupported prompt capabilities ahead of tool migration', () => {
  const { definitions } = modelToolDefinitions({
    bash: { inputSchema: {} },
    file_read: { inputSchema: {} },
    grep: { inputSchema: {} },
    glob: { inputSchema: {} },
    file_edit: { inputSchema: {} },
    file_write: { inputSchema: {} },
  })
  expect(definitions.Bash.description).toContain('cwd parameter')
  expect(definitions.Bash.description).not.toContain('run_in_background')
  expect(definitions.Bash.description).not.toContain('dangerouslyDisableSandbox')
  expect(definitions.Read.description).toContain('offset starts at 0')
  expect(definitions.Read.description).not.toContain('PDF')
  expect(definitions.Grep.description).toContain('JavaScript RegExp')
  expect(definitions.Grep.description).not.toContain('multiline: true')
  expect(definitions.Glob.description).toContain('lexicographically')
  expect(definitions.Edit.description).not.toContain('error if you attempt an edit without reading')
})

it('exposes one canonical model name for each internal tool and rejects old model aliases', () => {
  const tools = Object.fromEntries(['file_read', 'file_edit', 'file_write', 'grep', 'glob'].map(id => [id, { inputSchema: {} }]))
  const catalog = modelToolDefinitions(tools)
  expect(Object.keys(catalog.definitions)).toEqual(['Read', 'Edit', 'Write', 'Grep', 'Glob'])
  for (const [id, name] of [['file_read','Read'],['file_edit','Edit'],['file_write','Write'],['grep','Grep'],['glob','Glob']]) {
    expect(catalog.hostName(name)).toBe(id)
    expect(() => catalog.validateModelCall(name, {})).not.toThrow()
    expect(() => catalog.validateModelCall(id, {})).toThrow('Internal tool alias')
  }
})
