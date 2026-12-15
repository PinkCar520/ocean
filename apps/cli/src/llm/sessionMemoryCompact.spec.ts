import { expect, it } from 'vitest';
import type { ModelMessage } from 'ai';
import { calculateMessagesToKeepIndex } from './sessionMemoryCompact.js';

it('expands recent text toward the reference retention targets without crossing the durable floor', () => {
  const messages: ModelMessage[] = Array.from({length: 30}, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user', content: 'evidence '.repeat(1800),
  }));
  const cut = calculateMessagesToKeepIndex(messages, { floor: 2, start: 26, availableTokens: 50000 });
  expect(cut).toBeLessThan(26);
  expect(cut).toBeGreaterThan(2);
  expect(calculateMessagesToKeepIndex(messages, { floor: 24, start: 26, availableTokens: 50000 })).toBe(25);
  expect(calculateMessagesToKeepIndex(messages, { floor: 2, start: 26, availableTokens: 5000 })).toBe(26);
});
