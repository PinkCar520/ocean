/**
 * Session-scoped UI state isolation (docs/specs/workspace-panels.md): side
 * chats, Create PR state and the workspace tab column belong to one
 * conversation. Moving to a different conversation — or back to a
 * new-chat draft — must reset them so nothing from the previous
 * session leaks into the next. The draft-to-first-send transition
 * (null → id) is the same conversation becoming real, so state the
 * user built in the draft (open tabs, side chats) carries over.
 */
export function shouldResetSessionScopedState(
  previousSessionId: string | null,
  nextSessionId: string | null,
): boolean {
  return previousSessionId !== null && previousSessionId !== nextSessionId;
}

/**
 * Whether the conversation has started. A new-chat draft (no
 * session, no messages, nothing submitted) is not started; sending
 * the first message — or opening an existing session — starts it.
 * This one boundary drives the activity panel entry (§5.1) and the
 * workspace entry set (§5.2: Changes / Side chat join only after
 * the first message).
 */
export function conversationStarted(input: {
  sessionId: string | null;
  messageCount: number;
  submitted: boolean;
}): boolean {
  return Boolean(input.sessionId) || input.messageCount > 0
    || input.submitted;
}

/**
 * The activity panel entry exists only once the conversation has
 * started: a draft hides the header icon and the ⇧⌘A shortcut does
 * not trigger.
 */
export function activityPanelAvailable(input: {
  sessionId: string | null;
  messageCount: number;
  submitted: boolean;
}): boolean {
  return conversationStarted(input);
}
