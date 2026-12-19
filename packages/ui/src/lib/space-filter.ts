/**
 * Unified entry: work/life is a data-scope tag, not an entry switch
 * and not a sidebar filter. Conversations from every space the user
 * belongs to share one list; life sessions carry a marker. New
 * sessions default to the work space; an existing life session keeps
 * its spaceId.
 */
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
