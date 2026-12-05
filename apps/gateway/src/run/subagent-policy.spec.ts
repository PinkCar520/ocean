import { childPolicy, permitsSubagentTool, policyForRun } from './subagent-policy';
import { replayRuntime } from '@ocean/core';
const previous = process.env.OCEAN_SUBAGENT_POLICIES;
afterEach(() => { if (previous === undefined) delete process.env.OCEAN_SUBAGENT_POLICIES; else process.env.OCEAN_SUBAGENT_POLICIES = previous; });
describe('Nested agent privilege limits', () => {
 it('does not let a nested broad template widen parent tool or turn permissions', () => {
  process.env.OCEAN_SUBAGENT_POLICIES = JSON.stringify({ reader: { allowedTools: ['echo'], maxTurns: 2 }, broad: { allowedTools: ['*'], maxTurns: 10 } });
  const parent = childPolicy('reader', null, {});
  const child = childPolicy('broad', 'parent-run', { subagentPolicy: parent });
  expect(permitsSubagentTool(child, 'echo')).toBe(true);
  expect(permitsSubagentTool(child, 'counter.increment')).toBe(false);
  expect(child.maxTurns).toBe(2);
 });
 it('rejects invalid configured turn limits instead of coercing/clamping them', () => {
  process.env.OCEAN_SUBAGENT_POLICIES = '{"reader":{"maxTurns":"Infinity"}}';
  expect(() => childPolicy('reader', null, {})).toThrow();
 });
});

it('inherits restrictive Skill scope and mandatory approval through nested children without copying command grants', () => {
 process.env.OCEAN_SUBAGENT_POLICIES = JSON.stringify({ broad: { allowedTools: ['*'] } });
 const runtime = replayRuntime('parent', [
  { type: 'run.created', runId: 'parent', sessionId: 'session', at: '2026-12-05T00:00:00Z' },
  { type: 'skill.activated', runId: 'parent', at: '2026-12-05T00:00:00Z', skillId: 'dynamic', source: 'registry',
    skillRevision: 'a'.repeat(64), allowedTools: ['echo', 'delegate_task'], requiresApproval: ['echo'] },
 ]);
 const child = childPolicy('broad', null, { selectedSkillApprovalTools: ['grep'] }, runtime);
 expect(permitsSubagentTool(child, 'echo')).toBe(true);
 expect(permitsSubagentTool(child, 'file_read')).toBe(false);
 expect(child.skillApprovalTools).toEqual(['grep', 'echo']);
 const nested = childPolicy('broad', 'child', { subagentPolicy: child });
 expect(permitsSubagentTool(nested, 'file_read')).toBe(false);
 expect(nested.skillApprovalTools).toEqual(['grep', 'echo']);
 expect(() => policyForRun('child', { subagentPolicy: { ...child, skillToolScopes: ['*'] } })).toThrow('Invalid persisted subagent policy');
 const empty = childPolicy('broad', null, {}, { ...runtime, skillToolConstraints: { dynamic: [] } });
 expect(permitsSubagentTool(empty, 'echo')).toBe(false);
});
