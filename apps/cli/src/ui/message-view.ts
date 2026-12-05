import type { ModelMessage } from 'ai';
import { visibleAssistantText } from '../llm/messages.js';
import type { DisplayToolCall, DisplayToolResult } from './tool-call-display.js';

/** Reference handleMessageFromStream: retire transient text and publish the
 * completed message in one state change. A pending message is display-only;
 * only Core's observed committed transcript becomes conversation history. */
export interface MessageView {
  messages: ModelMessage[];
  streamingText: string;
  pendingAssistant?: ModelMessage;
  toolCalls: DisplayToolCall[];
  toolResults: DisplayToolResult[];
  uncommittedReply: string;
}
export function createMessageView(messages: readonly ModelMessage[]): MessageView {
  return { messages: [...messages], streamingText: '', toolCalls: [], toolResults: [], uncommittedReply: '' };
}
export function acceptAssistantMessage(view: MessageView, message: ModelMessage): MessageView {
  return { ...view, streamingText: '', pendingAssistant: message };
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
