import { describe, expect, it } from 'vitest';
import { projectTodo } from './todo-projection';

const plan = '- 修复代码\n- 测试通过';
describe('todo projection', () => {
  it('derives status from tool evidence, not model text', () => {
    const snap = projectTodo(plan, [{
      id: 'm1', role: 'assistant',
      parts: [
        { type: 'text', text: '全部完成！' },
        { type: 'tool-file_edit', toolName: 'file_edit', state: 'output-available', input: { path: 'src/a.ts' }, output: {} },
        { type: 'tool-bash', toolName: 'bash', state: 'output-available', input: { command: 'pnpm test' }, output: { exitCode: 0 } },
      ],
    }], true)!;
    expect(snap.steps.map(s => s.status)).toEqual(['completed', 'completed']);
  });
  it('completes approval steps from approval evidence', () => {
    const snap = projectTodo('- 确认方案\n- 修复代码', [{
      id: 'm1', role: 'assistant',
      parts: [
        { type: 'tool-ExitPlanMode', toolName: 'ExitPlanMode', state: 'output-available', input: {}, output: {} },
        { type: 'tool-file_edit', toolName: 'file_edit', state: 'output-available', input: { path: 'src/a.ts' }, output: {} },
      ],
    }], true)!;
    expect(snap.steps.map(s => s.status)).toEqual(['completed', 'completed']);
    expect(snap.closed).toBe(true);
  });
  it('does not fabricate exitCode 0 for bash test evidence', () => {
    const snap = projectTodo(plan, [{
      id: 'm1', role: 'assistant',
      parts: [
        { type: 'tool-file_edit', toolName: 'file_edit', state: 'output-available', input: { path: 'src/a.ts' }, output: {} },
        { type: 'tool-bash', toolName: 'bash', state: 'output-available', input: { command: 'pnpm test' }, output: {} },
      ],
    }], true)!;
    expect(snap.steps.map(s => s.status)).toEqual(['completed', 'pending_confirmation']);
  });
  it('closes all-completed snapshots so measurement is logged', () => {
    const snap = projectTodo(plan, [{
      id: 'm1', role: 'assistant',
      parts: [
        { type: 'tool-file_edit', toolName: 'file_edit', state: 'output-available', input: { path: 'src/a.ts' }, output: {} },
        { type: 'tool-bash', toolName: 'bash', state: 'output-available', input: { command: 'pnpm test' }, output: { exitCode: 0 } },
      ],
    }], true)!;
    expect(snap.closed).toBe(true);
  });
  it('returns null without a parseable plan', () => {
    expect(projectTodo('随便聊聊', [], false)).toBeNull();
    expect(projectTodo(null, [], false)).toBeNull();
  });
});
