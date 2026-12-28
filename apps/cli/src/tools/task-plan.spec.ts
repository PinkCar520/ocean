import { mkdtemp, rm } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionStore } from '../utils/session-store.js';
import { createTaskPlanTool, type TaskPlanToolResult } from './task-plan.js';

function assertPlan(result: TaskPlanToolResult): asserts result is Exclude<TaskPlanToolResult, { error: string }> {
  if ('error' in result) throw new Error(result.error);
}

describe('CLI native session todo (one system, evidence gate)', () => {
  let tempRoot = '';
  afterEach(async () => { if (tempRoot) await rm(tempRoot, { recursive: true, force: true }); });

  it('persists the contracts snapshot and derives completion from evidence', async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ocean-task-plan-'));
    const workspace = path.join(tempRoot, 'workspace');
    const store = new SessionStore(path.join(tempRoot, 'sessions'));
    const session = await store.create(workspace);
    const tool = createTaskPlanTool({ workspace, getSessionId: () => session.id, storage: store });
    const started = await tool.execute({ action: 'start', subjects: [
      { subject: '修复代码', doneWhen: { kind: 'artifact' } },
      { subject: '测试通过', doneWhen: { kind: 'test' } },
      { subject: '确认关闭', doneWhen: { kind: 'manual' } },
    ] });
    assertPlan(started);
    expect(started).toMatchObject({ mode: 'auto', revision: 1 });
    expect(started.tasks.map(t => t.id)).toEqual(['step-1', 'step-2', 'step-3']);
    expect(await tool.isPlanMode()).toBe(false);
    const refused = await tool.execute({ action: 'update', id: 'step-1', status: 'done' });
    expect(refused).toMatchObject({ error: expect.stringContaining('no matching execution evidence') });
    await tool.observeToolResult('file_edit', { path: 'src/a.ts' }, { data: { ok: true } });
    const confirmed = await tool.execute({ action: 'update', id: 'step-1', status: 'done' });
    assertPlan(confirmed);
    expect(confirmed.tasks[0]).toMatchObject({ id: 'step-1', status: 'done' });
    await tool.observeToolResult('bash', { command: 'pnpm test' }, { data: { stdout: 'ok' } });
    let listed = await tool.execute({ action: 'list' });
    assertPlan(listed);
    expect(listed.tasks[1].status).toBe('pending_confirmation');
    await tool.observeToolResult('AskUserQuestion', {}, { data: { answer: 'yes' } });
    listed = await tool.execute({ action: 'list' });
    assertPlan(listed);
    expect(listed.tasks[1].status).toBe('done');
    const manual = await tool.execute({ action: 'update', id: 'step-3', status: 'done' });
    expect(manual).toMatchObject({ error: expect.stringContaining('human confirmation'),
      tasks: expect.arrayContaining([expect.objectContaining({ id: 'step-3', status: 'pending_confirmation' })]) });
    const stored = (await store.load(session.id, workspace)).plan;
    expect(stored?.todo?.source).toBe('model');
    expect(stored?.todo?.steps).toHaveLength(3);
    const exited = await tool.execute({ action: 'exit' });
    assertPlan(exited);
    expect(exited).toMatchObject({ mode: 'auto', tasks: [] });
    expect((await store.load(session.id, workspace)).plan?.todo).toBeNull();
  });

  it('instantiates an SOP AGP declaration and never replaces an active list', async () => {
    const tool = createTaskPlanTool({ workspace: os.tmpdir(), getSessionId: () => 'sop-session' });
    const declaration = { protocol: 'AGP/1.0' as const, steps: [
      { id: 'reproduce', title: '复现', dependsOn: [], doneWhen: { kind: 'manual' as const } },
      { id: 'fix', title: '修复', dependsOn: ['reproduce'], doneWhen: { kind: 'artifact' as const } },
    ] };
    expect(await tool.declareAgp(declaration)).toBe(true);
    expect(await tool.declareAgp(declaration)).toBe(false);
    const listed = await tool.execute({ action: 'list' });
    assertPlan(listed);
    expect(listed.tasks.map(t => t.id)).toEqual(['reproduce', 'fix']);
    expect(await tool.execute({ action: 'update', id: 'fix', status: 'doing' }))
      .toMatchObject({ error: expect.stringContaining('blocked by') });
  });

  it('start refuses to overwrite an active list; exit then start works', async () => {
    const tool = createTaskPlanTool({ workspace: os.tmpdir(), getSessionId: () => 'overwrite-session' });
    await tool.execute({ action: 'start', subjects: ['First list'] });
    const refused = await tool.execute({ action: 'start', subjects: ['Second list'] });
    expect(refused).toMatchObject({ error: expect.stringContaining('active todo list') });
    const listed = await tool.execute({ action: 'list' });
    assertPlan(listed);
    expect(listed.tasks.map(t => t.subject)).toEqual(['First list']);
    await tool.execute({ action: 'exit' });
    const restarted = await tool.execute({ action: 'start', subjects: ['Second list'] });
    assertPlan(restarted);
    expect(restarted.tasks.map(t => t.subject)).toEqual(['Second list']);
  });

  it('add refuses a closed list instead of reviving it', async () => {
    const closed = {
      revision: 3, mode: 'auto' as const,
      todo: {
        version: 1 as const, source: 'model' as const, revision: 3,
        toolCallsSinceUpdate: 0, closed: true,
        steps: [{ id: 'step-1', title: 'Old step', dependsOn: [], doneWhen: { kind: 'manual' as const }, status: 'completed' as const }],
      },
    };
    const storage = {
      load: async () => ({ plan: closed }),
      savePlan: async (_id: string, _ws: string, plan: unknown) => ({ plan }),
    };
    const tool = createTaskPlanTool({
      workspace: os.tmpdir(), getSessionId: () => 'closed-session',
      storage: storage as never,
    });
    const refused = await tool.execute({ action: 'add', subject: 'New step' });
    expect(refused).toMatchObject({ error: expect.stringContaining('closed') });
    const listed = await tool.execute({ action: 'list' });
    assertPlan(listed);
    expect(listed.tasks.map(t => t.subject)).toEqual(['Old step']);
  });

  it('isolates lists by session and requires valid action fields', async () => {
    const active = { id: 'session-a' };
    const tool = createTaskPlanTool({ workspace: os.tmpdir(), getSessionId: () => active.id });
    await tool.execute({ action: 'start', subjects: ['A task'] });
    active.id = 'session-b';
    expect(await tool.execute({ action: 'list' })).toMatchObject({ mode: 'auto', tasks: [] });
    expect(await tool.execute({ action: 'update', id: 'missing', status: 'done' })).toHaveProperty('error');
  });
});
