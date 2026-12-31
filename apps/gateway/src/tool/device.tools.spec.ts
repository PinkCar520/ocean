import { diffCardSchema } from '@ocean/contracts';
import { createDeviceTools, notebookEditDiff } from './device.tools';

function notebookEditTool(result: unknown) {
  const broker = { request: jest.fn().mockResolvedValue(result) };
  const tool = createDeviceTools(broker as never).find(
    (item) => item.name === 'NotebookEdit',
  )!;
  return { broker, tool };
}

describe('NotebookEdit diff 字段（试点）', () => {
  it('replace 结果补 diff：新 cell 源码为 addition 行，结构合 diffCardSchema', async () => {
    const { tool } = notebookEditTool({
      checkpointId: 'c1', path: '/ws/n.ipynb', mode: 'replace', cell_id: 'a',
    });
    const result: any = await tool.execute(
      { path: 'n.ipynb', mode: 'replace', cell_id: 'a', new_source: 'x = 1\ny = 2\n' },
      { runId: 'r', userId: 'u', toolCallId: 'c' } as never,
    );
    expect(result.checkpointId).toBe('c1');
    const card = diffCardSchema.parse(result.diff);
    expect(card.diffId).toBeUndefined();
    expect(card.files).toHaveLength(1);
    expect(card.files[0].path).toBe('n.ipynb');
    expect(card.files[0].additions).toBe(2);
    expect(card.totalAdditions).toBe(2);
    expect(card.files[0].hunks[0].lines).toEqual([
      { lineNumber: 1, type: 'addition', content: 'x = 1' },
      { lineNumber: 2, type: 'addition', content: 'y = 2' },
    ]);
    expect(card.truncated).toBe(false);
  });

  it('insert 同样带 diff；delete 只给统计行', async () => {
    const insert = notebookEditDiff({
      path: 'n.ipynb', mode: 'insert', cell_type: 'code', new_source: 'print(1)',
    });
    expect(insert.files[0].hunks[0].lines).toHaveLength(1);

    const { tool } = notebookEditTool({ checkpointId: 'c2', mode: 'delete' });
    const result: any = await tool.execute(
      { path: 'n.ipynb', mode: 'delete', cell_id: 'a' },
      { runId: 'r', userId: 'u', toolCallId: 'c' } as never,
    );
    expect(result.diff.files[0].hunks).toEqual([]);
    expect(result.diff.totalAdditions).toBe(0);
  });

  it('超 200 行截断并标 truncated，统计仍为全量', () => {
    const source = Array.from({ length: 250 }, (_, i) => `line ${i}`).join('\n');
    const card = notebookEditDiff({
      path: 'n.ipynb', mode: 'replace', cell_id: 'a', new_source: source,
    });
    expect(card.truncated).toBe(true);
    expect(card.files[0].truncated).toBe(true);
    expect(card.files[0].hunks[0].lines).toHaveLength(200);
    expect(card.totalAdditions).toBe(250);
  });

  it('host 结果带 error 或已有 diff 时不覆盖', async () => {
    const failed = notebookEditTool({ error: 'cell not found' });
    const failedResult: any = await failed.tool.execute(
      { path: 'n.ipynb', mode: 'replace', cell_id: 'a', new_source: 'x' },
      { runId: 'r', userId: 'u', toolCallId: 'c' } as never,
    );
    expect(failedResult.diff).toBeUndefined();

    const hostDiff = notebookEditDiff({
      path: 'n.ipynb', mode: 'insert', cell_type: 'code', new_source: 'host',
    });
    const withDiff = notebookEditTool({ checkpointId: 'c3', diff: hostDiff });
    const result: any = await withDiff.tool.execute(
      { path: 'n.ipynb', mode: 'replace', cell_id: 'a', new_source: 'x' },
      { runId: 'r', userId: 'u', toolCallId: 'c' } as never,
    );
    expect(result.diff).toBe(hostDiff);
  });
});

describe('preview device tool (docs/specs/preview-tool-and-prompts.md)', () => {
  it('routes status/start to the workspace host without blanket approval', async () => {
    const broker = { request: jest.fn().mockResolvedValue({ running: null }) };
    const tool = createDeviceTools(broker as never).find((item) => item.name === 'preview')!;
    expect(tool.requiresApproval).toBeUndefined();
    await tool.execute({ action: 'status' }, { runId: 'r', userId: 'u', toolCallId: 'c' } as never);
    expect(broker.request).toHaveBeenCalledWith('preview', { action: 'status' }, expect.anything());
    await expect(tool.execute({ action: 'bogus' }, { runId: 'r', userId: 'u', toolCallId: 'c' } as never))
      .rejects.toThrow('Invalid preview request');
  });
});
