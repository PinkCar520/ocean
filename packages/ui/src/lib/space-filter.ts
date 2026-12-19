/**
 * Unified entry: work/life is a data-scope tag, not an entry switch.
 * Conversations from every space the user belongs to share one list;
 * the sidebar filter only narrows that list. New sessions default to
 * the work space; an existing life session keeps its spaceId.
 */
export type SpaceFilter = 'all' | 'work' | 'life';

export type ConversationSpaceKind = 'work' | 'life';

export const NEW_SESSION_SPACE_ID = 'work';

export function conversationSpaceKind(
  conversation: { spaceId?: string | null },
): ConversationSpaceKind {
  return conversation.spaceId?.startsWith('life-') ? 'life' : 'work';
}

export function isLifeConversation(
  conversation: { spaceId?: string | null },
): boolean {
  return conversationSpaceKind(conversation) === 'life';
}

export function filterConversationsBySpace<T extends { spaceId?: string | null }>(
  conversations: T[],
  filter: SpaceFilter,
): T[] {
  if (filter === 'all') return conversations;
  return conversations.filter(
    (conversation) => conversationSpaceKind(conversation) === filter,
  );
}
