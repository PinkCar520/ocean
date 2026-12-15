import type { ModelMessage } from 'ai';

type Assistant = Extract<ModelMessage, { role: 'assistant' }>;
type Tool = Extract<ModelMessage, { role: 'tool' }>;
type AssistantPart = Exclude<Assistant['content'], string>[number];
type Group = { id: string; index: number; size: number };

function groupOf(message: ModelMessage | undefined): Group | undefined {
  if (message?.role !== 'assistant') return undefined;
  const metadata = message.providerOptions?.ocean;
  if (!metadata || !Object.hasOwn(metadata, 'messageGroupId')) return undefined;
  const { messageGroupId: id, messageGroupIndex: index, messageGroupSize: size } = metadata;
  if (typeof id !== 'string' || !id || typeof index !== 'number' || !Number.isSafeInteger(index) ||
      typeof size !== 'number' || !Number.isSafeInteger(size) || size < 2 || index < 0 || index >= size)
    throw new Error('Invalid native message group metadata');
  return { id, index, size };
}

/** A compaction cut must preserve whole native response groups, not only
 * individual durable tool pairs. No mutation of the stored transcript. */
export function splitsMessageGroup(messages: readonly ModelMessage[], cut: number): boolean {
  const right = groupOf(messages[cut]);
  return !!right && right.index > 0;
}

function stripGroup(message: Assistant): Assistant {
  const { ocean: _internal, ...providerOptions } = message.providerOptions ?? {};
  const { providerOptions: _old, ...rest } = message;
  return { ...rest, ...(Object.keys(providerOptions).length && { providerOptions }) };
}

/** Reference normalizeMessagesForAPI merges assistant siblings with the
 * same original message.id across intervening tool results. Ocean's
 * transactional pairs are linear, so only consecutive proven siblings
 * can be joined. Never infer group identity from text, tool names or time.
 * A recovered committed prefix remains a prefix: no unexecuted calls added.
 */
export function normalizeMessagesForAPI(messages: readonly ModelMessage[]): ModelMessage[] {
  const result: ModelMessage[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < messages.length;) {
    const message = messages[i];
    const group = groupOf(message);
    if (!group) { result.push(message.role === 'assistant' && message.providerOptions?.ocean ? stripGroup(message) : message); i++; continue; }
    if (group.index !== 0 || seen.has(group.id)) throw new Error('Native message group is missing its original assistant prefix');
    seen.add(group.id);
    const first = stripGroup(message as Assistant);
    const content: AssistantPart[] = [];
    const receipts: Tool['content'] = [];
    let index = 0;
    while (i < messages.length) {
      const sibling = messages[i];
      const marker = groupOf(sibling);
      if (!marker || marker.id !== group.id) break;
      if (marker.index !== index || marker.size !== group.size || sibling.role !== 'assistant' || !Array.isArray(sibling.content) ||
          sibling.providerOptions?.ocean?.providerMessageId !== message.providerOptions?.ocean?.providerMessageId)
        throw new Error('Native message group has inconsistent sibling order');
      const receipt = messages[i + 1];
      const calls = sibling.content.filter(part => part.type === 'tool-call');
      if (calls.length !== 1 || receipt?.role !== 'tool' || receipt.content.length !== 1)
        throw new Error('Native message group is missing its committed tool pair');
      const returned = receipt.content[0];
      if (returned.type !== 'tool-result' || returned.toolCallId !== calls[0].toolCallId || returned.toolName !== calls[0].toolName)
        throw new Error('Native message group tool receipt mismatch');
      content.push(...sibling.content);
      receipts.push(returned);
      index++; i += 2;
    }
    result.push({ ...first, content }, { role: 'tool', content: receipts });
  }
  return result;
}

/** Reference ensureToolResultPairing strict mode. Ocean never fabricates
 * tool outcomes; missing, duplicate, or unrelated evidence blocks the
 * provider request. No mutation of history or tool dispatch occurs here. */
export function ensureToolResultPairing(messages: readonly ModelMessage[]): void {
  const pending = new Map<string, string>();
  const seen = new Set<string>();
  const invalid = () => new Error('Provider message tool result pairing conflict; session recovery is required');
  for (const message of messages) {
    if (pending.size && message.role !== 'tool') throw invalid();
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part.type === 'tool-call') {
        if (message.role !== 'assistant' || seen.has(part.toolCallId)) throw invalid();
        seen.add(part.toolCallId);
        pending.set(part.toolCallId, part.toolName);
      } else if (part.type === 'tool-result') {
        if (message.role !== 'tool' || pending.get(part.toolCallId) !== part.toolName) throw invalid();
        pending.delete(part.toolCallId);
      }
    }
  }
  if (pending.size) throw invalid();
}

/** Model-only projection of Ocean's ToolResult envelope. Keep the durable
 * transcript, original UI, checkpoint, error and persisted-output evidence.
 * Do not remove nested application data or arbitrary third-party JSON. */
export function projectToolResultValue(value: unknown): unknown {
  const record = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!record(value) || !Object.hasOwn(value, 'data') || !record(value.ui) ||
      typeof value.ui.uiType !== 'string' || !record(value.ui.props)) return value;
  const { ui: _presentation, ...semantic } = value;
  return semantic;
}

export function projectToolResultsForModel(messages: readonly ModelMessage[]): ModelMessage[] {
  return messages.map(message => {
    if (message.role !== 'tool') return message;
    const content = message.content.map(part => {
      if (part.type !== 'tool-result' || part.output.type !== 'json') return part;
      const value = projectToolResultValue(part.output.value);
      return value === part.output.value ? part :
        { ...part, output: { ...part.output, value: value as typeof part.output.value } };
    });
    return content.every((part, i) => part === message.content[i]) ? message : { ...message, content };
  });
}

/** Reference FileReadTool's unchanged-file stub, adapted to a request-only
 * projection: require the identical actual read and a full-content anchor
 * in this very request. A compacted-away anchor never suppresses a read.
 * Durable receipts, permissions, and notebook/image handling are unchanged. */
export function projectModelRequestMessages(messages: readonly ModelMessage[]): ModelMessage[] {
  const anchors = new Map<string, { content: string; id: string }>();
  const record = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  return projectToolResultsForModel(messages).map(message => {
    if (message.role !== 'tool') return message;
    const content = message.content.map(part => {
      if (part.type !== 'tool-result' || part.toolName !== 'file_read' || part.output.type !== 'json') return part;
      const value = part.output.value;
      if (!record(value) || value.error || value.persistedOutput || !record(value.data)) return part;
      const data = value.data;
      if (data.kind || data.unchangedFromToolCallId || typeof data.path !== 'string' ||
          typeof data.content !== 'string' || typeof data.offset !== 'number' ||
          typeof data.linesRead !== 'number' || typeof data.truncated !== 'boolean') return part;
      const key = JSON.stringify([data.path, data.offset, data.linesRead, data.totalLines, data.truncated]);
      const anchor = anchors.get(key);
      if (anchor?.content === data.content) {
        const stub = '[File content unchanged from tool result ' + anchor.id + ' in this request; refer to that result.]';
        if (data.content.length > stub.length + 64) {
          const projected = { ...value, data: { ...data, content: stub, unchangedFromToolCallId: anchor.id } };
          return { ...part, output: { ...part.output, value: projected as typeof part.output.value } };
        }
      }
      anchors.set(key, { content: data.content, id: part.toolCallId });
      return part;
    });
    return content.every((part, i) => part === message.content[i]) ? message : { ...message, content };
  });
}
