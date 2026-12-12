import { resolveModelContextCapabilities } from './modelCatalog.js';
import { describe, expect, it } from 'vitest';
import { canReuseContextCache, validateContextBoundary, validateCompaction, ContextBudgetError, deriveModelContextBudget } from './context-engine.js';

describe('Core v2 cross-host context contract', () => {
  it('rejects stale caches across session forks, history edits and budget changes', () => {
    const base = { sessionId: 's', boundary: 2, prefixFingerprint: 'hash', budgetTokens: 8192 };
    expect(canReuseContextCache(base, base)).toBe(true);
    expect(canReuseContextCache(base, { ...base, sessionId: 'fork' })).toBe(false);
    expect(canReuseContextCache(base, { ...base, prefixFingerprint: 'edited' })).toBe(false);
    expect(canReuseContextCache(base, { ...base, budgetTokens: 4096 })).toBe(false);
  });
  it('rejects a boundary that drops an invocation but retains its result', () => {
    const rows = [
      { role: 'user' },
      { role: 'tool_call', toolCallId: 'a' },
      { role: 'tool_result', toolCallId: 'a' },
      { role: 'assistant' },
    ];
    expect(() => validateContextBoundary(rows, 2)).toThrow(ContextBudgetError);
    expect(() => validateContextBoundary(rows, 3)).not.toThrow();
    expect(() => validateContextBoundary(rows, 5)).toThrow(ContextBudgetError);
  });
  it('rejects missing identities, duplicate outstanding calls and orphan results', () => {
    expect(() => validateContextBoundary([{ role: 'tool_call' }], 0)).toThrow(/missing invocation identity/);
    expect(() => validateContextBoundary([
      { role: 'tool_call', toolCallId: 'a' }, { role: 'tool_call', toolCallId: 'a' },
      { role: 'tool_result', toolCallId: 'a' },
    ], 0)).toThrow(/Duplicate tool invocation/);
    expect(() => validateContextBoundary([
      { role: 'tool_call', toolCallId: 'a' }, { role: 'tool_result', toolCallId: 'a' },
      { role: 'tool_call', toolCallId: 'a' }, { role: 'tool_result', toolCallId: 'a' },
    ], 0)).toThrow(/Duplicate tool invocation/);
    expect(() => validateContextBoundary([
      { role: 'tool_call', toolCallId: 'a' }, { role: 'tool_result', toolCallId: 'a' },
      { role: 'tool_result', toolCallId: 'a' },
    ], 0)).toThrow(/Duplicate tool result/);
    expect(() => validateContextBoundary([{ role: 'tool_result', toolCallId: 'a' }], 0))
      .toThrow(/no matching invocation/);
  });
  it('rejects compaction that does not reduce actual token count', () => {
    expect(() => validateCompaction({
      beforeTokens: 300, afterTokens: 300, budgetTokens: 1000,
      summaryValid: true, toolPairsClosed: true, preservesRequiredContext: true,
    })).toThrow(/did not reduce/);
  });
});

describe('Model context capability and shared compaction budget', () => {
  const model = { provider: 'openai' as const, id: 'fixture', baseURL: 'https://fixture.invalid/v1' };
  it('derives the same threshold from metadata regardless of provider', () => {
    const caps = { contextWindow: 200000, maxOutputTokens: 8192 };
    for (const provider of ['openai', 'local', 'dashscope'] as const) {
      const resolved = resolveModelContextCapabilities({ ...model, provider }, JSON.stringify({ [provider + '/fixture']: caps }));
      expect(deriveModelContextBudget(resolved!)).toEqual({ contextWindow: 200000, budget: 178808, outputReserve: 8192, toolReserve: 0 });
    }
  });
  it('uses the reference window clamp and 20K summary cap', () => {
    expect(deriveModelContextBudget({ contextWindow: 1000000, maxOutputTokens: 64000 }, 65000))
      .toEqual({ contextWindow: 65000, budget: 32000, outputReserve: 20000, toolReserve: 0 });
  });
  it('preserves unknown-model fallback and does not infer capability from a proxy', () => {
    expect(resolveModelContextCapabilities(model)).toBeUndefined();
    expect(resolveModelContextCapabilities({ provider: 'deepseek', id: 'deepseek-flash', baseURL: model.baseURL })).toBeUndefined();
    expect(resolveModelContextCapabilities({ provider: 'deepseek', id: 'deepseek-flash', baseURL: 'https://api.deepseek.com/v1' }))
      .toEqual({ contextWindow: 1000000 });
    expect(resolveModelContextCapabilities(model, '{"local/fixture":200000}')).toBeUndefined();
    expect(() => resolveModelContextCapabilities(model, '{"openai/fixture":{"contextWindow":200000,"maxOutputTokens":0}}')).toThrow('Invalid configured model output limit');
  });
});
