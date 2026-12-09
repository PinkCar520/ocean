import type { ModelMessage } from 'ai';
import { visibleAssistantText } from '../../llm/messages.js';
import type { DisplayToolCall, DisplayToolResult } from './ToolCallDisplay.js';
import type { ContentStreamEvent, ContentBlockKind, StreamMode } from '../../llm/contentStream.js';

/** Reference handleMessageFromStream: retire transient text and publish the
 * completed message in one state change. A pending message is display-only;
 * only Core's observed committed transcript becomes conversation history. */
export interface MessageView {
  messages: ModelMessage[];
  streamingText: string;
  streamMode?: StreamMode;
  streamBlocks: Array<{ id: string; kind: ContentBlockKind; text: string; ended: boolean }>;
  pendingAssistant?: ModelMessage;
  toolCalls: DisplayToolCall[];
  toolResults: DisplayToolResult[];
  uncommittedReply: string;
}
export function createMessageView(messages: readonly ModelMessage[]): MessageView {
  return { messages: [...messages], streamingText: '', streamBlocks: [], toolCalls: [], toolResults: [], uncommittedReply: '' };
}
export function acceptAssistantMessage(view: MessageView, message: ModelMessage): MessageView {
  return { ...view, streamingText: '', streamBlocks: [], streamMode: undefined, pendingAssistant: message };
}
export function acceptTranscript(_view: MessageView, messages: readonly ModelMessage[]): MessageView {
  return createMessageView(messages);
}
export function failMessageView(view: MessageView, persisted?: readonly ModelMessage[]): MessageView {
  const text = visibleAssistantText(view.pendingAssistant) || view.streamingText;
  // A host may report failure after an atomic append. Do not repeat a reply
  // already present in the newly loaded durable suffix.
  const recorded = !!text && !!persisted?.slice(view.messages.length).some(message =>
    visibleAssistantText(message) === text);
  return { ...createMessageView(persisted ?? view.messages), uncommittedReply: recorded ? '' : text };
}


/** Adapt the reference REPL stream handler to immutable state. Keep completed
 * text blocks until the validated assistant arrives, never clear earlier text
 * just because a thinking or tool-input block starts. */
export function applyContentStreamEvent(view: MessageView, event: ContentStreamEvent): MessageView {
  switch (event.type) {
    case 'request-start': return { ...view, streamMode: 'requesting', streamingText: '', streamBlocks: [] };
    case 'request-end': return { ...view, streamMode: undefined };
    case 'block-start': {
      if (view.streamBlocks.some(block => block.id === event.id)) return view;
      const streamMode = event.kind === 'text' ? 'responding' : event.kind === 'thinking' ? 'thinking' : 'tool-input';
      return { ...view, streamMode, streamBlocks: [...view.streamBlocks, { id: event.id, kind: event.kind, text: '', ended: false }] };
    }
    case 'block-delta': {
      if (event.kind !== 'text' || typeof event.text !== 'string') return view;
      const text = event.text;
      const streamBlocks = view.streamBlocks.map(block => block.id === event.id && !block.ended && block.kind === event.kind
        ? { ...block, text: block.text + text } : block);
      return { ...view, streamBlocks, streamingText: streamBlocks.filter(block => block.kind === 'text').map(block => block.text).join('') };
    }
    case 'block-stop': return { ...view, streamBlocks: view.streamBlocks.map(block => block.id === event.id && block.kind === event.kind ? { ...block, ended: true } : block) };
  }
}
