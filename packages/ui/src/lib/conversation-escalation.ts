/**
 * Unified entry: chat and work in one conversation. Escalation is
 * invisible in the UI (no scene bar); the Gateway still records the
 * escalation moment and any correction in the audit log. This type is
 * the scene vocabulary shared with the workspace-binding payloads.
 */
export type ConversationScene = 'chat' | 'work';
