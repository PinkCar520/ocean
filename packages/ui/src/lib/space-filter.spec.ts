import { describe, expect, it } from 'vitest';
import {
  NEW_SESSION_SPACE_ID,
  conversationSpaceKind,
  isLifeConversation,
} from './space-filter';

describe('space tag (unified entry)', () => {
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
});
