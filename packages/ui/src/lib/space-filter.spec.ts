import { describe, expect, it } from 'vitest';
import {
  NEW_SESSION_SPACE_ID,
  conversationSpaceKind,
  filterConversationsBySpace,
  isLifeConversation,
} from './space-filter';

const conversations = [
  { id: 'work-1', spaceId: 'work' },
  { id: 'life-1', spaceId: 'life-user-1' },
  { id: 'legacy', spaceId: undefined },
  { id: 'code-legacy', spaceId: 'code' },
];

describe('space filter (unified entry)', () => {
  it('defaults new sessions to the work space', () => {
    expect(NEW_SESSION_SPACE_ID).toBe('work');
  });

  it('classifies life sessions by their life- spaceId and everything else as work', () => {
    expect(conversationSpaceKind({ spaceId: 'life-user-1' })).toBe('life');
    expect(conversationSpaceKind({ spaceId: 'work' })).toBe('work');
    expect(conversationSpaceKind({ spaceId: undefined })).toBe('work');
    expect(conversationSpaceKind({ spaceId: 'code' })).toBe('work');
    expect(isLifeConversation({ spaceId: 'life-user-1' })).toBe(true);
    expect(isLifeConversation({ spaceId: 'work' })).toBe(false);
  });

  it('shows every space by default and narrows only when filtered', () => {
    expect(filterConversationsBySpace(conversations, 'all')).toEqual(conversations);
    expect(filterConversationsBySpace(conversations, 'life').map((c) => c.id)).toEqual(['life-1']);
    expect(filterConversationsBySpace(conversations, 'work').map((c) => c.id)).toEqual([
      'work-1',
      'legacy',
      'code-legacy',
    ]);
  });
});
