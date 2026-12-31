import {
  adjudicateMemoryCandidate,
  memoryDomainForRun,
  resolveVisibility,
  visibleVisibilities,
  type MemoryCandidate,
} from './memory-policy';

function candidate(patch: Partial<MemoryCandidate> = {}): MemoryCandidate {
  return {
    source: 'chat',
    visibility: 'life',
    sensitivity: 'personal',
    confidence: 1,
    explicitUserRequest: false,
    authorizedAutoWrite: true,
    sensitiveTopic: false,
    sensitiveTopicsEnabled: false,
    ...patch,
  };
}

describe('memory candidate adjudication (DESIGN.md 4.6)', () => {
  it('rejects restricted sensitivity even on explicit request', () => {
    expect(
      adjudicateMemoryCandidate(
        candidate({ sensitivity: 'restricted', explicitUserRequest: true }),
      ),
    ).toEqual({ decision: 'reject', reason: 'restricted_sensitivity' });
  });

  it('stores explicit owner requests and authorized auto write-back', () => {
    expect(
      adjudicateMemoryCandidate(candidate({ explicitUserRequest: true })),
    ).toEqual({ decision: 'store', reason: 'explicit_user_request' });
    expect(adjudicateMemoryCandidate(candidate())).toEqual({
      decision: 'store',
      reason: 'authorized_auto_write',
    });
  });

  it('asks instead of storing without write authorization', () => {
    expect(
      adjudicateMemoryCandidate(candidate({ authorizedAutoWrite: false })),
    ).toEqual({ decision: 'ask', reason: 'no_write_authorization' });
  });

  it('device explicit claims do not override a paused switch', () => {
    expect(
      adjudicateMemoryCandidate(
        candidate({ source: 'olo', explicitUserRequest: true, authorizedAutoWrite: false }),
      ),
    ).toEqual({ decision: 'ask', reason: 'no_write_authorization' });
    // The owner's own main-dialogue explicit request does.
    expect(
      adjudicateMemoryCandidate(
        candidate({ explicitUserRequest: true, authorizedAutoWrite: false }),
      ).decision,
    ).toBe('store');
  });

  it('sensitive topics wait for the switch or owner confirmation', () => {
    expect(
      adjudicateMemoryCandidate(candidate({ sensitiveTopic: true })),
    ).toEqual({ decision: 'ask', reason: 'sensitive_topic_not_enabled' });
    expect(
      adjudicateMemoryCandidate(
        candidate({ sensitivity: 'sensitive', source: 'olo' }),
      ),
    ).toEqual({ decision: 'ask', reason: 'sensitive_topic_not_enabled' });
    expect(
      adjudicateMemoryCandidate(
        candidate({ sensitiveTopic: true, sensitiveTopicsEnabled: true }),
      ).decision,
    ).toBe('store');
  });

  it('low-confidence candidates wait for confirmation', () => {
    expect(
      adjudicateMemoryCandidate(candidate({ confidence: 0.79, source: 'olo' })),
    ).toEqual({ decision: 'ask', reason: 'low_confidence' });
    expect(
      adjudicateMemoryCandidate(candidate({ confidence: 0.8, source: 'olo' }))
        .decision,
    ).toBe('store');
    expect(
      adjudicateMemoryCandidate(candidate({ confidence: Number.NaN })),
    ).toEqual({ decision: 'ask', reason: 'low_confidence' });
  });

  it('visibility domains: device turns life-only, work turns work-only, main dialogue both', () => {
    expect(visibleVisibilities('olo')).toEqual(['life']);
    expect(visibleVisibilities('work')).toEqual(['work']);
    expect(visibleVisibilities('chat')).toEqual(['life', 'work']);
    // Out-of-domain write requests clamp to the surface default.
    expect(resolveVisibility('olo', 'olo', 'work')).toBe('life');
    expect(resolveVisibility('work', 'code', 'life')).toBe('work');
    expect(resolveVisibility('chat', 'chat', 'work')).toBe('work');
    expect(resolveVisibility('chat', 'chat', undefined)).toBe('life');
  });

  it('run domain mapping follows profile, chat message, then space type', () => {
    expect(memoryDomainForRun({ productProfile: 'olo', spaceType: 'life' })).toBe('olo');
    expect(
      memoryDomainForRun({ spaceType: 'work', chatUserMessageId: 'm1' }),
    ).toBe('chat');
    expect(memoryDomainForRun({ spaceType: 'code' })).toBe('work');
    expect(memoryDomainForRun({ spaceType: 'work' })).toBe('work');
    expect(memoryDomainForRun({ spaceType: 'life' })).toBe('olo');
  });
});
