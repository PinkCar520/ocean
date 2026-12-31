import {
  adjudicateMemoryCandidate,
  detectExplicitRememberRequest,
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

describe('memory candidate adjudication (docs/specs/memory.md)', () => {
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

  it('rejects without write authorization instead of pending', () => {
    expect(
      adjudicateMemoryCandidate(candidate({ authorizedAutoWrite: false })),
    ).toEqual({ decision: 'reject', reason: 'no_write_authorization' });
  });

  it('paused memory rejects every candidate, explicit included', () => {
    for (const patch of [
      { source: 'olo' as const, explicitUserRequest: true },
      { explicitUserRequest: true },
      {},
    ]) {
      expect(
        adjudicateMemoryCandidate(
          candidate({ ...patch, memoryPaused: true, authorizedAutoWrite: false }),
        ),
      ).toEqual({ decision: 'reject', reason: 'memory_paused' });
    }
  });

  it('explicitness is detected server-side from the owner words', () => {
    expect(detectExplicitRememberRequest('记住我住在南京')).toBe(true);
    expect(detectExplicitRememberRequest('please remember this: I like tea')).toBe(true);
    expect(detectExplicitRememberRequest('我住在南京')).toBe(false);
    expect(detectExplicitRememberRequest(undefined)).toBe(false);
  });

  it('explicit owner confirmation stores directly, sensitive and low-confidence included', () => {
    expect(
      adjudicateMemoryCandidate(
        candidate({ sensitiveTopic: true, explicitUserRequest: true }),
      ),
    ).toEqual({ decision: 'store', reason: 'explicit_user_request' });
    expect(
      adjudicateMemoryCandidate(
        candidate({ confidence: 0.5, explicitUserRequest: true }),
      ),
    ).toEqual({ decision: 'store', reason: 'explicit_user_request' });
    // No write authorization still wins over explicitness.
    expect(
      adjudicateMemoryCandidate(
        candidate({ explicitUserRequest: true, authorizedAutoWrite: false }),
      ),
    ).toEqual({ decision: 'reject', reason: 'no_write_authorization' });
  });

  it('negated remember phrasing is never explicit consent', () => {
    for (const text of [
      '不要记住我住在南京',
      '别记这个',
      '不用保存这条',
      '无需记录',
      "don't remember this",
      'do not save that',
      '记住也不要保存', // negated clause vetoes the turn
    ]) {
      expect(detectExplicitRememberRequest(text)).toBe(false);
    }
    // Don't-forget idiom and confirmation phrasing stay positive.
    for (const text of [
      '不要忘了我住在南京',
      '别忘了这件事',
      '确认保存这条',
      '就这样记',
      "don't forget this",
    ]) {
      expect(detectExplicitRememberRequest(text)).toBe(true);
    }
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
