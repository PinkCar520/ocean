import { it, expect } from 'vitest';
import { readFileSync, rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { extractFirstPrompt, sanitizeFilename, exportConversation, renderMessagesToPlainText } from './export.js';
import type { ModelMessage } from 'ai';
it('ports first prompt and filename normalization and exports explicit conversation text privately', () => {
  const messages: ModelMessage[] = [{ role: 'user', content: 'Hello\nSecond line' }, { role: 'assistant', content: [{ type: 'text', text: 'Answer' }, { type: 'reasoning', text: 'private-reasoning' }] }];
  expect(extractFirstPrompt(messages)).toBe('Hello');
  expect(sanitizeFilename('Hello, World!')).toBe('hello-world');
  expect(renderMessagesToPlainText(messages)).not.toContain('private-reasoning');
  expect(exportConversation(messages, '../escape')).toContain('Invalid');
  const result = exportConversation(messages, 'test.txt');
  const path = result.split('\n')[0].replace('Conversation exported to: ', '');
  try {
    expect(readFileSync(path, 'utf8')).toBe('USER:\nHello\nSecond line\n\nASSISTANT:\nAnswer\n');
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
  } finally { rmSync(dirname(path), { recursive: true, force: true }); }
});
