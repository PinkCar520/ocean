import { describe, expect, it } from 'vitest';

import { createRunRequestSchema, leasedRunJobSchema, oloAgentTurnSchema, runEventSchema, runSnapshotSchema } from './index.js';

describe('run contracts', () => {
  it('accepts a scoped create-run request', () => {
    expect(
      createRunRequestSchema.parse({
        space: { id: 'space_1', type: 'work' },
        input: 'Summarize the project status',
      }),
    ).toEqual({
      space: { id: 'space_1', type: 'work' },
      input: 'Summarize the project status',
    });
  });

  it('rejects unknown fields at the service boundary', () => {
    expect(() =>
      createRunRequestSchema.parse({
        space: { id: 'space_1', type: 'life' },
        input: 'Plan a run',
        privileged: true,
      }),
    ).toThrow();
  });

  it('round-trips a sequenced run event', () => {
    const event = {
      id: 'event_1',
      runId: 'run_1',
      sequence: 0,
      occurredAt: '2026-09-14T10:18:03+08:00',
      type: 'run.status_changed',
      status: 'running',
    };

    expect(runEventSchema.parse(event)).toEqual(event);
  });

  it('validates a persisted run snapshot', () => {
    const occurredAt = '2026-09-14T10:18:03+08:00';
    const snapshot = {
      run: {
        id: 'run_1',
        userId: 'user_1',
        space: { id: 'space_1', type: 'code' },
        input: 'Review the repository',
        status: 'queued',
        priority: 'interactive',
        idempotencyKey: null,
        metadata: null,
        createdAt: occurredAt,
        updatedAt: occurredAt,
      },
      events: [{ id: 'event_1', runId: 'run_1', sequence: 0, occurredAt, type: 'run.created', status: 'queued' }],
    };

    expect(runSnapshotSchema.parse(snapshot)).toEqual(snapshot);
  });

  it('validates the versioned worker message envelope', () => {
    const job = {
      id: 'outbox_1',
      topic: 'run.requested',
      payload: { version: 1, runId: 'run_1', userId: 'user_1' },
      attempts: 1,
      lockedAt: '2026-09-14T04:30:00.000Z',
    };

    expect(leasedRunJobSchema.parse(job)).toEqual(job);
  });
});

describe('device turn contracts', () => {
  const identity = {
    subjectId: 'person_1',
    sourceBodyId: 'iphone_1',
    sessionId: 'session_1',
    turnId: '00000000-0000-4000-8000-000000000001',
  };

  it('normalizes a voice transcript turn', () => {
    expect(oloAgentTurnSchema.parse({ ...identity, transcript: 'hello' })).toEqual({
      kind: 'voice', ...identity, text: 'hello', intentId: undefined,
    });
  });

  it('normalizes a non-voice Intent turn to the same Run input shape', () => {
    expect(oloAgentTurnSchema.parse({
      kind: 'intent',
      ...identity,
      intent: { id: 'task_1', subjectId: 'person_1', rawIntent: 'remind me at nine' },
    })).toEqual({
      kind: 'intent', ...identity, text: 'remind me at nine', intentId: 'task_1',
    });
  });

  it('rejects an Intent for a different subject and unknown fields', () => {
    expect(oloAgentTurnSchema.safeParse({
      kind: 'intent',
      ...identity,
      intent: { id: 'task_1', subjectId: 'person_2', rawIntent: 'remind me' },
    }).success).toBe(false);
    expect(oloAgentTurnSchema.safeParse({
      ...identity, transcript: 'hello', toolNames: ['echo'],
    }).success).toBe(false);
  });
});
