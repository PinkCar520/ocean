import { describe, expect, it } from 'vitest';
import {
  deriveSources, estimateContextTokens, findEmptySideChatDraft,
  newSideChatDraft, normalizePreviewUrl, parseConnectors,
  parseSideChatChunk, sideChatMessagesFromStored, sideChatTitle,
} from './activity-data';

describe('activity panel data', () => {
  it('parses Gateway MCP connectors with status, enabled first', () => {
    expect(parseConnectors({
      success: true,
      data: [
        { id: 'a', name: 'Off', status: 'offline', enabled: false },
        { id: 'b', name: 'GitHub', status: 'online', enabled: true },
        { name: '' },
        null,
      ],
    })).toEqual([
      { id: 'b', name: 'GitHub', status: 'online', enabled: true },
      { id: 'a', name: 'Off', status: 'offline', enabled: false },
    ]);
    expect(parseConnectors(null)).toEqual([]);
    expect(parseConnectors({ data: 'nope' })).toEqual([]);
  });

  it('derives sources from attachments and tool references, deduped', () => {
    expect(deriveSources(
      [
        { experimental_attachments: [{ name: 'a.png' }, { name: 'b.md' }] },
        { attachments: [{ name: 'a.png' }] },
      ],
      [
        { path: 'src/index.ts' },
        { card: { files: [{ path: 'src/index.ts' }, { path: 'src/app.ts' }] } },
      ],
    )).toEqual([
      { name: 'a.png', kind: 'attachment' },
      { name: 'b.md', kind: 'attachment' },
      { name: 'src/index.ts', kind: 'tool' },
      { name: 'src/app.ts', kind: 'tool' },
    ]);
    expect(deriveSources([], [])).toEqual([]);
  });

  it('side chat title is the first line, capped', () => {
    expect(sideChatTitle('  hello\nworld')).toBe('hello');
    expect(sideChatTitle('x'.repeat(60))).toHaveLength(49);
    expect(sideChatTitle('   ')).toBe('');
  });

  it('parses cloud side-chat stream chunks', () => {
    expect(parseSideChatChunk(
      'data: {"type":"text-delta","delta":"你好"}',
    )).toEqual({ textDelta: '你好' });
    expect(parseSideChatChunk(
      'data: {"type":"tool-input-start","toolName":"web_search"}',
    )).toEqual({ toolName: 'web_search' });
    expect(parseSideChatChunk(
      'data: {"type":"error","errorText":"boom"}',
    )).toEqual({ error: 'boom' });
    expect(parseSideChatChunk('data: [DONE]')).toEqual({});
    expect(parseSideChatChunk(': keepalive')).toEqual({});
    expect(parseSideChatChunk('data: not-json')).toEqual({});
  });

  it('parses approval and inquiry chunks instead of dropping them', () => {
    expect(parseSideChatChunk(
      'data: {"type":"data-run-approval","data":{"id":"a1","runId":"r1",'
      + '"toolName":"bash","args":{"command":"ls"},"expiresAt":123}}',
    )).toEqual({
      approval: {
        id: 'a1', runId: 'r1', toolName: 'bash',
        args: { command: 'ls' }, expiresAt: 123,
      },
    });
    expect(parseSideChatChunk(
      'data: {"type":"data-run-approval","data":null}',
    )).toEqual({ approval: null });
    expect(parseSideChatChunk(
      'data: {"type":"data-run-inquiry","data":{"runId":"r1",'
      + '"toolCallId":"t1","inquiries":[{"id":"q"}]}}',
    )).toEqual({
      inquiry: { runId: 'r1', toolCallId: 't1', inquiries: [{ id: 'q' }] },
    });
    expect(parseSideChatChunk(
      'data: {"type":"data-run-inquiry","data":null}',
    )).toEqual({ inquiry: null });
    // Malformed interaction payloads never become cards.
    expect(parseSideChatChunk(
      'data: {"type":"data-run-approval","data":{"id":"a1"}}',
    )).toEqual({});
  });

  it('reuses only an unpersisted empty draft', () => {
    const draft = newSideChatDraft('draft-1');
    const persistedEmpty = {
      ...newSideChatDraft('side-1'), persisted: true,
    };
    const asked = {
      ...newSideChatDraft('draft-2'),
      messages: [{ role: 'user' as const, content: 'q' }],
    };
    expect(findEmptySideChatDraft([persistedEmpty, asked, draft]))
      .toBe(draft);
    expect(findEmptySideChatDraft([persistedEmpty, asked])).toBeUndefined();
  });

  it('restores stored messages with attachment names', () => {
    expect(sideChatMessagesFromStored([
      { role: 'user', content: 'q',
        parts: [{ type: 'skill', name: 'review' },
          { type: 'text', text: 'q' }],
        experimental_attachments: [{ name: 'a.png' }, { name: 3 }] },
      { role: 'system', content: 'skip' },
      { role: 'assistant', content: '',
        parts: [{ type: 'text', text: 'a' }, { type: 'tool', text: 'x' }] },
    ])).toEqual([
      { role: 'user', content: 'q', attachmentNames: ['a.png'], skillName: 'review' },
      { role: 'assistant', content: 'a' },
    ]);
    expect(sideChatMessagesFromStored(null)).toEqual([]);
  });

  it('normalizes preview URLs, http(s) only', () => {
    expect(normalizePreviewUrl('localhost:5173'))
      .toBe('http://localhost:5173/');
    expect(normalizePreviewUrl('https://example.com/x'))
      .toBe('https://example.com/x');
    expect(normalizePreviewUrl('file:///etc/passwd')).toBeNull();
    expect(normalizePreviewUrl('')).toBeNull();
  });

  it('estimates context tokens from text, reasoning and tool input/output', () => {
    const textOnly = estimateContextTokens([{ content: '12345678' }]);
    expect(textOnly).toBe(2);
    // Tool input/output and reasoning count too: a first round with
    // a long tool result must not estimate like bare message text.
    const withTools = estimateContextTokens([
      { content: '12345678' },
      { parts: [
        { type: 'reasoning', text: 'r'.repeat(400) },
        { type: 'tool', toolName: 'bash',
          input: { command: 'c'.repeat(400) },
          output: 'o'.repeat(4000) },
        { type: 'text', text: 'abcd' },
      ] },
    ]);
    expect(withTools).toBeGreaterThan(1000);
    expect(estimateContextTokens([])).toBe(0);
  });
});
