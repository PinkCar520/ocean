import { childPolicy, permitsSubagentTool, policyForRun, permitsSubagentMcpServer, subagentToolInputSchema, resolveInlineMcp } from './subagent-policy';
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

import { z } from 'zod';
it('composes named MCP servers without expanding parent, Skill or explicit tool scope', () => {
 process.env.OCEAN_SUBAGENT_POLICIES = JSON.stringify({ reader: { mcpServers: ['docs'] }, broad: { mcpServers: ['docs', 'other'], allowedTools: ['*'] }, default: { allowedTools: ['*'] }, invalid: { mcpServers: [{ docs: { args: [] } }] } });
 const parent = childPolicy('reader', null, {});
 expect(parent.mcpServers).toEqual(['docs']);
 expect(permitsSubagentTool(parent, 'mcp_call_tool')).toBe(true);
 expect(permitsSubagentTool(parent, 'mcp__docs:search')).toBe(true);
 expect(permitsSubagentTool(parent, 'mcp__other:search')).toBe(false);
 const child = childPolicy('broad', 'parent', { subagentPolicy: parent });
 expect(child.mcpServers).toEqual(['docs']);
 for (const name of ['mcp_call_tool','mcp_read_resource','mcp_list_prompts','mcp_get_prompt']) {
  expect(permitsSubagentMcpServer(child, name, 'docs')).toBe(true);
  expect(permitsSubagentMcpServer(child, name, 'other')).toBe(false);
  expect(permitsSubagentMcpServer(child, name, undefined)).toBe(false);
 }
 const schema = subagentToolInputSchema(child, 'mcp_get_prompt', z.object({ server: z.string(), name: z.string() }));
 expect(schema.safeParse({ server: 'docs', name: 'review' }).success).toBe(true);
 expect(schema.safeParse({ server: 'other', name: 'review' }).success).toBe(false);
 expect(permitsSubagentTool(childPolicy('default', null, {}), 'mcp_call_tool')).toBe(false);
 expect(permitsSubagentTool({ ...child, skillToolScopes: [[]] }, 'mcp_call_tool')).toBe(false);
 expect(() => childPolicy('invalid', null, {})).toThrow('MCP transport');
 expect(() => policyForRun('child', { subagentPolicy: { ...child, mcpServers: ['../other'] } })).toThrow('Invalid persisted');
});

it('freezes operator-only inline identities, excludes secrets from Run metadata and rejects changed or rebound configuration', () => {
 const configure = (command: string) => process.env.OCEAN_SUBAGENT_POLICIES = JSON.stringify({
  parent: { mcpServers: [{ docs: { command, args: ['fixture.mjs'], env: { TOKEN: 'private-test-value' } } }] },
  nested: { mcpServers: ['docs'] },
  rebound: { mcpServers: [{ docs: { command: 'different' } }] },
 });
 configure('node');
 const parent = childPolicy('parent', null, {});
 expect(parent.mcpServers).toEqual(['docs']);
 expect(JSON.stringify(parent)).not.toContain('private-test-value');
 expect(resolveInlineMcp(parent, 'docs')).toMatchObject({ command: 'node', transport: 'stdio' });
 const nested = childPolicy('nested', 'parent', { subagentPolicy: parent });
 expect(resolveInlineMcp(nested, 'docs')).toMatchObject({ command: 'node' });
 expect(() => childPolicy('rebound', 'parent', { subagentPolicy: parent })).toThrow('replace');
 configure('changed');
 expect(() => resolveInlineMcp(parent, 'docs')).toThrow('configuration changed');
});
