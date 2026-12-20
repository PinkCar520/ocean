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
  it('returns null without a parseable plan', () => {
    expect(projectTodo('随便聊聊', [], false)).toBeNull();
    expect(projectTodo(null, [], false)).toBeNull();
  });
});
