import { describe, expect, it } from 'vitest';
import { createHostedPlan, readHostedPlan, applyHostedPlanFileTool } from './hostedPlan.js';

describe('durable private plan document', () => {
  it('binds exact identity and restores validated revisions', () => {
    const plan = createHostedPlan('r', 's', 'policy');
    const written = applyHostedPlanFileTool(plan, 'Write', { path: plan.path, content: 'A\nB' });
    const next = readHostedPlan(written.plan, 'r', 's');
    expect(next.revision).toBe(1);
    expect(applyHostedPlanFileTool(next, 'Read', { file_path: plan.path, offset: 2 }).result.data).toMatchObject({ content: 'B' });
    expect(() => readHostedPlan(next, 'other', 's')).toThrow();
    expect(() => readHostedPlan(next, 'r', 'other')).toThrow();
    expect(() => readHostedPlan({ ...next, content: 'forged' }, 'r', 's')).toThrow();
    expect(() => applyHostedPlanFileTool(next, 'Write', { path: '/workspace/real', content: 'x' })).toThrow();
    const edited = applyHostedPlanFileTool(next, 'Edit', { path: next.path, old_string: 'B', new_string: 'C' });
    expect(edited.plan.content).toBe('A\nC');
    expect(edited.plan.digest).not.toBe(next.digest);
    expect(edited.plan.revision).toBe(2);
  });
});
