/**
 * Session-scoped UI state isolation (DESIGN.md §5.1/§5.2): side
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
 * The activity panel entry exists only once the conversation has
 * started: a new-chat draft (no session, no messages, nothing
 * submitted) hides the header icon and the ⇧⌘A shortcut does not
 * trigger. Sending the first message — or opening an existing
 * session — shows it.
 */
export function activityPanelAvailable(input: {
  sessionId: string | null;
  messageCount: number;
  submitted: boolean;
}): boolean {
  return Boolean(input.sessionId) || input.messageCount > 0
    || input.submitted;
}
