import { describe, expect, it } from 'vitest';
import { validateCachedCompaction, validateHistoryCompactionBoundary } from './context-engine.js';
import { AgentExecutionDriver, planAgentTurn, nextAgentExecutionDirective, planDurableModelDecision, planAgentExecutionResume, planAgentCompletion, planAgentFailure } from './agent-execution-engine.js';

const calls = [
  { id: 'a', name: 'read', input: { path: 'one' } },
  { id: 'b', name: 'write', input: { path: 'two' } },
];

describe('shared inline/durable execution protocol', () => {
  it('rejects missing or blank session identifiers for durable resume', async () => {
    const { AgentExecutionEngine } = await import('./agent-execution-engine.js');
    const { MemoryRuntimeEventStore } = await import('./runtime-memory-store.js');
    const engine = AgentExecutionEngine.durable(new MemoryRuntimeEventStore());
    await expect(engine.assertDurableSession('run', '')).rejects.toThrow(/required/);
    await expect(engine.assertDurableSession('run', 'session-a')).rejects.toThrow(/not found/);
    await engine.startDurableModel('run', 'session-a');
    await expect(engine.assertDurableSession('run', 'session-b')).rejects.toThrow(/mismatch/);
    await expect(engine.assertDurableSession('run', 'session-a')).resolves.toBeUndefined();
  });
  it('rejects lossy JSON tool arguments before durable dispatch', () => {
    for (const input of [{ limit: Number.NaN }, { nested: [Infinity] }, { key: undefined },
      { cb: () => 1 }, { date: new Date() }]) {
      expect(() => nextAgentExecutionDirective({
        kind: 'tools', calls: [{ id: 'call', name: 'echo', input }],
      })).toThrow(/non-serializable|non-JSON/);
    }
  });
  it('rejects oversized durable tool arguments before persistence', () => {
    expect(() => nextAgentExecutionDirective({
      kind: 'tools', calls: [{ id: 'oversized', name: 'echo', input: { value: 'x'.repeat(4 * 1024 * 1024) } }],
    })).toThrow(/oversized durable tool input/);
  });
  it('uses one production driver for inline and durable model turns', () => {
    const driver = new AgentExecutionDriver();
    const decision = { kind: 'tools' as const, calls };
    expect(driver.decide(decision)).toMatchObject({ kind: 'dispatch', call: calls[0] });
    expect(driver.resume(decision, new Set(['a']), {
      unfinishedTool: false, pendingDeliveryIds: [],
    })).toMatchObject({ kind: 'dispatch', call: calls[1] });
    expect(driver.resume(decision, new Set(['a']), {
      unfinishedTool: true, pendingDeliveryIds: [],
    })).toEqual({ kind: 'wait_for_host' });
    expect(driver.completion(true)).toEqual({ kind: 'commit_completion' });
    expect(driver.completion(false, 'continue')).toEqual({ kind: 'continue_model', feedback: 'continue' });
    expect(driver.failure(true)).toEqual({ kind: 'retry', state: 'queued' });
    expect(driver.failure(false)).toEqual({ kind: 'terminate', state: 'failed' });
  });
  it('completes text without tools in either driver', () => {
    const decision = { kind: 'complete' as const, text: 'ok' };
    expect(nextAgentExecutionDirective(decision)).toEqual(planDurableModelDecision(decision));
  });
  it('dispatches one sequential invocation at a time across both drivers', () => {
    const decision = { kind: 'tools' as const, calls };
    const claimed = new Set<string>();
    for (const call of calls) {
      expect(nextAgentExecutionDirective(decision, { claimedIds: claimed })).toMatchObject({ kind: 'dispatch', call });
      expect(planDurableModelDecision(decision, claimed)).toMatchObject({ kind: 'dispatch', call });
      claimed.add(call.id);
    }
    expect(nextAgentExecutionDirective(decision, { claimedIds: claimed })).toEqual({ kind: 'awaiting_results' });
  });
  it('refuses non-prefix claims and unknown journal entries', () => {
    expect(() => nextAgentExecutionDirective({ kind: 'tools', calls }, { claimedIds: new Set(['b']) })).toThrow(/Non-contiguous/);
    expect(() => nextAgentExecutionDirective({ kind: 'tools', calls }, { claimedIds: new Set(['missing']) })).toThrow(/absent/);
  });
  it('blocks dispatch while an earlier external effect is unresolved', () => {
    expect(() => nextAgentExecutionDirective({ kind: 'tools', calls }, { claimedIds: new Set(['a']), unresolved: true })).toThrow(/unresolved/);
  });
  it('does not dispatch a sibling while its predecessor is pending in outbox', () => {
    const decision = { kind: 'tools' as const, calls };
    expect(planAgentExecutionResume(decision, new Set(), {
      unfinishedTool: false, pendingDeliveryIds: ['a'],
    })).toEqual({ kind: 'wait_for_host' });
    expect(planAgentExecutionResume(decision, new Set(['a']), {
      unfinishedTool: true, pendingDeliveryIds: [],
    })).toEqual({ kind: 'wait_for_host' });
    expect(planAgentExecutionResume(decision, new Set(['a']), {
      unfinishedTool: false, pendingDeliveryIds: [],
    })).toMatchObject({ kind: 'dispatch', call: calls[1] });
  });
  it('fails closed for inconsistent pending delivery or non-prefix journal', () => {
    const decision = { kind: 'tools' as const, calls };
    expect(() => planAgentExecutionResume(decision, new Set(), {
      unfinishedTool: false, pendingDeliveryIds: ['unrelated'],
    })).toThrow(/reconciliation/);
    expect(() => planAgentExecutionResume(decision, new Set(['b']), {
      unfinishedTool: true, pendingDeliveryIds: [],
    })).toThrow(/Non-contiguous/);
  });
  it('uses one completion policy for Stop hook rejection and verified termination', () => {
    expect(planAgentCompletion({ accepted: true })).toEqual({ kind: 'commit_completion' });
    expect(planAgentCompletion({ accepted: false, feedback: 'keep going' })).toEqual({
      kind: 'continue_model', feedback: 'keep going',
    });
    expect(planAgentCompletion({ accepted: false, feedback: ' ' })).toEqual({ kind: 'reject_completion' });
    expect(planAgentCompletion({ accepted: false })).toEqual({ kind: 'reject_completion' });
  });
  it('shares retry vs terminal failure semantics across hosts', () => {
    expect(planAgentFailure(true)).toEqual({ kind: 'retry', state: 'queued' });
    expect(planAgentFailure(false)).toEqual({ kind: 'terminate', state: 'failed' });
  });
  it('cannot declare completion with outstanding claims', () => {
    expect(() => nextAgentExecutionDirective({ kind: 'complete', text: 'done' }, { claimedIds: new Set(['a']) })).toThrow(/Cannot complete/);
  });
});

describe('Core v2 context integrity acceptance', () => {
  it('accepts a closed plain-text history prefix', () => {
    expect(() => validateHistoryCompactionBoundary([{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'ok' }], 2)).not.toThrow();
  });
  it('refuses to summarize a structured tool invocation', () => {
    expect(() => validateHistoryCompactionBoundary([{ role: 'assistant', toolCalls: [{ id: 'a' }] }], 1)).toThrow(/structured tool/);
  });
  it('refuses non-reducing cached summaries', () => {
    expect(() => validateCachedCompaction(100, 100, 200, [{ role: 'user', text: 'hello' }], 1)).toThrow(/did not reduce/);
  });
});

describe('R01 Core turn orchestration contract', () => {
  it('never calls model when an external effect is unresolved', () => {
    expect(planAgentTurn({ cancelled: false, unfinishedTool: true, pendingDeliveryIds: [] }))
      .toEqual({ kind: 'wait_for_host' });
    expect(planAgentTurn({ cancelled: false, unfinishedTool: false, pendingDeliveryIds: ['pending'] }))
      .toEqual({ kind: 'wait_for_host' });
  });
  it('honors cancellation before dispatch or model calls', () => {
    expect(planAgentTurn({ cancelled: true, unfinishedTool: false, pendingDeliveryIds: [] }))
      .toEqual({ kind: 'cancel' });
  });
  it('does not commit completion while a tool or outbox delivery remains unresolved', () => {
    const complete = { kind: 'complete' as const, text: 'done' };
    expect(planAgentTurn({ cancelled: false, unfinishedTool: true, pendingDeliveryIds: [],
      modelDecision: complete })).toEqual({ kind: 'wait_for_host' });
    expect(() => planAgentTurn({ cancelled: false, unfinishedTool: false, pendingDeliveryIds: ['delivery'],
      modelDecision: complete })).toThrow(/journal reconciliation required/);
    expect(planAgentTurn({ cancelled: false, unfinishedTool: false, pendingDeliveryIds: [],
      modelDecision: complete })).toEqual({ kind: 'complete', text: 'done' });
  });
  it('requests model only when no outstanding host work remains', () => {
    expect(planAgentTurn({ cancelled: false, unfinishedTool: false, pendingDeliveryIds: [] }))
      .toEqual({ kind: 'call_model' });
  });
  it('waits for an enqueued outbox delivery before a tool is claimed', () => {
    expect(planAgentTurn({
      cancelled: false, unfinishedTool: true, pendingDeliveryIds: ['a'],
      modelDecision: { kind: 'tools', calls }, claimedIds: new Set<string>(),
    })).toEqual({ kind: 'wait_for_host' });
    expect(planAgentTurn({
      cancelled: false, unfinishedTool: true, pendingDeliveryIds: ['a'],
      modelDecision: { kind: 'tools', calls }, claimedIds: new Set(['a']),
    })).toEqual({ kind: 'wait_for_host' });
  });
  it('dispatches only the next journal-safe tool', () => {
    const decision = { kind: 'tools' as const, calls };
    expect(planAgentTurn({ cancelled: false, unfinishedTool: false, pendingDeliveryIds: [],
      modelDecision: decision, claimedIds: new Set(['a']) })).toMatchObject({ kind: 'dispatch', call: calls[1] });
  });
});

describe('persisted inline model turn budget', () => {
 it('counts decision boundaries, not interrupted provider attempts or tool steps', async () => {
  const { AgentRuntime } = await import('./agent-runtime.js');
  const { MemoryRuntimeEventStore } = await import('./runtime-memory-store.js');
  const { countInlineModelTurns, hasModelTurnBudget } = await import('./runtime-contract.js');
  const events = new MemoryRuntimeEventStore();
  const runtime = new AgentRuntime(events, { execute: async () => null });
  await expect(runtime.create('invalid', 'session', 0)).rejects.toThrow('Invalid persisted model turn limit');
  await runtime.create('budget', 'session', 2);
  await runtime.transition('budget', 'preparing_context');
  await runtime.transition('budget', 'calling_model');
  await runtime.markInterrupted('budget');
  expect(countInlineModelTurns(await events.read('budget'))).toBe(0);
  await runtime.transition('budget', 'preparing_context');
  await runtime.transition('budget', 'calling_model');
  await runtime.transition('budget', 'persisting_results');
  expect(countInlineModelTurns(await events.read('budget'))).toBe(1);
  expect(hasModelTurnBudget(1, 2)).toBe(true);
  expect(hasModelTurnBudget(2, 2)).toBe(false);
  expect(() => hasModelTurnBudget(-1, 2)).toThrow('Invalid model turn budget');
  expect((await runtime.snapshot('budget')).modelTurnLimit).toBe(2);
  await runtime.create('legacy', 'session');
  expect((await runtime.snapshot('legacy')).modelTurnLimit).toBeUndefined();
 });
});

describe('versioned Skill activation', () => {
 it('persists a binding and rejects a different version or downgrade within a Run', async () => {
  const { AgentRuntime } = await import('./agent-runtime.js');
  const { MemoryRuntimeEventStore } = await import('./runtime-memory-store.js');
  const store = new MemoryRuntimeEventStore();
  const runtime = new AgentRuntime(store, { execute: async () => null });
  await runtime.create('skill-version', 'session');
  await runtime.activateSkill('skill-version', 'review', 'project', [], 'a'.repeat(64));
  await expect(runtime.activateSkill('skill-version', 'review', 'project', ['shell'], 'b'.repeat(64)))
   .rejects.toThrow('Skill revision cannot change');
  await expect(runtime.activateSkill('skill-version', 'review', 'project', ['shell']))
   .rejects.toThrow('Skill revision cannot change');
  expect((await runtime.snapshot('skill-version')).skillToolConstraints.review).toEqual([]);
 });
});

describe('Skill approval requirements', () => {
 it('combines additional approval declarations without granting tools', async () => {
  const { skillRequiresToolApproval } = await import('./skills-runtime.js');
  expect(skillRequiresToolApproval(['read'], [undefined, [], ['write']])).toBe(false);
  expect(skillRequiresToolApproval(['read', 'alias'], [[], ['alias']])).toBe(true);
  const { AgentRuntime } = await import('./agent-runtime.js');
  const { MemoryRuntimeEventStore } = await import('./runtime-memory-store.js');
  const store = new MemoryRuntimeEventStore();
  const runtime = new AgentRuntime(store, { execute: async () => null });
  await runtime.create('approval-binding', 'session');
  const revision = 'c'.repeat(64);
  await runtime.activateSkill('approval-binding', 'review', 'project', ['read'], revision, ['read']);
  await expect(runtime.activateSkill('approval-binding', 'review', 'project', ['read'], revision, []))
   .rejects.toThrow('bound policy');
  await expect(runtime.activateSkill('approval-binding', 'review', 'project', ['read', 'write'], revision, ['read']))
   .rejects.toThrow('bound policy');
  expect((await runtime.snapshot('approval-binding')).skillApprovalTools).toEqual({ review: ['read'] });
 });
});

describe('Runtime identity dictionaries', () => {
 it.each(['__proto__', 'constructor', 'toString'])('preserves Skill scopes and tool claims for identity %s through replay', async id => {
  const { AgentRuntime } = await import('./agent-runtime.js');
  const { MemoryRuntimeEventStore } = await import('./runtime-memory-store.js');
  const { replayRuntime } = await import('./runtime-contract.js');
  const { skillScopesAllowTool } = await import('./skills-runtime.js');
  const { createHash } = await import('node:crypto');
  const store = new MemoryRuntimeEventStore();
  const runtime = new AgentRuntime(store, { execute: async () => null });
  const runId = 'identity-run';
  await runtime.create(runId, 'session');
  await runtime.activateSkill(runId, id, 'project', [], 'a'.repeat(64), ['read']);
  const initial = replayRuntime(runId, await store.read(runId));
  expect(Object.hasOwn(initial.skillToolConstraints, id)).toBe(true);
  expect(Object.values(initial.skillToolConstraints)).toEqual([[]]);
  expect(skillScopesAllowTool('read', Object.values(initial.skillToolConstraints))).toBe(false);
  expect(Object.hasOwn(initial.skillApprovalTools!, id)).toBe(true);
  expect(initial.skillApprovalTools![id]).toEqual(['read']);
  expect(initial.pendingTools[id]).toBeUndefined();
  expect(initial.queuedTools[id]).toBeUndefined();
  await runtime.transition(runId, 'preparing_context');
  await runtime.transition(runId, 'calling_model');
  await runtime.transition(runId, 'validating_tools');
  await runtime.proposeTools(runId, [{ id, name: 'read', input: {} }]);
  await runtime.transition(runId, 'executing_tools');
  const invocation = { id, runId, toolName: 'read', input: {},
   inputDigest: createHash('sha256').update('{}').digest('hex'), host: 'local' as const };
  await runtime.prepareTool(runId, invocation);
  const snapshot = await runtime.snapshot(runId);
  expect(Object.hasOwn(snapshot.queuedTools, id)).toBe(true);
  expect(Object.hasOwn(snapshot.pendingTools, id)).toBe(true);
  expect(snapshot.pendingTools[id]).toBe('prepared');
  await runtime.settlePreparedTool(runId, id, 'succeeded', {});
  const restored = replayRuntime(runId, JSON.parse(JSON.stringify(await store.read(runId))));
  expect(Object.hasOwn(restored.pendingTools, id)).toBe(true);
  expect(restored.pendingTools[id]).toBe('succeeded');
  expect(Object.values(restored.skillToolConstraints)).toEqual([[]]);
 });
});
