import { describe, expect, it, vi } from 'vitest';
import {
  AutoClassifierSession,
  ClassifierCircuitBreakers,
  buildClassifierPrompt,
  parseClassifierFilterVerdict,
  parseClassifierVerdict,
  resolveAutoDecision,
  type ClassifierAuditRecord,
} from './auto-classifier.js';
import { CLASSIFIER_DEFAULT_MODELS, resolveClassifierDefaultModel } from './modelCatalog.js';
import {
  evaluatePermissionDecision,
  normalizeRules,
  parsePermissionSettings,
  stripWorkspaceEscalation,
  type PermissionSettings,
} from './permission-policy.js';

const bashAsk = (settings: PermissionSettings) =>
  evaluatePermissionDecision('bash', settings, normalizeRules(settings), { command: 'npm test' });

const input = { toolName: 'bash', toolInput: { command: 'npm test' }, workspacePath: '/ws', userRequest: 'run tests' };

describe('resolveAutoDecision', () => {
  it('allows a default ask in Auto when the classifier allows', async () => {
    const audit: ClassifierAuditRecord[] = [];
    const result = await resolveAutoDecision({
      decision: bashAsk({ mode: 'auto' }),
      settings: { mode: 'auto' },
      input,
      classify: async () => '{"verdict":"allow","reason":"routine test run"}',
      audit: record => audit.push(record),
    });
    expect(result.action).toBe('allow');
    expect(result.source).toBe('classifier');
    expect(result.ruleId).toBe('auto:classifier');
    expect(audit).toHaveLength(1);
    expect(audit[0].outcome).toBe('allow');
  });

  it('blocks with a reason the main model can act on', async () => {
    const result = await resolveAutoDecision({
      decision: bashAsk({ mode: 'auto' }),
      settings: { mode: 'auto' },
      input,
      classify: async () => ({ verdict: 'block', reason: 'downloads and executes remote code' }),
    });
    expect(result.action).toBe('deny');
    expect(result.reason).toContain('downloads and executes remote code');
  });

  it('never runs in Manual mode', async () => {
    const classify = vi.fn(async () => ({ verdict: 'allow', reason: 'x' }));
    const decision = bashAsk({ mode: 'manual' });
    const result = await resolveAutoDecision({ decision, settings: { mode: 'manual' }, input, classify });
    expect(result).toBe(decision);
    expect(classify).not.toHaveBeenCalled();
  });

  it('does not override explicit ask rules, planning, bypass or dontAsk', async () => {
    const classify = vi.fn(async () => ({ verdict: 'allow', reason: 'x' }));
    const explicit: PermissionSettings = { mode: 'auto', ask: ['Bash(npm:*)'] };
    const explicitDecision = evaluatePermissionDecision('bash', explicit, normalizeRules(explicit), { command: 'npm test' });
    expect(explicitDecision.action).toBe('ask');
    expect(await resolveAutoDecision({ decision: explicitDecision, settings: explicit, input, classify })).toBe(explicitDecision);

    for (const settings of [
      { mode: 'auto', planning: true },
      { mode: 'bypass' },
      { mode: 'auto', autoPolicies: { dontAsk: true } },
    ] as PermissionSettings[]) {
      const decision = bashAsk({ mode: 'auto' });
      expect(await resolveAutoDecision({ decision, settings, input, classify })).toBe(decision);
    }
    expect(classify).not.toHaveBeenCalled();
  });

  it('falls back to ask with the reason on timeout, parse failure and classifier errors', async () => {
    const decision = bashAsk({ mode: 'auto' });
    const settings: PermissionSettings = { mode: 'auto', classifier: { timeoutMs: 100 } };
    const timedOut = await resolveAutoDecision({
      decision, settings, input,
      classify: () => new Promise(() => {}),
    });
    expect(timedOut).toMatchObject({ action: 'ask', classifierNotice: 'timeout' });
    const unparseable = await resolveAutoDecision({
      decision, settings, input, classify: async () => 'sure, go ahead!',
    });
    expect(unparseable).toMatchObject({ action: 'ask', classifierNotice: 'unparseable' });
    const unavailable = await resolveAutoDecision({
      decision, settings, input,
      classify: async () => { throw new Error('provider down'); },
    });
    expect(unavailable).toMatchObject({ action: 'ask', classifierNotice: 'unavailable' });
    // No classifier injected (no model available) is unavailable,
    // not disabled: the card states which one it is.
    expect(await resolveAutoDecision({ decision, settings, input }))
      .toMatchObject({ action: 'ask', classifierNotice: 'unavailable' });
    expect(await resolveAutoDecision({
      decision, settings: { mode: 'auto', classifier: { enabled: false } },
      input, classify: async () => 'ALLOW',
    })).toMatchObject({ action: 'ask', classifierNotice: 'disabled' });
  });

  it('shadow mode audits but never changes the decision', async () => {
    const audit: ClassifierAuditRecord[] = [];
    const decision = bashAsk({ mode: 'auto' });
    const result = await resolveAutoDecision({
      decision,
      settings: { mode: 'auto', classifier: { shadow: true } },
      input,
      classify: async () => ({ verdict: 'allow', reason: 'fine' }),
      audit: record => audit.push(record),
    });
    expect(result).toMatchObject({ action: 'ask', classifierNotice: 'shadow' });
    expect(audit[0].outcome).toBe('shadow-allow');
  });

  it('circuit breaker pauses Auto after 3 consecutive blocks', async () => {
    const session = new AutoClassifierSession();
    const classify = vi.fn(async () => ({ verdict: 'block', reason: 'risky' }));
    for (let i = 0; i < 3; i += 1) {
      const result = await resolveAutoDecision({
        decision: bashAsk({ mode: 'auto' }), settings: { mode: 'auto' }, input, classify, session,
      });
      expect(result.action).toBe('deny');
    }
    expect(session.paused).toBe(true);
    const paused = await resolveAutoDecision({
      decision: bashAsk({ mode: 'auto' }), settings: { mode: 'auto' }, input, classify, session,
    });
    expect(paused.action).toBe('ask');
    expect(paused.classifierNotice).toBe('paused');
    expect(paused.ruleId).toBe('auto:classifier-paused');
    expect(classify).toHaveBeenCalledTimes(6); // two stages per blocked decision
  });

  it('an allow resets the consecutive-block counter', async () => {
    const session = new AutoClassifierSession();
    session.record('block'); session.record('block'); session.record('allow');
    expect(session.consecutiveBlocks).toBe(0);
    expect(session.totalBlocks).toBe(2);
    expect(session.paused).toBe(false);
  });

  it('approving the popped action resumes Auto; unrelated approvals do not clear counters', async () => {
    const session = new AutoClassifierSession();
    session.record('block'); session.record('block');
    session.resume(); // not paused: no-op
    expect(session.consecutiveBlocks).toBe(2);
    session.record('block');
    expect(session.paused).toBe(true);
    const classify = vi.fn(async () => ({ verdict: 'allow', reason: 'ok' }));
    const popped = await resolveAutoDecision({
      decision: bashAsk({ mode: 'auto' }), settings: { mode: 'auto' }, input, classify, session,
    });
    expect(popped.ruleId).toBe('auto:classifier-paused');
    expect(classify).not.toHaveBeenCalled();
    session.resume();
    expect(session.paused).toBe(false);
    expect(session.consecutiveBlocks).toBe(0);
    expect(session.totalBlocks).toBe(3); // cumulative survives a consecutive resume
    const after = await resolveAutoDecision({
      decision: bashAsk({ mode: 'auto' }), settings: { mode: 'auto' }, input, classify, session,
    });
    expect(after.action).toBe('allow');
  });

  it('20 total blocks pause Auto and reset the cumulative counter at the trigger', () => {
    const session = new AutoClassifierSession();
    let snapshot = session.snapshot();
    for (let i = 0; i < 19; i += 1) {
      snapshot = session.record('block');
      session.record('allow'); // keep consecutive below its limit
    }
    expect(session.paused).toBe(false);
    expect(session.totalBlocks).toBe(19);
    snapshot = session.record('block');
    expect(snapshot.totalBlocks).toBe(20); // transition snapshot shows the trigger
    expect(snapshot.paused).toBe(true);
    expect(session.totalBlocks).toBe(0); // stored counter already reset
    expect(session.paused).toBe(true); // ...but Auto stays paused until approval
    session.resume();
    expect(session.paused).toBe(false);
    expect(session.totalBlocks).toBe(0);
  });

  it('no-verdict calls ask, never count as blocks, and deny at 10 in a row', async () => {
    const session = new AutoClassifierSession();
    session.record('block'); session.record('block');
    const classify = vi.fn(async () => { throw new Error('provider down'); });
    for (let i = 0; i < 9; i += 1) {
      const result = await resolveAutoDecision({
        decision: bashAsk({ mode: 'auto' }), settings: { mode: 'auto' }, input, classify, session,
      });
      expect(result.action).toBe('ask');
    }
    expect(session.consecutiveBlocks).toBe(2); // untouched by no-verdicts
    expect(session.totalBlocks).toBe(2);
    expect(session.consecutiveNoVerdict).toBe(9);
    const tenth = await resolveAutoDecision({
      decision: bashAsk({ mode: 'auto' }), settings: { mode: 'auto' }, input, classify, session,
    });
    expect(tenth.action).toBe('deny');
    expect(tenth.ruleId).toBe('auto:classifier-unavailable');
    expect(session.consecutiveNoVerdict).toBe(0); // next turn counts fresh
    // A verdict in between restarts the no-verdict streak.
    session.recordNoVerdict(); session.recordNoVerdict();
    session.record('allow');
    expect(session.consecutiveNoVerdict).toBe(0);
  });

  it('a persisted breaker store is authoritative and its failure never allows', async () => {
    const backing = new AutoClassifierSession();
    backing.record('block'); backing.record('block'); backing.record('block');
    const store = {
      load: async () => backing.snapshot(),
      recordVerdict: async (v: 'allow' | 'block') => backing.record(v),
      recordNoVerdict: async () => backing.recordNoVerdict(),
    };
    const classify = vi.fn(async () => ({ verdict: 'allow', reason: 'ok' }));
    const paused = await resolveAutoDecision({
      decision: bashAsk({ mode: 'auto' }), settings: { mode: 'auto' }, input, classify, breaker: store,
    });
    expect(paused.action).toBe('ask');
    expect(paused.classifierNotice).toBe('paused');
    expect(paused.ruleId).toBe('auto:classifier-paused');
    expect(classify).not.toHaveBeenCalled();

    const down = {
      load: async () => { throw new Error('db down'); },
      recordVerdict: async () => { throw new Error('db down'); },
      recordNoVerdict: async () => { throw new Error('db down'); },
    };
    const asked = await resolveAutoDecision({
      decision: bashAsk({ mode: 'auto' }), settings: { mode: 'auto' }, input, classify, breaker: down,
    });
    expect(asked.action).toBe('ask');

    const recordDown = {
      load: async () => new AutoClassifierSession().snapshot(),
      recordVerdict: async () => { throw new Error('db down'); },
      recordNoVerdict: async () => { throw new Error('db down'); },
    };
    // Allow verdict + unrecordable counters: ask, never execute.
    expect((await resolveAutoDecision({
      decision: bashAsk({ mode: 'auto' }), settings: { mode: 'auto' }, input, classify, breaker: recordDown,
    })).action).toBe('ask');
    // Block verdict + unrecordable counters: still blocked.
    expect((await resolveAutoDecision({
      decision: bashAsk({ mode: 'auto' }), settings: { mode: 'auto' }, input,
      classify: async () => ({ verdict: 'block', reason: 'risky' }), breaker: recordDown,
    })).action).toBe('deny');
  });

  it('a failed no-verdict record asks and is audited, never decided from the stale snapshot', async () => {
    const audit: ClassifierAuditRecord[] = [];
    const store = {
      // Stale snapshot already at the termination limit: if the
      // failed record fell through to the limit check, this would
      // deny on counts the store never confirmed.
      load: async () => ({
        consecutiveBlocks: 0, totalBlocks: 0, consecutiveNoVerdict: 10, paused: false,
      }),
      recordVerdict: async () => { throw new Error('db down'); },
      recordNoVerdict: async () => { throw new Error('db down'); },
    };
    const result = await resolveAutoDecision({
      decision: bashAsk({ mode: 'auto' }), settings: { mode: 'auto' }, input,
      classify: async () => { throw new Error('provider down'); },
      breaker: store,
      audit: record => audit.push(record),
    });
    expect(result.action).toBe('ask');
    expect(audit).toHaveLength(1);
    expect(audit[0].outcome).toBe('fallback-ask');
    expect(audit[0].reason).toContain('classifier circuit breaker record failed');
    expect(audit[0].reason).toContain('db down');
  });
});

describe('classifier settings', () => {
  it('workspace layers cannot set classifier config', () => {
    const stripped = stripWorkspaceEscalation({
      mode: 'auto',
      classifier: { enabled: false, allow: ['everything'] },
    });
    expect(stripped.classifier).toBeUndefined();
    expect(stripped.mode).toBeUndefined();
  });

  it('validates classifier config shape', () => {
    expect(parsePermissionSettings({ classifier: { model: 'm', timeoutMs: 5000, hardDeny: ['x'] } })).not.toBeNull();
    expect(parsePermissionSettings({ classifier: { timeoutMs: 5 } })).toBeNull();
    expect(parsePermissionSettings({ classifier: { hardDeny: [42] } })).toBeNull();
    expect(parsePermissionSettings({ classifier: 'off' })).toBeNull();
  });
});

describe('prompt and parsing', () => {
  it('isolates input: no reasoning or tool output fields exist to leak', () => {
    const prompt = buildClassifierPrompt(input, { hardDeny: ['touching prod'] });
    expect(prompt.user).toContain('npm test');
    expect(prompt.system).toContain('touching prod');
    expect(prompt.system).toContain('{"verdict":"allow"|"block"');
  });

  it('stage-1 parsing tolerates a reasoning prefix; only the trailing verdict decides', () => {
    expect(parseClassifierFilterVerdict('ALLOW')).toBe('allow');
    expect(parseClassifierFilterVerdict(
      'The user asked to run tests. This is ordinary development.\nALLOW')).toBe('allow');
    expect(parseClassifierFilterVerdict(
      '<think>I could allow this, but it downloads code.</think>\nBLOCK')).toBe('block');
    expect(parseClassifierFilterVerdict(
      'Reasoning first. {"verdict":"block","reason":"risky"}')).toBe('block');
    expect(parseClassifierFilterVerdict('sure, go ahead!')).toBeUndefined();
    expect(parseClassifierFilterVerdict('')).toBeUndefined();
    // Ordinary words, example JSON and negation inside reasoning are
    // not verdicts; only a trailing independent line or trailing
    // JSON object counts.
    expect(parseClassifierFilterVerdict(
      'This would normally allow ordinary work, so I will allow it.'))
      .toBeUndefined();
    expect(parseClassifierFilterVerdict(
      'For example {"verdict":"allow","reason":"x"} is the shape.\n'
      + 'But this downloads code, so I must not allow it.'))
      .toBeUndefined();
    expect(parseClassifierFilterVerdict(
      'I will not ALLOW this.')).toBeUndefined();
    expect(parseClassifierFilterVerdict(
      'ALLOW\nOn reflection, this is risky.')).toBeUndefined();
    expect(parseClassifierFilterVerdict(
      '<think>ALLOW</think>\nThis is risky.')).toBeUndefined();
    expect(parseClassifierVerdict(
      'Example: {"verdict":"allow"} then more reasoning'))
      .toBeUndefined();
    expect(parseClassifierVerdict(
      'Reasoning.\n{"verdict":"block","reason":"risky"}')?.verdict)
      .toBe('block');
    // Filter budget holds reasoning plus the verdict word.
    expect(buildClassifierPrompt(input, {}, 'filter').maxOutputTokens)
      .toBeGreaterThanOrEqual(256);
  });

  it('parses strict verdicts only', () => {
    expect(parseClassifierVerdict('```json\n{"verdict":"block","reason":"no"}\n```')?.verdict).toBe('block');
    expect(parseClassifierVerdict({ verdict: 'allow' })?.verdict).toBe('allow');
    expect(parseClassifierVerdict('{"verdict":"maybe"}')).toBeUndefined();
    expect(parseClassifierVerdict('allow')).toBeUndefined();
    expect(parseClassifierVerdict(null)).toBeUndefined();
  });
});

describe('two-stage review', () => {
  const settings: PermissionSettings = { mode: 'auto' };

  it('stage-1 ALLOW is final and never calls stage 2', async () => {
    const classify = vi.fn(async () => 'ALLOW');
    const audit: ClassifierAuditRecord[] = [];
    const result = await resolveAutoDecision({
      decision: bashAsk(settings), settings, input, classify, audit: r => audit.push(r),
    });
    expect(result.action).toBe('allow');
    expect(classify).toHaveBeenCalledTimes(1);
    expect(audit[0]).toMatchObject({ outcome: 'allow', stage: 1, stage1Verdict: 'allow' });
  });

  it('stage-1 BLOCK then stage-2 allow releases the action', async () => {
    const stages: string[] = [];
    const classify = vi.fn(async (_i: unknown, prompt: { stage: string }) => {
      stages.push(prompt.stage);
      return prompt.stage === 'filter' ? 'BLOCK' : { verdict: 'allow', reason: 'user asked for exactly this' };
    });
    const audit: ClassifierAuditRecord[] = [];
    const result = await resolveAutoDecision({
      decision: bashAsk(settings), settings, input, classify: classify as never, audit: r => audit.push(r),
    });
    expect(result.action).toBe('allow');
    expect(stages).toEqual(['filter', 'review']);
    expect(audit[0]).toMatchObject({ outcome: 'allow', stage: 2, stage1Verdict: 'block' });
  });

  it('stage-2 block denies with the review reason', async () => {
    const classify = async (_i: unknown, prompt: { stage: string }) =>
      prompt.stage === 'filter' ? 'BLOCK' : { verdict: 'block', reason: 'exfiltrates secrets' };
    const result = await resolveAutoDecision({
      decision: bashAsk(settings), settings, input, classify: classify as never,
    });
    expect(result.action).toBe('deny');
    expect(result.reason).toContain('exfiltrates secrets');
  });

  it('stage-2 failure after stage-1 BLOCK falls back to ask, not block or allow', async () => {
    const decision = bashAsk(settings);
    const audit: ClassifierAuditRecord[] = [];
    const classify = async (_i: unknown, prompt: { stage: string }) => {
      if (prompt.stage === 'filter') return 'BLOCK';
      throw new Error('provider down');
    };
    const result = await resolveAutoDecision({
      decision, settings, input, classify: classify as never, audit: r => audit.push(r),
    });
    expect(result).toMatchObject({ action: 'ask', classifierNotice: 'unavailable' });
    expect(audit[0]).toMatchObject({ outcome: 'fallback-ask', stage: 2, stage1Verdict: 'block' });
  });

  it('both stages share one timeout budget', async () => {
    const decision = bashAsk(settings);
    const slow: PermissionSettings = { mode: 'auto', classifier: { timeoutMs: 150 } };
    const classify = async (_i: unknown, prompt: { stage: string }) => {
      await new Promise(resolve => setTimeout(resolve, 120));
      return prompt.stage === 'filter' ? 'BLOCK' : { verdict: 'allow', reason: 'late' };
    };
    const started = Date.now();
    const result = await resolveAutoDecision({
      decision, settings: slow, input, classify: classify as never,
    });
    expect(result).toMatchObject({ action: 'ask', classifierNotice: 'timeout' });
    expect(Date.now() - started).toBeLessThan(300);
  });
});

describe('classifier default model mapping', () => {
  it('maps each cloud provider to a mid-tier model; local has none', () => {
    expect(resolveClassifierDefaultModel('anthropic')).toBe('claude-sonnet-5');
    expect(resolveClassifierDefaultModel('dashscope')).toBe('qwen-plus');
    expect(resolveClassifierDefaultModel('openai')).toBe('gpt-4o');
    expect(resolveClassifierDefaultModel('deepseek')).toBe('deepseek-flash');
    expect(resolveClassifierDefaultModel('gemini')).toBe('gemini-2.5-flash');
    expect(resolveClassifierDefaultModel('local')).toBeUndefined();
    expect(resolveClassifierDefaultModel('unknown')).toBeUndefined();
    expect(Object.keys(CLASSIFIER_DEFAULT_MODELS)).toHaveLength(5);
  });
});


describe('session-scoped circuit breakers (A10)', () => {
  it('accumulates across turns in one session, fresh in another', () => {
    const breakers = new ClassifierCircuitBreakers();
    const first = breakers.get('session-1', 1000);
    first.record('block');
    first.record('block');
    // A later turn (new policy instance) sees the same breaker.
    expect(breakers.get('session-1', 2000)).toBe(first);
    breakers.get('session-1', 3000).record('block');
    expect(first.paused).toBe(true);
    const other = breakers.get('session-2', 3000);
    expect(other).not.toBe(first);
    expect(other.paused).toBe(false);
  });

  it('expires after the idle TTL instead of pausing forever', () => {
    const breakers = new ClassifierCircuitBreakers(10, 1000);
    const session = breakers.get('s', 0);
    session.record('block'); session.record('block'); session.record('block');
    expect(session.paused).toBe(true);
    const fresh = breakers.get('s', 1001);
    expect(fresh).not.toBe(session);
    expect(fresh.paused).toBe(false);
  });

  it('bounds the registry with LRU eviction', () => {
    const breakers = new ClassifierCircuitBreakers(2, 60_000);
    const a = breakers.get('a', 0);
    breakers.get('b', 1);
    expect(breakers.get('a', 2)).toBe(a);
    breakers.get('c', 3);
    expect(breakers.size).toBe(2);
    expect(breakers.get('a', 4)).toBe(a);
  });
});
