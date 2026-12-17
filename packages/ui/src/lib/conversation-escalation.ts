/**
 * Unified entry, phase one: chat and work in one conversation.
 * The main model escalates by calling a tool; the Gateway reports that
 * moment as a transient data part and records it in the audit log.
 * User corrections (pullback to chat, prompt to run as a task) are
 * recorded the same way for shadow observation. Metadata only.
 */
export type ConversationScene = 'chat' | 'work';

export interface EscalationEvent {
  kind: 'escalate' | 'pullback' | 'prompt';
  from: ConversationScene;
  to: ConversationScene;
  trigger: 'model' | 'user';
  sessionId?: string | null;
  runId?: string | null;
  toolName?: string | null;
}

const SCENES: ConversationScene[] = ['chat', 'work'];
const KINDS = ['escalate', 'pullback', 'prompt'] as const;

export function parseEscalationEvent(value: unknown): EscalationEvent | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (!KINDS.includes(v.kind as typeof KINDS[number])) return null;
  if (!SCENES.includes(v.from as ConversationScene)) return null;
  if (!SCENES.includes(v.to as ConversationScene)) return null;
  if (v.trigger !== 'model' && v.trigger !== 'user') return null;
  return {
    kind: v.kind as EscalationEvent['kind'],
    from: v.from as ConversationScene,
    to: v.to as ConversationScene,
    trigger: v.trigger,
    sessionId: typeof v.sessionId === 'string' ? v.sessionId : null,
    runId: typeof v.runId === 'string' ? v.runId : null,
    toolName: typeof v.toolName === 'string' ? v.toolName : null,
  };
}

/** Latest escalation reported in the stream data parts, if any. */
export function latestEscalation(data: unknown): EscalationEvent | null {
  if (!Array.isArray(data)) return null;
  for (let i = data.length - 1; i >= 0; i -= 1) {
    const part = data[i] as { type?: string; data?: unknown } | null;
    if (part?.type === 'data-conversation-escalation') {
      const event = parseEscalationEvent(part.data);
      if (event) return event;
    }
  }
  return null;
}

/**
 * Current scene: work once the model has escalated in this session and
 * the user has not pulled back; chat otherwise, and always chat while
 * the master switch is off.
 */
export function currentScene(
  escalation: EscalationEvent | null,
  autoEscalation: boolean,
  pulledBackRunId: string | null,
): ConversationScene {
  if (!autoEscalation || !escalation) return 'chat';
  if (escalation.runId && escalation.runId === pulledBackRunId) return 'chat';
  return escalation.to;
}

export const ESCALATION_CORRECTION_PATH = '/api/audit/escalation';
export const ESCALATION_AUDIT_PATH =
  '/api/audit?action=conversation.escalation&limit=50';
