import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import type { ModelMessage } from 'ai';

// Complete reference export filename helpers; adapt only the message shape.
function formatTimestamp(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  return `${year}-${month}-${day}-${hours}${minutes}${seconds}`;
}
export function extractFirstPrompt(messages: readonly ModelMessage[]): string {
  const firstUserMessage = messages.find(msg => msg.role === 'user');
  if (!firstUserMessage || firstUserMessage.role !== 'user') {
    return '';
  }
  const content = firstUserMessage.content;
  let result = '';
  if (typeof content === 'string') {
    result = content.trim();
  } else if (Array.isArray(content)) {
    const textContent = content.find(item => item.type === 'text');
    if (textContent && 'text' in textContent) {
      result = textContent.text.trim();
    }
  }

  // Take first line only and limit length
  result = result.split('\n')[0] || '';
  if (result.length > 50) {
    result = result.substring(0, 49) + '…';
  }
  return result;
}
export function sanitizeFilename(text: string): string {
  // Replace special characters with hyphens
  return text.toLowerCase().replace(/[^a-z0-9\s-]/g, '') // Remove special chars
  .replace(/\s+/g, '-') // Replace spaces with hyphens
  .replace(/-+/g, '-') // Replace multiple hyphens with single
  .replace(/^-|-$/g, ''); // Remove leading/trailing hyphens
}

// Explicit user-command export only. No internal reasoning, provider options,
// tool payloads, credentials from headers, or binary attachment bodies.
export function renderMessagesToPlainText(messages: readonly ModelMessage[]): string {
  return messages.flatMap(message => {
    if (message.role !== 'user' && message.role !== 'assistant') return [];
    const parts = typeof message.content === 'string' ? [message.content] :
      message.content.flatMap(part => part.type === 'text' ? [part.text] :
        part.type === 'tool-call' ? ['[Tool call]'] : part.type === 'reasoning' ? [] : ['[Attachment omitted]']);
    return parts.length ? [message.role.toUpperCase() + ':\n' + parts.join('\n')] : [];
  }).join('\n\n') + '\n';
}

export function exportConversation(messages: readonly ModelMessage[], args: string): string {
  const filename = args.trim();
  // Reject path traversal, device filenames, shell escapes and arbitrary writes.
  // Destination is a newly created private directory outside the workspace.
  if (filename && (filename !== basename(filename) || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}$/.test(filename))) return 'Invalid export filename. Use a simple filename, without directories.';
  const timestamp = formatTimestamp(new Date());
  // Unlike reference default names, do not disclose prompt text in filenames.
  const finalFilename = filename ? (filename.endsWith('.txt') ? filename : filename.replace(/\.[^.]+$/, '') + '.txt') : 'conversation-' + timestamp + '.txt';
  try {
    const content = renderMessagesToPlainText(messages);
    if (Buffer.byteLength(content) > 64 * 1024 * 1024) return 'Conversation export exceeds the local size limit.';
    const filepath = join(mkdtempSync(join(tmpdir(), 'ocean-conversation-export-')), finalFilename);
    writeFileSync(filepath, content, { encoding: 'utf8', flag: 'wx', mode: 0o600, flush: true });
    return 'Conversation exported to: ' + filepath + '\nContains conversation text; review before sharing.';
  } catch { return 'Failed to export conversation.'; }
}
