import { describe, expect, it } from 'vitest';
import type { ModelMessage } from 'ai';
import { captureProviderContext, contextTokens, estimateProviderContext } from './tokens.js';
import { normalizeMessagesForAPI } from './messageNormalization.js';

describe('native provider context accounting', () => {
  const messages: ModelMessage[] = [{ role: 'user', content: 'Locate commandCatalog' }];
  const system = 'host system';
  it('uses the provider total once, includes actual output and new receipts, and accepts equivalent arrays', () => {
    const anchor = captureProviderContext({ inputTokens: 12345, outputTokens: 800, inputTokenDetails: { cacheReadTokens: 9000 } }, messages, system);
    const answer: ModelMessage = { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'read-1', toolName: 'file_read', input: {} }] };
    const receipt: ModelMessage = { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'read-1', toolName: 'file_read', output: { type: 'text', value: 'exact source location' } }] };
    expect(estimateProviderContext(anchor, structuredClone([...messages, answer, receipt]), system)).toMatchObject({
      totalTokens: 12345 + 800 + contextTokens([receipt]),
    });
  });
  it('invalidates changed prefixes, summaries, system prompts, unknown usage and skill activation', () => {
    const anchor = captureProviderContext({ inputTokens: { total: 2000 }, outputTokens: { total: 100 } }, messages, system);
    expect(anchor?.inputTokens).toBe(2000);
    expect(estimateProviderContext(anchor, [{ role: 'user', content: 'different' }], system)).toBeUndefined();
    expect(estimateProviderContext(anchor, messages, 'changed system')).toBeUndefined();
    expect(captureProviderContext({ outputTokens: 2 }, messages, system)).toBeUndefined();
    expect(captureProviderContext({ inputTokens: 0 }, messages, system)).toBeUndefined();
    const skill: ModelMessage = { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'skill', toolName: 'activate_skill', input: {} }] };
    expect(estimateProviderContext(anchor, [...messages, skill], system)).toBeUndefined();
  });
  it('counts a parallel API response once after native sibling normalization', () => {
    const pairs: ModelMessage[] = [];
    for (let i=0; i<2; i++) {
      pairs.push(
        { role: 'assistant', providerOptions: { ocean: { messageGroupId: 'local-round', messageGroupIndex: i, messageGroupSize: 2, providerMessageId: 'provider-round' } },
          content: [{ type: 'tool-call', toolCallId: 'read-'+i, toolName: 'file_read', input: {} }] },
        { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'read-'+i, toolName: 'file_read', output: { type: 'text', value: 'source '+i } }] },
      );
    }
    const wire = normalizeMessagesForAPI([...messages, ...pairs]);
    const anchor = captureProviderContext({ inputTokens: 5000, outputTokens: 600 }, messages, system);
    expect(wire).toHaveLength(3);
    expect(estimateProviderContext(anchor, wire, system)?.totalTokens).toBe(5600 + contextTokens([wire[2]]));
  });
});
