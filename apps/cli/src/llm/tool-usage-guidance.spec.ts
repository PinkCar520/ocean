import { describe, expect, it, vi } from 'vitest';
import { modelToolDefinitions, legacyModelToolSet, projectModelToolNames, restoreHostToolNames } from './model-tool-names.js';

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
  expect(definitions.Read.description).toContain('offset starts at 1')
  expect(definitions.Read.description).toContain('PDF pages')
  expect(definitions.Grep.description).toContain('native ripgrep')
  expect(definitions.Grep.description).toContain('multiline: true')
  expect(definitions.Glob.description).toContain('modification time')
  expect(definitions.Edit.description).not.toContain('error if you attempt an edit without reading')
})

it('exposes one canonical model name for each internal tool and rejects old model aliases', () => {
  const tools = Object.fromEntries(['file_read', 'file_edit', 'file_write', 'grep', 'glob'].map(id => [id, { inputSchema: {} }]))
  const catalog = modelToolDefinitions(tools)
  expect(Object.keys(catalog.definitions)).toEqual(['Read', 'Edit', 'Write', 'Grep', 'Glob'])
  for (const [id, name] of [['file_read','Read'],['file_edit','Edit'],['file_write','Write'],['grep','Grep'],['glob','Glob']]) {
    expect(catalog.hostName(name)).toBe(id)
    expect(() => catalog.validateModelCall(name, name === 'Read' ? {file_path:'/workspace/file'} : {})).not.toThrow()
    expect(() => catalog.validateModelCall(id, {})).toThrow('Internal tool alias')
  }
})

it('publishes a strict reference Read schema and converts one-based ranges before the Host executor', async () => {
  const execute = vi.fn().mockResolvedValue({data:'ok'});
  const {tools,hostName} = legacyModelToolSet({file_read:{inputSchema:{},execute}});
  expect(tools.Read.inputSchema.safeParse({file_path:'/a',offset:2,limit:1000}).success).toBe(true);
  expect(tools.Read.inputSchema.safeParse({file_path:'/a',limit:1001}).success).toBe(false);
  expect(tools.Read.inputSchema.safeParse({path:'/a'}).success).toBe(false);
  expect(tools.Read.inputSchema.safeParse({file_path:'/a',path:'/b'}).success).toBe(false);
  await tools.Read.execute({file_path:'/a',offset:2,limit:3},{toolCallId:'read'});
  expect(execute).toHaveBeenCalledWith({path:'/a',offset:1,limit:3},{toolCallId:'read'});
  await expect(tools.Read.execute({path:'/a'},{})).resolves.toHaveProperty('error');
  expect(execute).toHaveBeenCalledTimes(1);
  const history: import('ai').ModelMessage[] = [{role:'assistant',content:[{type:'tool-call',toolCallId:'a',toolName:'file_read',input:{path:'/a',offset:1,limit:3}}]}];
  const projected = projectModelToolNames(history);
  expect(projected).toMatchObject([{content:[{toolName:'Read',input:{file_path:'/a',offset:2,limit:3}}]}]);
  expect(restoreHostToolNames(projected,hostName)).toEqual(history);
});
