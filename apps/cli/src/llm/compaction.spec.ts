import { describe, it, expect, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { ModelMessage } from 'ai';
const { generate } = vi.hoisted(() => ({ generate: vi.fn() }));
vi.mock('ai', async (original) => ({ ...await original<typeof import('ai')>(), generateText: generate }));
import { compactContext, contextTokens, type Compaction } from './compaction.js';
import { SessionStore } from '../utils/session-store.js';

const summary = { goal: 'Fix src/login.ts', constraints: ['No new dependencies'], fileChanges: ['src/login.ts'], failedTests: ['login rejects expired token'], completedTools: ['read login.ts'], pendingWork: ['Run login tests'] };
function history(): ModelMessage[] {
  return Array.from({ length: 12 }, (_, i) => [
    { role: 'user', content: `Fix login ${i} ${'x'.repeat(3000)}` },
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: `call-${i}`, toolName: 'read', input: {} }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: `call-${i}`, toolName: 'read', output: { type: 'text', value: 'source' } }] },
    { role: 'assistant', content: 'Next step' },
  ]).flat() as ModelMessage[];
}

describe('automatic context compaction', () => {
  it('keeps small contexts unchanged without invoking the model', async () => {
    generate.mockClear();
    const messages: ModelMessage[] = [{ role: 'user', content: 'hello' }];
    expect(await compactContext(messages, { model: {}, systemPrompt: '', persist: vi.fn() })).toBe(messages);
    expect(generate).not.toHaveBeenCalled();
  });

  it('reserves request-only recovery data without treating it as a transcript boundary', async () => {
    generate.mockClear();
    const messages: ModelMessage[] = [{ role: 'user', content: 'A required current request' }];
    const persist = vi.fn();
    const options = { model: {}, systemPrompt: '', budget: 600, persist };
    expect(await compactContext(messages, options)).toEqual(messages);
    const reservedMessages: ModelMessage[] = [{ role: 'user', content: ' old state'.repeat(1000) }];
    await expect(compactContext(messages, { ...options, reservedMessages })).rejects.toThrow(/no safe compaction boundary/i);
    expect(generate).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
  });

  it('reduces context, preserves tool pairs, persists and restores in a fresh process, then compacts again', async () => {
    generate.mockResolvedValue({ text: JSON.stringify(summary) });
    const root = await mkdtemp(join(tmpdir(), 'ocean-compact-'));
    try {
      const store = new SessionStore(join(root, 'sessions'));
      const session = await store.create(root);
      const messages = history();
      await store.save(session.id, root, messages);
      let snapshot: Compaction | undefined;
      const persist = async (value: Compaction) => { await store.saveCompaction(session.id, root, value); snapshot = value; };
      const context = await compactContext(messages, { model: {}, systemPrompt: '', budget: 5000, persist });
      expect(contextTokens(context)).toBeLessThan(contextTokens(messages));
      expect(context[0].content).toContain('No new dependencies');
      expect(context[0].content).toContain('login rejects expired token');
      expect(context.slice(1)).toEqual(messages.slice(snapshot!.covered));
      expect((context[1] as any).role).toBe('user');
      const script = `import {SessionStore} from './src/utils/session-store.ts'; const s=await new SessionStore(process.argv[1]).load(process.argv[2],process.argv[3]); console.log(JSON.stringify(s));`;
      const restored = JSON.parse(execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, join(root, 'sessions'), session.id, root], { encoding: 'utf8' }));
      expect(restored.messages).toEqual(messages);
      expect(restored.compaction).toEqual(snapshot);
      generate.mockClear();
      expect(await compactContext(messages, { model: {}, systemPrompt: '', previous: restored.compaction, persist })).toEqual(context);
      expect(generate).not.toHaveBeenCalled();
      const extended = [...messages, ...history()];
      // Use a unique later transcript; completed call ids remain untouched in the original history.
      await compactContext(extended, { model: {}, systemPrompt: '', previous: snapshot, budget: 5000, persist: async (value) => { snapshot = value; } });
      expect(snapshot!.covered).toBeGreaterThan(restored.compaction.covered);
      expect(generate.mock.calls[0][0].messages[0].content).toContain('No new dependencies');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('does not commit malformed summaries and propagates persistence failures', async () => {
    const persist = vi.fn();
    generate.mockResolvedValue({ text: '{}' });
    await expect(compactContext(history(), { model: {}, systemPrompt: '', budget: 5000, persist })).rejects.toThrow('Context compaction failed');
    expect(persist).not.toHaveBeenCalled();
    generate.mockResolvedValue({ text: JSON.stringify(summary) });
    await expect(compactContext(history(), { model: {}, systemPrompt: '', budget: 5000, persist: async () => { throw new Error('disk unavailable'); } })).rejects.toThrow('Context compaction failed');
  });
});

it('reserves model output and tool space from the configured context window', async () => {
 const { contextBudget } = await import('./compaction.js');
 expect(contextBudget({ contextWindow: 16000, outputReserve: 4000, toolReserve: 2000 })).toBe(10000);
 expect(() => contextBudget({ contextWindow: 4000, outputReserve: 4000 })).toThrow('budget');
});

it('stops repeated failed compaction requests for the same session scope', async () => {
 generate.mockClear(); generate.mockRejectedValue(new Error('upstream unavailable'));
 const options = { model: {}, systemPrompt: '', budget: 5000, scope: 'failure-test', persist: vi.fn() };
 await expect(compactContext(history(), options)).rejects.toThrow('Context compaction failed');
 await expect(compactContext(history(), options)).rejects.toThrow('Context compaction failed');
 await expect(compactContext(history(), options)).rejects.toThrow('Context compaction failed');
 await expect(compactContext(history(), options)).rejects.toThrow('failure limit');
 expect(generate).toHaveBeenCalledTimes(3);
 expect(options.persist).not.toHaveBeenCalled();
});

it('keeps an unresolved tool call on its original side of a compaction boundary', async () => {
 generate.mockClear();
 const messages = history();
 messages.splice(2, 1); // Remove the first call result: a later user boundary is unsafe.
 const persist = vi.fn();
 await expect(compactContext(messages, { model: {}, systemPrompt: '', budget: 5000, scope: 'unresolved-pair', persist }))
   .rejects.toThrow('no safe compaction boundary');
 expect(generate).not.toHaveBeenCalled(); expect(persist).not.toHaveBeenCalled();
});

it('compacts a tool-only step boundary without splitting a call/result pair', async () => {
  generate.mockClear();
  generate.mockResolvedValue({ text: JSON.stringify(summary) });
  const messages: ModelMessage[] = [{ role: 'user', content: 'Run the migration' }];
  for (let i = 0; i < 12; i += 1) {
    messages.push(
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: `step-${i}`, toolName: 'nonreplayable', input: { command: `step ${i}` } }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: `step-${i}`, toolName: 'nonreplayable', output: { type: 'text', value: 'y'.repeat(3000) } }] },
    );
  }
  const result = await compactContext(messages, { model: {}, systemPrompt: '', budget: 5000, boundary: 'any', scope: 'tool-boundary', persist: vi.fn() });
  expect(contextTokens(result)).toBeLessThan(contextTokens(messages));
  expect(result[0].content).toContain('No new dependencies');
  expect(generate.mock.calls[0][0].messages[0].content).toContain('Run the migration');
  const calls = new Set<string>();
  const results = new Set<string>();
  for (const message of result) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part.type === 'tool-call') calls.add(part.toolCallId);
      if (part.type === 'tool-result') results.add(part.toolCallId);
    }
  }
  expect([...calls].every((id) => results.has(id))).toBe(true);
  expect([...results].every((id) => calls.has(id))).toBe(true);
});

it('trusts provider usage over the byte estimate when it fits the budget', async () => {
  generate.mockClear();
  const messages = history();
  const persist = vi.fn();
  const result = await compactContext(messages, { model: {}, systemPrompt: '', budget: 5000, usage: { totalTokens: 100, messageCount: messages.length }, persist });
  expect(result).toBe(messages);
  expect(generate).not.toHaveBeenCalled();
  expect(persist).not.toHaveBeenCalled();
});

it('compacts when provider usage exceeds the budget even if bytes are below it', async () => {
  generate.mockClear();
  generate.mockResolvedValue({ text: JSON.stringify(summary) });
  const messages: ModelMessage[] = [
    { role: 'user', content: 'a'.repeat(300) },
    { role: 'assistant', content: 'b'.repeat(300) },
    { role: 'user', content: 'c'.repeat(300) },
    { role: 'assistant', content: 'd'.repeat(300) },
    { role: 'user', content: 'e'.repeat(300) },
    { role: 'assistant', content: 'f'.repeat(300) },
  ];
  const persist = vi.fn();
  await compactContext(messages, { model: {}, systemPrompt: '', budget: 5000, usage: { totalTokens: 6000, messageCount: messages.length }, scope: 'usage-over-budget', persist });
  expect(generate).toHaveBeenCalledOnce();
  expect(persist).toHaveBeenCalledOnce();
});

it('ignores a usage prefix that no longer fits the transcript', async () => {
  const { tokenCountWithEstimation } = await import('./compaction.js');
  const messages: ModelMessage[] = [{ role: 'user', content: 'short' }];
  expect(tokenCountWithEstimation(messages, { totalTokens: 10, messageCount: 2 })).toBe(contextTokens(messages));
  expect(tokenCountWithEstimation(messages, { totalTokens: 10, messageCount: 0 })).toBe(10 + contextTokens(messages));
});

it('adjusts provider usage across a persisted summary instead of ignoring it', async () => {
  generate.mockClear();
  generate.mockResolvedValue({ text: JSON.stringify(summary) });
  const messages = history();
  let snapshot: Compaction | undefined;
  await compactContext(messages, { model: {}, systemPrompt: '', budget: 5000, scope: 'usage-snapshot-1', persist: async (value) => { snapshot = value; } });
  expect(snapshot).toBeDefined();
  generate.mockClear();
  const result = await compactContext(messages, {
    model: {}, systemPrompt: '', budget: 5000, scope: 'usage-snapshot-2', previous: snapshot,
    usage: { totalTokens: 6000, messageCount: messages.length },
    persist: vi.fn(),
  });
  expect(result[0].content).toContain('No new dependencies');
  expect(generate).not.toHaveBeenCalled();
});


it('counts serialized context with the selected BPE tokenizer rather than byte division', async () => {
 const { countTextTokens } = await import('@ocean/core');
 const { contextTokens } = await import('./compaction.js');
 const messages = [{ role: 'user', content: '你好，世界。Hello world!' }] as any;
 expect(contextTokens(messages)).toBe(countTextTokens(JSON.stringify(messages)));
 expect(countTextTokens('hello world', 'cl100k_base')).toBe(2);
 expect(countTextTokens('')).toBe(0);
});

function compactRetryHistory(): ModelMessage[] {
  return Array.from({ length: 12 }, (_, i) => ({
    role: 'user' as const,
    content: `Turn ${i}: ${'alpha beta gamma delta '.repeat(25)}`,
  }));
}

it('retries an ineffective summary with a smaller token cap and persists only the effective result', async () => {
  generate.mockReset();
  const messages = compactRetryHistory();
  const verbose = { ...summary, goal: 'alpha beta gamma delta '.repeat(1000) };
  generate.mockResolvedValueOnce({ text: JSON.stringify(verbose) })
    .mockResolvedValueOnce({ text: JSON.stringify(summary) });
  const persist = vi.fn();
  const result = await compactContext(messages, {
    model: {}, systemPrompt: '', budget: 800,
    scope: 'ineffective-summary-retry', persist,
  });
  expect(generate).toHaveBeenCalledTimes(2);
  expect(generate.mock.calls[0][0].maxOutputTokens).toBe(2000);
  expect(generate.mock.calls[1][0].maxOutputTokens).toBe(700);
  expect(persist).toHaveBeenCalledTimes(1);
  expect(contextTokens(result)).toBeLessThan(contextTokens(messages));
});

it('never persists a summary that fails to reduce context after bounded retries', async () => {
  generate.mockReset();
  const messages = compactRetryHistory();
  const verbose = { ...summary, goal: 'alpha beta gamma delta '.repeat(1000) };
  generate.mockResolvedValue({ text: JSON.stringify(verbose) });
  const persist = vi.fn();
  await expect(compactContext(messages, {
    model: {}, systemPrompt: '', budget: 800,
    scope: 'ineffective-summary-exhausted', persist,
  })).rejects.toThrow('Context compaction failed');
  expect(generate).toHaveBeenCalledTimes(2);
  expect(persist).not.toHaveBeenCalled();
});

it('falls back to the original transcript only when it fits the local budget', async () => {
  generate.mockReset();
  generate.mockRejectedValue(new Error('summary provider unavailable'));
  const messages: ModelMessage[] = [{ role: 'user', content: 'small context' }];
  const persist = vi.fn();
  const result = await compactContext(messages, {
    model: {}, systemPrompt: '', budget: 5000,
    usage: { totalTokens: 6000, messageCount: messages.length },
    scope: 'safe-fallback', persist,
  });
  expect(result).toBe(messages);
  expect(persist).not.toHaveBeenCalled();
});

it('refuses oversized original context when summary generation fails', async () => {
  generate.mockReset();
  generate.mockRejectedValue(new Error('summary provider unavailable'));
  const persist = vi.fn();
  const { ContextCompactionError } = await import('./compaction.js');
  await expect(compactContext(history(), {
    model: {}, systemPrompt: '', budget: 5000,
    scope: 'unsafe-fallback', persist,
  })).rejects.toBeInstanceOf(ContextCompactionError);
  expect(persist).not.toHaveBeenCalled();
});

it('preserves a short unresolved tool call when provider usage alone triggers compaction', async () => {
  generate.mockClear();
  const messages: ModelMessage[] = [
    { role: 'user', content: 'run' },
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'pending', toolName: 'bash', input: {} }] },
  ];
  const persist = vi.fn();
  const result = await compactContext(messages, {
    model: {}, systemPrompt: '', budget: 5000,
    usage: { totalTokens: 6000, messageCount: messages.length },
    scope: 'safe-unresolved-pair', persist,
  });
  expect(result).toBe(messages);
  expect(generate).not.toHaveBeenCalled();
  expect(persist).not.toHaveBeenCalled();
});

const coldCompletedAt = '2026-12-11T00:00:00.000Z';
const coldMicrocompact = {
  mainThread: true, nowMs: Date.parse(coldCompletedAt) + 61 * 60_000,
  config: { enabled: true, keepRecent: 2 },
};
function stampAssistantCompletion(messages: ModelMessage[]): void {
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message.role === 'assistant')
      messages[i] = { ...message, providerOptions: { ocean: { completedAt: coldCompletedAt } } };
  }
}

it('microcompacts cold-cache tool results before invoking the summary model', async () => {
  generate.mockClear();
  const messages: ModelMessage[] = [{ role: 'user', content: 'inspect logs' }];
  for (let i = 0; i < 5; i++) {
    messages.push(
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: `micro-${i}`, toolName: 'bash', input: { command: `log ${i}` } }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: `micro-${i}`, toolName: 'bash', output: { type: 'text', value: 'x'.repeat(3000) } }] },
    );
  }
  stampAssistantCompletion(messages);
  const original = JSON.stringify(messages);
  const persist = vi.fn();
  const result = await compactContext(messages, {
    model: {}, systemPrompt: '', budget: 1500, scope: 'microcompact-before-summary', persist,
    microcompact: coldMicrocompact,
  });
  expect(result).not.toBe(messages);
  expect(contextTokens(result)).toBeLessThan(1500);
  expect(JSON.stringify(messages)).toBe(original);
  expect(generate).not.toHaveBeenCalled();
  expect(persist).not.toHaveBeenCalled();
});

it('retries malformed summary JSON with the concise summary request', async () => {
  generate.mockReset();
  generate.mockResolvedValueOnce({ text: '{"goal": "unfinished' });
  generate.mockResolvedValueOnce({ text: JSON.stringify(summary) });
  const persist = vi.fn();
  const result = await compactContext(history(), {
    model: {}, systemPrompt: '', budget: 5000, scope: 'malformed-json-retry', persist,
  });
  expect(generate).toHaveBeenCalledTimes(2);
  expect(result.length).toBeLessThan(history().length);
  expect(persist).toHaveBeenCalledTimes(1);
});

it('does not persist malformed summaries after exhausting retries', async () => {
  generate.mockReset();
  generate.mockResolvedValue({ text: '{"goal":' });
  const persist = vi.fn();
  await expect(compactContext(history(), {
    model: {}, systemPrompt: '', budget: 5000, scope: 'malformed-json-exhaustion', persist,
  })).rejects.toThrow('Context compaction failed');
  expect(generate).toHaveBeenCalledTimes(2);
  expect(persist).not.toHaveBeenCalled();
});

it('reports microcompact token savings without changing durable history', async () => {
  generate.mockClear();
  const messages: ModelMessage[] = [{ role: 'user', content: 'inspect logs' }];
  for (let i = 0; i < 5; i++) messages.push(
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: `metric-${i}`, toolName: 'bash', input: {} }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: `metric-${i}`, toolName: 'bash', output: { type: 'text', value: 'x'.repeat(3000) } }] },
  );
  stampAssistantCompletion(messages);
  const onMetrics = vi.fn();
  const before = JSON.stringify(messages);
  await compactContext(messages, {
    model: {}, systemPrompt: '', budget: 1500, scope: 'microcompact-metrics',
    microcompact: coldMicrocompact,
    onMetrics, persist: vi.fn(),
  });
  expect(onMetrics).toHaveBeenCalledWith(expect.objectContaining({
    strategy: 'microcompact', budget: 1500,
  }));
  const metric = onMetrics.mock.calls[0][0];
  expect(metric.afterTokens).toBeLessThan(metric.beforeTokens);
  expect(JSON.stringify(messages)).toBe(before);
});

it('never lets a telemetry observer abort a safe request', async () => {
  const messages: ModelMessage[] = [{ role: 'user', content: 'small' }];
  const result = await compactContext(messages, {
    model: {}, systemPrompt: '', budget: 5000,
    onMetrics: () => { throw new Error('telemetry unavailable'); },
    persist: vi.fn(),
  });
  expect(result).toBe(messages);
});

it('trims oversized summary requests only at closed tool boundaries', async () => {
  const { trimSummarySource } = await import('./compaction.js');
  const messages: ModelMessage[] = [
    { role: 'user', content: 'old task '.repeat(2000) },
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'old', toolName: 'bash', input: {} }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'old', toolName: 'bash', output: { type: 'text', value: 'x'.repeat(1000) } }] },
    { role: 'user', content: 'new task' },
  ];
  const trimmed = trimSummarySource(messages, 100);
  expect(trimmed).toEqual([{ role: 'user', content: 'new task' }]);
  expect(messages).toHaveLength(4);
});

it('fails closed when no complete historical group fits the summary budget', async () => {
  const { trimSummarySource, ContextCompactionError } = await import('./compaction.js');
  const messages: ModelMessage[] = [
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'pending', toolName: 'bash', input: {} }] },
    { role: 'user', content: 'new task '.repeat(2000) },
  ];
  expect(() => trimSummarySource(messages, 100)).toThrow(ContextCompactionError);
});

it('rejects structurally invalid recovery summaries and retries safely', async () => {
  generate.mockReset();
  generate.mockResolvedValueOnce({ text: JSON.stringify({ ...summary, pendingWork: 'not-an-array' }) });
  generate.mockResolvedValueOnce({ text: JSON.stringify(summary) });
  const persist = vi.fn();
  await compactContext(history(), {
    model: {}, systemPrompt: '', budget: 5000,
    scope: 'summary-type-recovery', persist,
  });
  expect(generate).toHaveBeenCalledTimes(2);
  expect(persist).toHaveBeenCalledTimes(1);
});


it('dispatches automatic compaction hooks once around the committed summary, not cached reuse', async () => {
  generate.mockClear();
  const events: string[] = [];
  generate.mockImplementation(async () => { events.push('summary'); return { text: JSON.stringify(summary) }; });
  let snapshot: Compaction | undefined;
  const hooks = { run: vi.fn(async (event: string, input: Record<string, unknown>) => {
    events.push(event);
    expect(input.trigger).toBe('auto');
    if (event === 'PostCompact') {
      expect(snapshot?.summary).toBe(input.compact_summary);
      throw new Error('post hook fixture failure');
    }
    return { blocked: false, reason: '' };
  }) };
  const persist = async (value: Compaction) => { snapshot = value; events.push('persist'); };
  const warning = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const messages = history();
    const context = await compactContext(messages, { model: {}, systemPrompt: '', budget: 5000, scope: 'hook-order', hooks, persist });
    expect(events).toEqual(['PreCompact', 'summary', 'persist', 'PostCompact']);
    expect(snapshot).toBeDefined();
    expect(warning).toHaveBeenCalledOnce();
    expect(await compactContext(messages, { model: {}, systemPrompt: '', budget: 5000, scope: 'hook-order', previous: snapshot, hooks, persist })).toEqual(context);
    expect(events).toHaveLength(4);
  } finally { warning.mockRestore(); }
});

it('does not summarize or persist after a blocked PreCompact and does not report PostCompact after failed persistence', async () => {
  generate.mockClear();
  const persist = vi.fn();
  const run = vi.fn(async () => ({ blocked: true, reason: 'pre blocked' }));
  await expect(compactContext(history(), { model: {}, systemPrompt: '', budget: 5000, scope: 'pre-block', hooks: { run }, persist })).rejects.toThrow('pre blocked');
  expect(run).toHaveBeenCalledOnce();
  expect(generate).not.toHaveBeenCalled();
  expect(persist).not.toHaveBeenCalled();
  run.mockClear();
  run.mockResolvedValue({ blocked: false, reason: '' });
  generate.mockResolvedValue({ text: JSON.stringify(summary) });
  await expect(compactContext(history(), { model: {}, systemPrompt: '', budget: 5000, scope: 'hook-persist-failure', hooks: { run }, persist: async () => { throw new Error('disk unavailable'); } })).rejects.toThrow('Context compaction failed');
  expect(run).toHaveBeenCalledOnce();
});


it('uses a dedicated summary request model and accepts a complete JSON fence', async () => {
  generate.mockReset();
  generate.mockResolvedValue({ text: '```json\n' + JSON.stringify(summary) + '\n```' });
  const model = {}, summaryModel = { fixture: true };
  const persist = vi.fn();
  await compactContext(history(), { model, summaryModel, systemPrompt: '', budget: 5000, scope: 'dedicated-summary-model', persist });
  expect(generate.mock.calls[0][0].model).toBe(summaryModel);
  expect(persist).toHaveBeenCalledOnce();
});


it('recovers summary prompt overflow at closed historical boundaries and records omitted history', async () => {
  generate.mockReset();
  generate.mockRejectedValueOnce(new Error('context_length_exceeded'));
  generate.mockResolvedValueOnce({ text: JSON.stringify(summary) });
  let snapshot: Compaction | undefined;
  const messages = history();
  const original = JSON.stringify(messages);
  const result = await compactContext(messages, { model: {}, systemPrompt: '', budget: 5000, scope: 'summary-ptl-retry', persist: async value => { snapshot = value; } });
  expect(generate).toHaveBeenCalledTimes(2);
  expect(generate.mock.calls[1][0].messages[0].content.length).toBeLessThan(generate.mock.calls[0][0].messages[0].content.length);
  expect(JSON.parse(snapshot!.summary).historyOmitted).toBe(true);
  expect(JSON.stringify(messages)).toBe(original);
  expect(contextTokens(result)).toBeLessThan(5000);
});


it('manual compaction persists only the idle session revision and invokes manual hooks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-manual-compact-'));
  try {
    const { manualCompactSession } = await import('./manualCompact.js');
    const store = new SessionStore(join(root, 'sessions'));
    const session = await store.create(root);
    const messages = history();
    await store.save(session.id, root, messages);
    generate.mockReset();
    generate.mockResolvedValue({ text: JSON.stringify(summary) });
    const run = vi.fn(async (_event: string, _input: Record<string, unknown>, _signal?: AbortSignal) => ({ blocked: false, reason: '' }));
    const result = await manualCompactSession({ store, workspace: root, id: session.id, model: {}, systemPrompt: '',
      instructions: 'Keep failed tests', hooks: { run }, budget: 50000, contextWindow: 64000 });
    expect(result.after).toBeLessThan(result.before);
    expect(result.session.compaction?.covered).toBe(messages.length);
    expect((await store.loadPersisted(session.id, root)).messages).toEqual(messages);
    expect(run.mock.calls.map(call => call[0])).toEqual(['PreCompact', 'PostCompact', 'SessionStart']);
    expect(run).toHaveBeenCalledWith('PreCompact', { trigger: 'manual', custom_instructions: 'Keep failed tests' }, undefined);
    expect(generate.mock.calls[0][0].messages[0].content).toContain('Keep failed tests');
    await expect(store.saveManualCompaction(session.id, root, result.session.compaction!, 0)).rejects.toThrow('Session changed');
  } finally { await rm(root, { recursive: true, force: true }); }
});


it('reactively compacts a short transcript at a safe boundary and retains the latest request', async () => {
  generate.mockReset();
  generate.mockResolvedValue({ text: JSON.stringify(summary) });
  const messages: ModelMessage[] = [
    { role: 'user', content: 'prior task ' + 'history '.repeat(3000) },
    { role: 'assistant', content: 'old answer' },
    { role: 'user', content: 'Continue the exact current task' },
  ];
  const persist = vi.fn();
  const result = await compactContext(messages, { model: {}, systemPrompt: '', budget: 24000,
    reactive: true, boundary: 'user', usage: { totalTokens: 10, messageCount: messages.length },
    scope: 'short-reactive', persist });
  expect(result.at(-1)).toEqual(messages.at(-1));
  expect(persist).toHaveBeenCalledWith(expect.objectContaining({ covered: 2 }));
  expect(contextTokens(result)).toBeLessThan(contextTokens(messages));
});


it('extracts session memory into the existing manifest without activating a compact boundary and promotes it on pressure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-proactive-memory-'));
  try {
    const { maybeExtractSessionMemory, shouldExtractSessionMemory } = await import('./sessionMemoryExtraction.js');
    const store = new SessionStore(join(root, 'sessions'));
    const session = await store.create(root);
    const original: ModelMessage[] = [
      { role: 'user', content: 'history '.repeat(12000) },
      { role: 'assistant', content: 'completed work' },
    ];
    const saved = await store.save(session.id, root, original);
    expect(shouldExtractSessionMemory(saved)).toBe(true);
    generate.mockReset();
    generate.mockResolvedValue({ text: JSON.stringify(summary) });
    const disabled = await maybeExtractSessionMemory({ store, session: saved, model: {}, systemPrompt: '', enabled: false });
    expect(disabled).toBe(saved);
    expect(generate).not.toHaveBeenCalled();
    const extracted = await maybeExtractSessionMemory({ store, session: saved, model: {}, systemPrompt: '', enabled: true });
    expect(extracted.sessionMemory?.covered).toBe(original.length);
    expect(extracted.compaction).toBeUndefined();
    expect(extracted.compactBoundary).toBeUndefined();
    expect(extracted.messages).toEqual(original);
    expect(store.sessionMemoryPath(session.id, root)).toBeDefined();
    const restored = await new SessionStore(join(root, 'sessions')).loadPersisted(session.id, root);
    expect(restored.sessionMemory).toEqual(extracted.sessionMemory);
    expect(shouldExtractSessionMemory(restored)).toBe(false);
    const extended: ModelMessage[] = [...original, { role: 'user', content: 'continue the task' }];
    const persist = vi.fn();
    const projected = await compactContext(extended, {
      model: {}, systemPrompt: '', budget: 5000, sessionMemory: restored.sessionMemory, scope: 'reuse-memory', persist,
    });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledWith(restored.sessionMemory);
    expect(projected.at(-1)).toEqual(extended.at(-1));
    await store.save(session.id, root, []);
    const cleared = await store.loadPersisted(session.id, root);
    expect(cleared.sessionMemory).toBeUndefined();
    expect(store.sessionMemoryPath(session.id, root)).toBeUndefined();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('does not trigger compaction solely because an edit receipt has a large UI preview', async () => {
  generate.mockClear();
  const messages: ModelMessage[] = [
    { role: 'user', content: 'Add a model label' },
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'edit-ui', toolName: 'file_edit', input: {} }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'edit-ui', toolName: 'file_edit', output: {
      type: 'json', value: { data: { checkpointId: 'cp', path: 'StatusBar.tsx', replaced: true },
        ui: { uiType: 'file_preview', props: { content: 'large file source '.repeat(5000) } } },
    } }] },
  ];
  const original = structuredClone(messages);
  const persist = vi.fn();
  expect(contextTokens(messages)).toBeLessThan(1000);
  await compactContext(messages, { model: {}, systemPrompt: '', budget: 1000, scope: 'edit-ui-budget', persist });
  expect(messages).toEqual(original);
  expect(generate).not.toHaveBeenCalled();
  expect(persist).not.toHaveBeenCalled();
});

it('recognizes context overflow from structured and sanitized provider failures', async () => {
  const { isPromptTooLongError } = await import('./compaction.js');
  const { modelStreamError } = await import('./provider-continuation.js');
  const upstream = Object.assign(new Error('Invalid request'), {
    statusCode: 400, data: { error: { code: 'context_length_exceeded' } },
  });
  expect(isPromptTooLongError(upstream)).toBe(true);
  expect(isPromptTooLongError(modelStreamError(upstream))).toBe(true);
  expect(isPromptTooLongError({ statusCode: 413 })).toBe(true);
  expect(isPromptTooLongError(modelStreamError({ statusCode: 413, message: 'Invalid request' }))).toBe(true);
  expect(isPromptTooLongError({ statusCode: 401, message: 'Invalid credentials' })).toBe(false);
  expect(isPromptTooLongError({ statusCode: 429, message: 'Rate limited' })).toBe(false);
});

it('budgets summary input against the summary prompt rather than unrelated agent instructions', async () => {
  generate.mockReset();
  generate.mockResolvedValue({ text: JSON.stringify(summary) });
  const messages: ModelMessage[] = [
    { role: 'user', content: 'Important historical context ' + 'alpha '.repeat(7000) },
    { role: 'assistant', content: 'Historical response' },
    { role: 'user', content: 'Continue current task' },
  ];
  const persist = vi.fn();
  const result = await compactContext(messages, {
    model: {}, systemPrompt: 'Agent-only instructions '.repeat(1200), budget: 6000,
    contextWindow: 12000, outputReserve: 2000, toolReserve: 0, boundary: 'user',
    scope: 'actual-summary-budget', persist,
  });
  expect(generate.mock.calls[0][0].messages[0].content).toContain('Important historical context');
  expect(generate.mock.calls[0][0].messages[0].content).not.toContain('Agent-only instructions');
  expect(JSON.parse(persist.mock.calls[0][0].summary).historyOmitted).toBeUndefined();
  expect(result.at(-1)).toEqual(messages.at(-1));
});


it('compacts historical consecutive user messages but preserves the explicitly reserved active batch',async()=>{
  generate.mockClear();
  generate.mockResolvedValue({text:JSON.stringify(summary)});
  const messages:ModelMessage[]=[
    {role:'user',content:'old first '+ 'x'.repeat(9000)},
    {role:'user',content:'old second '+ 'x'.repeat(9000)},
    {role:'user',content:'batch first'},
    {role:'user',content:'batch second'},
  ];
  const persist=vi.fn();
  const projected=await compactContext(messages,{model:{},systemPrompt:'',budget:1500,persist,activePromptBatch:{start:2,count:2}});
  expect(persist).toHaveBeenCalledOnce();
  // Reference sessionMemoryCompact chooses a retained suffix by token
  // budget and API invariants, not by a prescribed number of messages.
  const covered=persist.mock.calls[0]![0].covered;
  expect(covered).toBeGreaterThan(0);
  expect(covered).toBeLessThanOrEqual(2);
  expect(projected.slice(1)).toEqual(messages.slice(covered));
  expect(projected.slice(-2)).toEqual(messages.slice(2));
  expect(contextTokens(projected)).toBeLessThan(1500);
  for(const [request] of generate.mock.calls){
    expect(JSON.stringify(request.messages)).not.toContain('batch first');
    expect(JSON.stringify(request.messages)).not.toContain('batch second');
  }
  const refusedPersist=vi.fn();
  await expect(compactContext(messages,{model:{},systemPrompt:'',budget:1500,persist:refusedPersist,activePromptBatch:{start:0,count:4}})).rejects.toThrow(/no safe compaction boundary/i);
  expect(refusedPersist).not.toHaveBeenCalled();
});

it('summarizes intact evidence instead of repeatedly clearing active tool outputs under pressure', async () => {
  generate.mockReset();
  generate.mockResolvedValue({ text: JSON.stringify(summary) });
  const messages: ModelMessage[] = [{ role: 'user', content: 'Investigate slash command' }];
  for (let i = 0; i < 8; i++) messages.push(
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'evidence-'+i,
      toolName: 'file_read', input: { path: 'source-'+i+'.ts' } }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'evidence-'+i,
      toolName: 'file_read', output: { type: 'text', value: 'exact source evidence '+i+' '+ 'alpha '.repeat(2200) } }] },
  );
  stampAssistantCompletion(messages);
  const original = JSON.stringify(messages);
  const persist = vi.fn();
  const projected = await compactContext(messages, {
    model: {}, systemPrompt: '', budget: 10000, contextWindow: 64000, boundary: 'any',
    scope: 'active-evidence', persist, microcompact: { ...coldMicrocompact, nowMs: Date.parse(coldCompletedAt)+1000 },
  });
  expect(generate).toHaveBeenCalledOnce();
  const request = generate.mock.calls[0][0].messages[0].content;
  expect(request).toContain('exact source evidence 0');
  expect(request).not.toContain('Older tool output cleared');
  expect(persist).toHaveBeenCalledOnce();
  expect(contextTokens(projected)).toBeLessThan(10000);
  expect(JSON.stringify(messages)).toBe(original);
});

it('uses the verified blocking limit after failed proactive compaction but not after reaching that limit', async () => {
  const messages: ModelMessage[] = history();
  generate.mockReset();
  generate.mockRejectedValue(new Error('summary fixture failure'));
  const persist = vi.fn();
  const local = contextTokens(messages);
  const budget = local - 1000;
  const hardBudget = local + 1000;
  const options = { model: {}, systemPrompt: '', budget, hardBudget, contextWindow: hardBudget + 10000,
    outputReserve: 4096, toolReserve: 0, scope: 'verified-headroom', persist };
  const original = await compactContext(messages, options);
  expect(original).toEqual(messages);
  expect(generate).toHaveBeenCalled();
  expect(persist).not.toHaveBeenCalled();
  await expect(compactContext(messages, {
    ...options, scope: 'verified-blocking',
    providerContextEstimate: () => ({ totalTokens: hardBudget + 1, additionalOverheadTokens: 0 }),
  })).rejects.toThrow(/stage: summary_request/);
});
it('supports disabling proactive compaction while preserving manual recovery and hard bounds', async () => {
  const messages = history();
  const local = contextTokens(messages);
  generate.mockClear();
  const options = { model: {}, systemPrompt: '', budget: local - 1000, hardBudget: local + 1000,
    contextWindow: local + 10000, outputReserve: 4096, toolReserve: 0, autoCompactEnabled: false, persist: vi.fn() };
  expect(await compactContext(messages, options)).toEqual(messages);
  expect(generate).not.toHaveBeenCalled();
  await expect(compactContext(messages, {
    ...options, providerContextEstimate: () => ({ totalTokens: local + 1001, additionalOverheadTokens: 0 }),
  })).rejects.toThrow('Automatic compaction is disabled');
});
it('retains richer summary fields, invalidates the request anchor only on commit, and reports safe failure stages', async () => {
  const messages = history();
  const invalidate = vi.fn(), persist = vi.fn();
  generate.mockReset();
  generate.mockResolvedValueOnce({ text: JSON.stringify({ ...summary, fileEvidence: ['slashCommands.ts exports commandCatalog'] }) });
  await compactContext(messages, { model: {}, systemPrompt: '', budget: 5000, persist,
    scope: 'committed-anchor', onCommittedCompaction: invalidate });
  expect(invalidate).toHaveBeenCalledOnce();
  expect(JSON.parse(persist.mock.calls[0][0].summary).fileEvidence).toEqual(['slashCommands.ts exports commandCatalog']);
  generate.mockResolvedValue({ text: '{"goal":' });
  invalidate.mockClear();
  await expect(compactContext(messages, { model: {}, systemPrompt: '', budget: 5000, persist: vi.fn(),
    scope: 'failed-anchor', onCommittedCompaction: invalidate })).rejects.toThrow(/stage: summary_validation/);
  expect(invalidate).not.toHaveBeenCalled();
});

it('prepares text-only summary input without rewriting the durable media transcript', async () => {
  generate.mockReset();
  generate.mockResolvedValue({ text: JSON.stringify(summary) });
  const messages = history();
  messages[0] = { role: 'user', content: [{ type: 'text', text: 'Inspect login source' }, { type: 'image', image: 'PRIVATE_MEDIA_FIXTURE_' + 'A'.repeat(12000) }] };
  const original = JSON.stringify(messages);
  const persist = vi.fn();
  await compactContext(messages, { model: {}, systemPrompt: '', budget: 5000, scope: 'summary-media-projection', persist });
  const input = generate.mock.calls[0][0].messages[0].content;
  expect(input).not.toContain('PRIVATE_MEDIA_FIXTURE');
  expect(input).toContain('Inspect login source');
  expect(input).toContain('Image attachment omitted');
  expect(JSON.stringify(messages)).toBe(original);
  expect(persist).toHaveBeenCalledTimes(1);
});
