import { describe, expect, it } from 'vitest';
import { resolvePlanReview, reviewDigest } from './planReview.js';
import { transitionPlanningRestriction, type SessionPermissionContext } from './permissions/permissionUpdate.js';

const text = 'Inspect and implement the approved changes.';
const digest = reviewDigest('run', 'review', text);
const pending = { runId: 'run', reviewId: 'review', plan: { text, digest },
  reviewPending: true, planOnly: false, isSubagent: false };
const approve = { status: 'answered' as const, answers: { digest, decision: 'approve' } };

describe('Core planning review', () => {
  it('distinguishes approval, revision and cancellation', () => {
    expect(resolvePlanReview({ ...pending, response: approve })).toEqual({ ok: true, decision: 'approve' });
    expect(resolvePlanReview({ ...pending, response: { status: 'answered', answers: { digest, decision: 'revise', feedback: 'More tests' } } })).toEqual({ ok: true, decision: 'revise' });
    expect(resolvePlanReview({ ...pending, response: { status: 'dismissed' } })).toEqual({ ok: true, decision: 'cancel' });
  });
  it('rejects changed content, cross-run/revision approvals, and restricted or inactive reviews', () => {
    for (const patch of [{ runId: 'other' }, { reviewId: 'other' }, { plan: { text: 'Changed', digest } },
      { reviewPending: false }, { planOnly: true }, { isSubagent: true }]) {
      expect(resolvePlanReview({ ...pending, ...patch, response: approve })).toEqual({ ok: false, reason: 'stale' });
    }
  });
  it('rejects forged, malformed and ambiguous decisions', () => {
    for (const answers of [{ digest: 'old', decision: 'approve' }, { digest, decision: 'revise' },
      { digest, decision: 'revise', feedback: ' ' }, { digest, decision: 'approve', feedback: 'change' },
      { digest, decision: 'approve', grant: true }, { digest, decision: 'allow' }]) {
      expect(resolvePlanReview({ ...pending, response: { status: 'answered', answers } })).toEqual({ ok: false, reason: 'invalid' });
    }
  });
  it('preserves the selected permission mode during both planning transitions', () => {
    const state: SessionPermissionContext = { settings: { mode: 'auto' }, additionalWorkingDirectories: new Map() };
    const entered = transitionPlanningRestriction(state, 'enter');
    expect(entered.planning).toBe(true);
    expect(entered.settings).toBe(state.settings);
    expect(() => transitionPlanningRestriction(entered, 'enter')).toThrow();
    const exited = transitionPlanningRestriction(entered, 'exit');
    expect(exited.planning).toBe(false);
    expect(exited.settings).toBe(state.settings);
    expect(() => transitionPlanningRestriction(exited, 'exit')).toThrow();
  });
});
