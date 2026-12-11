import { describe, expect, it } from 'vitest';
import type { ModelMessage } from 'ai';
import { prepareCompactSummarySource, trimSummarySource, truncateHeadForPTLRetry } from './compactSummarySource.js';
import { hasClosedToolPairs } from '../utils/compactBoundary.js';

describe('compact summary request preparation', () => {
  it('omits only media payloads from typed user parts and tool content, preserving evidence and receipts', () => {
    const messages = [
      { role: 'user', content: [
        { type: 'text', text: 'Inspect src/login.ts' },
        { type: 'image', image: 'PRIVATE_IMAGE_PAYLOAD' },
        { type: 'file', data: 'PRIVATE_DOCUMENT_PAYLOAD', mediaType: 'application/pdf' },
      ] },
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'read-1', toolName: 'read', input: {} }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'read-1', toolName: 'read', output: { type: 'content', value: [
        { type: 'text', text: 'src/login.ts:42' },
        { type: 'image-data', data: 'PRIVATE_TOOL_MEDIA', mediaType: 'image/png' },
      ] } }] },
    ] as unknown as ModelMessage[];
    const original = JSON.stringify(messages);
    const projected = prepareCompactSummarySource(messages);
    const serialized = JSON.stringify(projected);
    expect(serialized).not.toContain('PRIVATE_');
    expect(serialized).toContain('src/login.ts:42');
    expect(serialized).toContain('Inspect src/login.ts');
    expect(serialized).toContain('original retained in transcript');
    expect(projected).toHaveLength(messages.length);
    expect(hasClosedToolPairs(projected)).toBe(true);
    expect(projected[1]).toBe(messages[1]);
    expect(JSON.stringify(messages)).toBe(original);
  });

  it('does not interpret arbitrary JSON returned by a tool as a media block', () => {
    const messages: ModelMessage[] = [{ role: 'tool', content: [{ type: 'tool-result', toolCallId: 'json-1', toolName: 'read', output: { type: 'json', value: { type: 'image', data: 'application data' } } }] }];
    expect(prepareCompactSummarySource(messages)[0]).toBe(messages[0]);
  });

  it('retains complete tool pairs while trimming and retrying a request', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: 'old '.repeat(4000) },
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'a', toolName: 'read', input: {} }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'a', toolName: 'read', output: { type: 'text', value: 'source' } }] },
      { role: 'user', content: 'current task' },
    ];
    const trimmed = trimSummarySource(messages, 100);
    const retried = truncateHeadForPTLRetry(messages);
    expect(trimmed).toContainEqual(messages[3]);
    expect(retried).toContainEqual(messages[3]);
    expect(hasClosedToolPairs(trimmed)).toBe(true);
    expect(hasClosedToolPairs(retried!)).toBe(true);
    expect(messages).toHaveLength(4);
  });
});
