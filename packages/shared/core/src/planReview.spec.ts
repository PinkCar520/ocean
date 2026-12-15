import { describe, expect, it } from 'vitest';
import { EnterPlanModeTool, enterPlanModeResultMessage } from './planning/EnterPlanModeTool/EnterPlanModeTool.js';
import { resolvePlanReview, reviewDigest } from './planReview.js';
import { planningTransitionBlock, transitionPlanningRestriction, type SessionPermissionContext } from './permissions/permissionUpdate.js';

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

describe('EnterPlanMode tool and transition guard', () => {
  const input = { direction: 'enter' as const, planning: false, dontAsk: false, activeSession: true,
    invalidPolicy: false, managedRulesOnly: false, managedMode: false };
  it('rejects unavailable, noninteractive and duplicate transitions', () => {
    expect(planningTransitionBlock(input)).toBeUndefined();
    for (const patch of [{ activeSession: false }, { invalidPolicy: true }, { managedRulesOnly: true },
      { managedMode: true }, { dontAsk: true }, { planning: true }])
      expect(planningTransitionBlock({ ...input, ...patch })).toBeDefined();
  });
  it('only exits an active planning restriction', () => {
    const exiting = { ...input, direction: 'exit' as const, planning: true };
    expect(planningTransitionBlock(exiting)).toBeUndefined();
    expect(planningTransitionBlock({ ...exiting, planning: false })).toBe('You are not in Plan mode.');
    expect(planningTransitionBlock({ ...input, planning: true })).toBe('Already in Plan mode.');
  });
});

it('uses the reference ambiguity guidance and accepts no model-supplied authority', () => {
  expect(EnterPlanModeTool.description).toContain('genuine ambiguity');
  expect(EnterPlanModeTool.description).toContain('straightforward even if it touches multiple files');
  expect(EnterPlanModeTool.inputSchema.safeParse({}).success).toBe(true);
  expect(EnterPlanModeTool.inputSchema.safeParse({ approved: true }).success).toBe(false);
  expect(EnterPlanModeTool.requiresApproval).toBe(true);
  const message = enterPlanModeResultMessage('/private/plan.md');
  expect(message).toContain('/private/plan.md');
  expect(message).toContain('Do not write or edit any other file');
});

import { AskUserQuestionTool } from './planning/AskUserQuestionTool/AskUserQuestionTool.js';
import { ExitPlanModeV2Tool, exitPlanModeResultMessage } from './planning/ExitPlanModeTool/ExitPlanModeV2Tool.js';

it('requires actual host answers and a trusted plan file', () => {
  const questions = [{ question: 'Which target?', header: 'Target', options: [
    { label: 'UI', description: 'Update UI' }, { label: 'API', description: 'Update API' },
  ] }];
  expect(AskUserQuestionTool.inputSchema.safeParse({ questions }).success).toBe(true);
  expect(AskUserQuestionTool.inputSchema.safeParse({ questions, answers: { 'Which target?': 'UI' } }).success).toBe(false);
  expect(AskUserQuestionTool.inputSchema.safeParse({ questions: [...questions, ...questions] }).success).toBe(false);
  expect(ExitPlanModeV2Tool.inputSchema.safeParse({ plan: 'injected' }).success).toBe(false);
  expect(exitPlanModeResultMessage('Approved text', '/private/plan.md', 'auto')).toContain('Approved text');
});

import { createInteractiveAskUserQuestionTool, resolveUserQuestions } from './planning/AskUserQuestionTool/AskUserQuestionTool.js';

it('binds exact question answers to a single live invocation and policy epoch', async () => {
  const signal = new AbortController();
  let session = 's', epoch = 'v1';
  const host = createInteractiveAskUserQuestionTool({
    sessionId: 's', currentSessionId: () => session, signal: signal.signal,
    policy: { evaluate: () => 'allow', getPolicyVersion: () => epoch, getMode: () => 'manual' as const },
  });
  const input = { questions: [{ question: 'Which targets?', header: 'Targets', multiSelect: true,
    options: [{ label: 'A', description: 'First' }, { label: 'B', description: 'Second' }] }] };
  const response = { status: 'answered', answers: { 'Which targets?': ['A', 'B'] } };
  const ctx = { runId: 'r', invocationId: 'q', toolName: 'AskUserQuestion', input };
  expect(host.tool.requiresApproval).toBe(true);
  expect(await host.tool.execute(input, { toolCallId: 'q' })).toHaveProperty('error');
  expect(resolveUserQuestions(input, { status: 'answered', answers: { 'Which targets?': ['A', 'A'] } })).toBeUndefined();
  expect(resolveUserQuestions(input, { status: 'answered', answers: { 'Which targets?': ['C'] } })).toBeUndefined();
  expect(resolveUserQuestions(input, { status: 'answered', answers: { 'Which targets?': 'Custom target' } })).toBeDefined();
  expect(host.recordAnswer(ctx, epoch, response)).toBe(true);
  expect(host.recordAnswer(ctx, epoch, response)).toBe(false);
  expect(await host.tool.execute(input, { toolCallId: 'q' })).toEqual(response);
  expect(await host.tool.execute(input, { toolCallId: 'q' })).toHaveProperty('error');
  expect(host.recordAnswer({ ...ctx, invocationId: 'changed' }, epoch, response)).toBe(true);
  epoch = 'v2';
  expect(await host.tool.execute(input, { toolCallId: 'changed' })).toHaveProperty('error');
  session = 'other';
  expect(host.recordAnswer(ctx, epoch, response)).toBe(false);
});

import { canAskUserQuestion } from './planning/AskUserQuestionTool/AskUserQuestionTool.js';

it('uses the same live question authorization in inline and durable hosts', () => {
  const input = { activeSession:true, mode:'auto' as const, action:'ask' as const, policyVersion:'v1', expectedVersion:'v1' };
  expect(canAskUserQuestion(input)).toBe(true);
  expect(canAskUserQuestion({ ...input, mode:'manual' })).toBe(true);
  expect(canAskUserQuestion({ ...input, autoPolicies:{ dontAsk:true } })).toBe(false);
  expect(canAskUserQuestion({ ...input, mode:'manual', autoPolicies:{ dontAsk:true } })).toBe(true);
  expect(canAskUserQuestion({ ...input, action:'deny' })).toBe(false);
  expect(canAskUserQuestion({ ...input, activeSession:false })).toBe(false);
  expect(canAskUserQuestion({ ...input, policyVersion:'v2' })).toBe(false);
  expect(canAskUserQuestion({ ...input, mode:'unknown-value' as never })).toBe(false);
});
