import {
  assembleContextView,
  ProactiveDecisionEngine,
  type ContextObservation,
  type ContextView,
} from './olo-context';

/**
 * Rule equivalence cases for the context domain: idempotent ingest
 * semantics live in the service spec; here the current-view assembly
 * and proactive eligibility rules are pinned case by case.
 */

const NOW = new Date('2026-11-22T10:00:00.000Z');
const MINUTE = 60 * 1000;

function observation(
  overrides: Partial<ContextObservation> = {},
): ContextObservation {
  return {
    id: 'obs_1',
    subjectId: 'person_1',
    kind: 'calendar.event',
    payload: { title: 'Meeting' },
    observedAt: NOW,
    validUntil: null,
    confidence: 1,
    sensitivity: 'personal',
    permissionScope: 'calendar.read',
    ...overrides,
  };
}

function event(
  overrides: {
    identifier?: string;
    subject?: string;
    startsInMinutes?: number;
    optedIn?: boolean;
    confidence?: number;
    sensitivity?: ContextObservation['sensitivity'];
    permission?: string;
    eventId?: string;
    expiresInMinutes?: number;
    title?: string;
  } = {},
): ContextObservation {
  const startsIn = overrides.startsInMinutes ?? 30;
  return observation({
    id: overrides.identifier ?? 'obs_1',
    subjectId: overrides.subject ?? 'person_1',
    payload: {
      eventId: overrides.eventId ?? 'flight_1',
      title: overrides.title ?? '机场出发',
      startsAt: new Date(NOW.getTime() + startsIn * MINUTE).toISOString(),
      proactiveOptIn: overrides.optedIn === false ? 'false' : 'true',
    },
    validUntil: new Date(
      NOW.getTime() + (overrides.expiresInMinutes ?? 90) * MINUTE,
    ),
    confidence: overrides.confidence ?? 1,
    sensitivity: overrides.sensitivity ?? 'personal',
    permissionScope: overrides.permission ?? 'calendar.read',
  });
}

function view(...items: ContextObservation[]): ContextView {
  return { subjectId: 'person_1', revision: 1, generatedAt: NOW, observations: items };
}

describe('assembleContextView', () => {
  it('excludes expired evidence and other subjects', () => {
    const assembled = assembleContextView(
      'person_1',
      3,
      [
        observation({
          id: 'obs_old',
          validUntil: new Date(NOW.getTime() - 1000),
        }),
        observation({
          id: 'obs_new',
          validUntil: new Date(NOW.getTime() + 60 * MINUTE),
        }),
        observation({ id: 'obs_other', subjectId: 'person_2' }),
      ],
      NOW,
    );
    expect(assembled.observations.map((item) => item.id)).toEqual(['obs_new']);
    expect(assembled.revision).toBe(3);
  });
});

describe('ProactiveDecisionEngine', () => {
  it('suggests an eligible event once without executing anything', () => {
    const engine = new ProactiveDecisionEngine();
    const suggestions = engine.evaluate(view(event()), NOW);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].eventKey).toBe('flight_1');
    expect(suggestions[0].message).toContain('机场出发');
    expect(engine.evaluate(view(event()), NOW)).toEqual([]);
  });

  it('never interrupts without explicit opt-in and trusted evidence', () => {
    const engine = new ProactiveDecisionEngine();
    expect(engine.evaluate(view(event({ optedIn: false })), NOW)).toEqual([]);
    expect(
      engine.evaluate(view(event({ permission: 'other.read' })), NOW),
    ).toEqual([]);
    expect(engine.evaluate(view(event({ confidence: 0.5 })), NOW)).toEqual([]);
    expect(
      engine.evaluate(view(event({ sensitivity: 'sensitive' })), NOW),
    ).toEqual([]);
    expect(
      engine.evaluate(view(event({ sensitivity: 'restricted' })), NOW),
    ).toEqual([]);
  });

  it('ignores expired, distant and other-subject events', () => {
    const engine = new ProactiveDecisionEngine();
    expect(engine.evaluate(view(event({ expiresInMinutes: -1 })), NOW)).toEqual([]);
    expect(engine.evaluate(view(event({ startsInMinutes: 90 })), NOW)).toEqual([]);
    expect(engine.evaluate(view(event({ subject: 'person_2' })), NOW)).toEqual([]);
    expect(engine.evaluate(view(event({ startsInMinutes: 0 })), NOW)).toEqual([]);
    expect(
      engine.evaluate(view(event({ startsInMinutes: 45 })), NOW),
    ).toHaveLength(1);
  });

  it('scopes cooldown by subject and event', () => {
    const engine = new ProactiveDecisionEngine({ cooldownMs: 10 * MINUTE });
    const first = view(event());
    expect(engine.evaluate(first, NOW)).toHaveLength(1);
    expect(engine.evaluate(first, new Date(NOW.getTime() + 5 * MINUTE))).toEqual([]);
    expect(
      engine.evaluate(first, new Date(NOW.getTime() + 11 * MINUTE)),
    ).toHaveLength(1);
    const other = view(event({ identifier: 'obs_2', eventId: 'flight_2' }));
    expect(engine.evaluate(other, NOW)).toHaveLength(1);
  });

  it('seeds durable cooldown history', () => {
    const engine = new ProactiveDecisionEngine();
    engine.seedCooldown('person_1', 'flight_1', NOW);
    expect(engine.evaluate(view(event()), NOW)).toEqual([]);
    engine.seedCooldown('person_2', 'flight_1', NOW);
    expect(engine.evaluate(view(event({ eventId: 'flight_2' })), NOW)).toHaveLength(1);
  });

  it('ignores invalid or timezone-naive start times', () => {
    const engine = new ProactiveDecisionEngine();
    const invalid = event();
    invalid.payload = { ...invalid.payload, startsAt: 'not-a-date' };
    expect(engine.evaluate(view(invalid), NOW)).toEqual([]);
    const naive = event();
    naive.payload = { ...naive.payload, startsAt: '2026-11-22T10:30:00' };
    expect(engine.evaluate(view(naive), NOW)).toEqual([]);
    expect(() => engine.evaluate(view(event()), new Date('invalid'))).toThrow();
  });

  it('falls back to a generic title and orders by start time', () => {
    const engine = new ProactiveDecisionEngine();
    const later = event({ identifier: 'obs_2', eventId: 'b', startsInMinutes: 40, title: '  ' });
    const sooner = event({ identifier: 'obs_1', eventId: 'a', startsInMinutes: 10 });
    const suggestions = engine.evaluate(view(later, sooner), NOW);
    expect(suggestions.map((item) => item.eventKey)).toEqual(['a', 'b']);
    expect(suggestions[1].message).toContain('日程即将开始');
  });

  it('rejects non-positive lead time or cooldown', () => {
    expect(() => new ProactiveDecisionEngine({ leadTimeMs: 0 })).toThrow();
    expect(() => new ProactiveDecisionEngine({ cooldownMs: -1 })).toThrow();
  });
});
