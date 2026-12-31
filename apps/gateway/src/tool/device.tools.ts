import { z } from 'zod';
import { diffCardSchema, lspInputSchema, type DiffCard } from '@ocean/contracts';
import { DeviceRpcBroker } from './device-rpc.broker';
import { TerminalToolError, type Tool } from './tool.types';

/** 与 code.diff 单文件 hunk 行数上限一致。 */
const NOTEBOOK_DIFF_MAX_LINES = 200;

/**
 * NotebookEdit 结果的 diff 字段（试点）：gateway 只有编辑输入、没有
 * host 侧的 before 内容，故 insert/replace 以新 cell 源码为 addition
 * 行展示，delete 只给统计行；真正的 before/after 由本地写面填充。
 */
export function notebookEditDiff(input: z.infer<typeof editSchema>): DiffCard {
  const source = input.new_source ?? '';
  const allLines = source === '' ? [] : source.replace(/\n$/, '').split('\n');
  const truncated = allLines.length > NOTEBOOK_DIFF_MAX_LINES;
  const lines = allLines.slice(0, NOTEBOOK_DIFF_MAX_LINES).map((content, index) => ({
    lineNumber: index + 1,
    type: 'addition' as const,
    content,
  }));
  return diffCardSchema.parse({
    files: [{
      path: input.path,
      status: 'modified',
      additions: allLines.length,
      deletions: 0,
      hunks: lines.length > 0
        ? [{ header: `@@ cell ${input.cell_id ?? 'new'} (${input.mode}) @@`, lines }]
        : [],
      truncated,
    }],
    totalAdditions: allLines.length,
    totalDeletions: 0,
    truncated,
  });
}

function withNotebookDiff(result: unknown, input: z.infer<typeof editSchema>): unknown {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  const record = result as Record<string, unknown>;
  if (record.error || record.diff) return result;
  try {
    return { ...record, diff: notebookEditDiff(input) };
  } catch {
    // diff 是展示字段，构造失败不影响工具结果本身。
    return result;
  }
}

const notebookPath = z.string().min(1).max(4096).refine(value => /\.ipynb$/i.test(value), 'Notebook path must end in .ipynb.');
const readSchema = z.object({ path: notebookPath }).strict();
const fileReadSchema = z.object({
  path: z.string().min(1).max(4096),
  offset: z.number().int().min(0).max(1_000_000).optional(),
  limit: z.number().int().min(1).max(1_000).optional(),
}).strict();
const filePath = z.string().min(1).max(4096);
const text = z.string().max(2 * 1024 * 1024);
const fileWriteSchema = z.object({ path: filePath, content: text }).strict();
const fileEditSchema = z.object({ path: filePath, old_string: text.min(1), new_string: text, replace_all: z.boolean().optional() }).strict();
const filePatchSchema = z.object({ path: filePath, edits: z.array(z.object({ old_string: text.min(1), new_string: text }).strict()).min(1).max(100) }).strict();
const previewSchema = z.object({
  action: z.enum(['status', 'start', 'stop', 'restart']),
  name: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/).optional(),
}).strict();
const editSchema = z.object({
  path: notebookPath,
  mode: z.enum(['replace', 'insert', 'delete']).default('replace'),
  cell_id: z.string().min(1).max(256).optional(),
  cell_type: z.enum(['code', 'markdown']).optional(),
  new_source: z.string().max(2 * 1024 * 1024).optional(),
}).strict().superRefine((value, context) => {
  if (value.mode !== 'insert' && !value.cell_id) context.addIssue({ code: 'custom', message: 'cell_id is required for replace and delete.' });
  if (value.mode === 'insert' && !value.cell_type) context.addIssue({ code: 'custom', message: 'cell_type is required for insert.' });
  if (value.mode !== 'delete' && value.new_source === undefined) context.addIssue({ code: 'custom', message: 'new_source is required for replace and insert.' });
});

export function createDeviceTools(broker: DeviceRpcBroker): Tool[] {
  return [
    {
      name: 'NotebookRead',
      effect: 'read',
      description: 'Read a Jupyter notebook on the connected local device. An owned conversation session is required.',
      inputSchema: readSchema,
      async execute(input, ctx) {
        const parsed = readSchema.safeParse(input);
        if (!parsed.success) throw new TerminalToolError(`Invalid notebook read: ${parsed.error.message}`);
        return broker.request('NotebookRead', parsed.data, ctx);
      },
    },
    {
      name: 'NotebookEdit',
      description: 'Replace, insert or delete a cell in a previously read local Jupyter notebook. Requires approval.',
      inputSchema: editSchema,
      requiresApproval: true,
      async execute(input, ctx) {
        const parsed = editSchema.safeParse(input);
        if (!parsed.success) throw new TerminalToolError(`Invalid notebook edit: ${parsed.error.message}`);
        const result = await broker.request('NotebookEdit', parsed.data, ctx);
        return withNotebookDiff(result, parsed.data);
      },
    },
    {
      name: 'local_file_read',
      effect: 'read',
      description: 'Read a text file, image, or notebook from the connected local workspace. Supports 0-based line offset and limit for text.',
      inputSchema: fileReadSchema,
      async execute(input, ctx) {
        const parsed = fileReadSchema.safeParse(input);
        if (!parsed.success) throw new TerminalToolError(`Invalid file read: ${parsed.error.message}`);
        return broker.request('file_read', parsed.data, ctx);
      },
    },
    ...([
      ['local_file_write', 'file_write', fileWriteSchema, 'Create or overwrite a file in the connected workspace.'],
      ['local_file_edit', 'file_edit', fileEditSchema, 'Replace exact text in a connected workspace file.'],
      ['local_file_patch', 'file_patch', filePatchSchema, 'Apply multiple exact, non-overlapping replacements to a connected workspace file.'],
    ] as const).map(([name, method, schema, description]): Tool => ({
      name, description, inputSchema: schema, requiresApproval: true,
      async execute(input, ctx) {
        const parsed = schema.safeParse(input);
        if (!parsed.success) throw new TerminalToolError(`Invalid file operation: ${parsed.error.message}`);
        return broker.request(method, parsed.data, ctx);
      },
    })),
    {
      name: 'preview',
      description: 'Inspect, start, stop or restart the dev server preview for the connected local workspace. status is read-only; start/stop/restart follow the permission policy. This is the only way to start a preview: do not probe ports or launch background servers through the shell.',
      inputSchema: previewSchema,
      effect: 'non-idempotent-write',
      async execute(input, ctx) {
        const parsed = previewSchema.safeParse(input);
        if (!parsed.success) throw new TerminalToolError(`Invalid preview request: ${parsed.error.message}`);
        return broker.request('preview', parsed.data, ctx);
      },
    },
    {
      name: 'local_lsp',
      description: 'Use a configured local language server for code navigation in the connected workspace.',
      inputSchema: lspInputSchema,
      effect: 'read',
      async execute(input, ctx) {
        const parsed = lspInputSchema.safeParse(input);
        if (!parsed.success) throw new TerminalToolError(`Invalid language server request: ${parsed.error.message}`);
        return broker.request('lsp', parsed.data, ctx);
      },
    },
  ];
}
