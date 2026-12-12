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
    expect(definitions.Bash.description).toContain('Do not skip hooks.');
    for (const id of ['file_read', 'grep', 'glob', 'file_edit', 'file_write']) {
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
    expect(definitions.Bash.description).not.toMatch(/choose (file_read|grep|glob|file_edit|file_write)/);
    expect(definitions.mcp__demo__read.description).toBe('Original');
  });

  it('preserves the wrapped legacy executor and its original arguments', async () => {
    const execute = vi.fn().mockResolvedValue({ ok: true });
    const { tools } = legacyModelToolSet({ bash: { inputSchema: {}, execute }, file_read: { inputSchema: {} } });
    const input = { command: 'git status' };
    const options = { toolCallId: 'call' };
    expect(tools.Bash.description).toContain('file_read');
    await expect(tools.Bash.execute(input, options)).resolves.toEqual({ ok: true });
    expect(execute).toHaveBeenCalledWith(input, options);
  });
});
