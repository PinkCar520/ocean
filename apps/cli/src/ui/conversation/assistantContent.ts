import type { ModelMessage } from 'ai';
import type { DisplayToolCall, ToolGroup } from './ToolCallDisplay.js';

/** Extract readable text from string or AI SDK content parts. */
function extractText(content: unknown): string {
  if (typeof content === 'string') {
    const trimmed = content.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && typeof parsed.text === 'string'
          && (parsed.type === 'text' || parsed.type === undefined)) {
          return parsed.text;
        }
      } catch { /* not JSON, render as-is */ }
    }
    return content;
  }
  if (Array.isArray(content)) return content.map(extractText).join('');
  if (content && typeof content === 'object' && (content as { type?: unknown }).type === 'text' && typeof (content as { text?: unknown }).text === 'string') {
    return (content as { text: string }).text;
  }
  return '';
}

export type AssistantContentBlock =
  | { kind: 'text'; text: string }
  | { kind: 'tools'; group: ToolGroup };

export type TranscriptContentBlock = AssistantContentBlock | { kind: 'thinking' };

/** Reference normalizeMessages splits content blocks before rendering. Keep
 * the durable part order, merging adjacent visible text and adjacent tools
 * for Ocean's existing Markdown and read/search grouping. This projection
 * never reads reasoning payloads or changes the model transcript.
 * A pending provider proposal is NOT an executed tool: only observed calls
 * passed in the group may render. */
export function projectAssistantContent(message: ModelMessage | undefined, group?: ToolGroup): AssistantContentBlock[];
export function projectAssistantContent(message: ModelMessage | undefined, group: ToolGroup | undefined, includeThinking: true): TranscriptContentBlock[];
export function projectAssistantContent(message: ModelMessage | undefined, group?: ToolGroup, includeThinking = false): TranscriptContentBlock[] {
  const blocks: TranscriptContentBlock[] = [];
  let thinkingShown = false;
  const used = new Set<DisplayToolCall>();
  const appendText = (text: string) => {
    if (!text) return;
    const last = blocks.at(-1);
    if (last?.kind === 'text') last.text += text;
    else blocks.push({ kind: 'text', text });
  };
  const appendTool = (call: DisplayToolCall) => {
    used.add(call);
    const receipt = group?.results.find(result => result.id === call.id && result.name === call.name);
    const last = blocks.at(-1);
    if (last?.kind === 'tools') {
      last.group.calls.push(call);
      if (receipt) last.group.results.push(receipt);
    } else blocks.push({ kind: 'tools', group: { calls: [call], results: receipt ? [receipt] : [] } });
  };
  if (message?.role === 'assistant') {
    if (typeof message.content === 'string') appendText(extractText(message.content));
    else for (const part of message.content) {
      if (part.type === 'text') appendText(extractText(part));
      // Transcript can show a safe marker, never the provider reasoning payload.
      if (part.type === 'reasoning' && includeThinking && !thinkingShown) {
        thinkingShown = true;
        blocks.push({ kind: 'thinking' });
      }
      if (part.type === 'tool-call') {
        const call = group?.calls.find(item => !used.has(item) && item.id === part.toolCallId && item.name === part.toolName);
        if (call) appendTool(call);
      }
    }
  }
  // A collapsed read/search group can include later adjacent messages.
  // Also retain observed live calls whose provider message is not visible.
  for (const call of group?.calls ?? []) if (!used.has(call)) appendTool(call);
  return blocks.filter(block => block.kind !== 'text' || !!block.text.trim());
}

/** One live projection for both main and transcript views. Observed tool
 * calls remain in order and a provider proposal cannot become a tool row. */
export function projectLiveAssistantContent(message: ModelMessage | undefined, group: ToolGroup, streamingText: string): AssistantContentBlock[];
export function projectLiveAssistantContent(message: ModelMessage | undefined, group: ToolGroup, streamingText: string, includeThinking: true): TranscriptContentBlock[];
export function projectLiveAssistantContent(message: ModelMessage | undefined, group: ToolGroup, streamingText: string, includeThinking = false): TranscriptContentBlock[] {
  const blocks = includeThinking ? projectAssistantContent(message, group, true) : projectAssistantContent(message, group);
  if (!message && streamingText.trim()) blocks.push({ kind: 'text', text: streamingText });
  return blocks;
}
