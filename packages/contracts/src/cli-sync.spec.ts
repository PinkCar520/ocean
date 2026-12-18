import { describe, expect, it } from 'vitest';
import {
  cliSyncSnapshotSchema,
  scrubCliSyncSnapshot,
  scrubCliSyncText,
} from './cli-sync.js';

describe('cli sync snapshot schema', () => {
  it('accepts a whitelisted snapshot', () => {
    const parsed = cliSyncSnapshotSchema.parse({
      cliSessionId: 'abc-123',
      title: 'Fix the build',
      messages: [
        { role: 'user', content: 'hi' },
        {
          role: 'assistant',
          content: 'done',
          toolActivity: [{ toolName: 'bash', ok: true }],
        },
      ],
    });
    expect(parsed.messages).toHaveLength(2);
  });

  it('rejects non-whitelisted fields such as tool input or credentials', () => {
    expect(() =>
      cliSyncSnapshotSchema.parse({
        cliSessionId: 'abc',
        title: 't',
        messages: [{ role: 'assistant', content: 'x', toolInput: { cmd: 'ls' } }],
      }),
    ).toThrow();
    expect(() =>
      cliSyncSnapshotSchema.parse({
        cliSessionId: 'abc',
        title: 't',
        apiKey: 'secret-value',
        messages: [],
      }),
    ).toThrow();
    expect(() =>
      cliSyncSnapshotSchema.parse({
        cliSessionId: 'abc',
        title: 't',
        messages: [
          {
            role: 'assistant',
            content: 'x',
            toolActivity: [{ toolName: 'bash', ok: true, output: 'files' }],
          },
        ],
      }),
    ).toThrow();
  });

  it('rejects system/tool roles and oversized snapshots', () => {
    expect(() =>
      cliSyncSnapshotSchema.parse({
        cliSessionId: 'abc',
        title: 't',
        messages: [{ role: 'system', content: 'prompt' }],
      }),
    ).toThrow();
    expect(() =>
      cliSyncSnapshotSchema.parse({
        cliSessionId: 'abc',
        title: 't',
        messages: Array.from({ length: 501 }, () => ({
          role: 'user',
          content: 'x',
        })),
      }),
    ).toThrow();
  });
});

describe('scrubCliSyncText', () => {
  it('redacts known secrets and common credential shapes', () => {
    const text = [
      'key is ocean_sk_1234567890abcdef',
      'Authorization: Bearer abcdefgh12345678',
      'api_key = "hunter2hunter2"',
      'token sk-1234567890abcdefghij',
      'mine: my-own-api-key-value',
    ].join('\n');
    const scrubbed = scrubCliSyncText(text, ['my-own-api-key-value']);
    expect(scrubbed).not.toContain('ocean_sk_');
    expect(scrubbed).not.toContain('abcdefgh12345678');
    expect(scrubbed).not.toContain('hunter2');
    expect(scrubbed).not.toContain('sk-1234');
    expect(scrubbed).not.toContain('my-own-api-key-value');
    expect(scrubbed).toContain('[redacted]');
  });

  it('leaves ordinary text untouched', () => {
    expect(scrubCliSyncText('the secret to good code is tests')).toBe(
      'the secret to good code is tests',
    );
  });

  it('scrubs title and message content of a snapshot', () => {
    const snapshot = scrubCliSyncSnapshot({
      cliSessionId: 'abc',
      title: 'password: correcthorsebatterystaple',
      messages: [{ role: 'user', content: 'ghp_1234567890abcdefghij1234' }],
    });
    expect(snapshot.title).not.toContain('correcthorse');
    expect(snapshot.messages[0].content).toBe('[redacted]');
  });
});
