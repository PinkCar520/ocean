import { describe, expect, it } from 'vitest';
import {
  deriveSources, estimateContextTokens, normalizePreviewUrl,
  parseConnectors, parseSideChatChunk, sideChatTitle,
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

  it('normalizes preview URLs, http(s) only', () => {
    expect(normalizePreviewUrl('localhost:5173'))
      .toBe('http://localhost:5173/');
    expect(normalizePreviewUrl('https://example.com/x'))
      .toBe('https://example.com/x');
    expect(normalizePreviewUrl('file:///etc/passwd')).toBeNull();
    expect(normalizePreviewUrl('')).toBeNull();
  });

  it('estimates context tokens from message text', () => {
    expect(estimateContextTokens([
      { content: '12345678' },
      { parts: [{ text: 'abcd' }, { type: 'tool' }] },
    ])).toBe(3);
  });
});
