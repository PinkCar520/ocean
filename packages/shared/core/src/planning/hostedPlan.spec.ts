import { describe, expect, it } from 'vitest';
import { createHostedPlan, readHostedPlan, applyHostedPlanFileTool } from './hostedPlan.js';

describe('durable private plan document', () => {
  it('binds exact identity and restores validated revisions', () => {
    const plan = createHostedPlan('r', 's', 'policy');
    const written = applyHostedPlanFileTool(plan, 'Write', { path: plan.path, content: 'A\nB' });
    const next = readHostedPlan(written.plan, 'r', 's');
    expect(next.revision).toBe(1);
    expect(applyHostedPlanFileTool(next, 'Read', { file_path: plan.path, offset: 2 }).result.data).toMatchObject({ content: 'B' });
    expect(() => readHostedPlan(next, 'other', 's')).toThrow();
    expect(() => readHostedPlan(next, 'r', 'other')).toThrow();
    expect(() => readHostedPlan({ ...next, content: 'forged' }, 'r', 's')).toThrow();
    expect(() => applyHostedPlanFileTool(next, 'Write', { path: '/workspace/real', content: 'x' })).toThrow();
    const edited = applyHostedPlanFileTool(next, 'Edit', { path: next.path, old_string: 'B', new_string: 'C' });
    expect(edited.plan.content).toBe('A\nC');
    expect(edited.plan.digest).not.toBe(next.digest);
    expect(edited.plan.revision).toBe(2);
  });
});

import { hostedPlanningTransitionBlock, resolveHostedPlanEntry, resolveHostedPlanReview, hostedPlanAccessBlock } from './hostedPlanLifecycle.js';
import { PLAN_ENTRY_QUESTION, PLAN_ENTRY_APPROVE, PLAN_ENTRY_DECLINE } from './hostedPlan.js';
import { reviewDigest } from '../planReview.js';
import type { PermissionDecision } from '../permission-policy.js';

describe('shared durable planning lifecycle', () => {
  const decision: PermissionDecision = { action: 'ask', reason: 'interactive consent', source: 'mode', policyVersion: 'v1' };
  const context = { metadata: { sessionId: 's', chatUserMessageId: 'm' }, isSubagent: false, unrestricted: true };
  const entry = { runId: 'r', context, policy: { mode: 'auto' as const }, decision, expectedVersion: 'v1',
    response: { status: 'answered' as const, answers: { [PLAN_ENTRY_QUESTION]: PLAN_ENTRY_APPROVE } } };
  it('requires a live interactive root and exact policy epoch', () => {
    expect(resolveHostedPlanEntry(entry)).toMatchObject({ ok: true, decision: 'enter', plan: { sessionId: 's', revision: 0 } });
    expect(resolveHostedPlanEntry({ ...entry, policy: { mode: 'manual' } })).toMatchObject({ ok: true, decision: 'enter' });
    expect(resolveHostedPlanEntry({ ...entry, policy: { mode: 'auto', autoPolicies: { dontAsk: true } } })).toMatchObject({ ok: false });
    expect(resolveHostedPlanEntry({ ...entry, expectedVersion: 'old' })).toMatchObject({ ok: false });
    expect(resolveHostedPlanEntry({ ...entry, context: { ...context, isSubagent: true } })).toMatchObject({ ok: false });
    expect(resolveHostedPlanEntry({ ...entry, context: { ...context, unrestricted: false } })).toMatchObject({ ok: false });
    expect(resolveHostedPlanEntry({ ...entry, response: { status: 'answered', answers: { [PLAN_ENTRY_QUESTION]: PLAN_ENTRY_DECLINE } } })).toEqual({ ok: true, decision: 'decline' });
  });
  it('validates review content, policy and invocation without releasing the restriction on revise', () => {
    const plan = applyHostedPlanFileTool(createHostedPlan('r', 's', 'v1'), 'Write', {
      path: createHostedPlan('r', 's', 'v1').path, content: 'Plan A',
    }).plan;
    const active = { ...context, metadata: { ...context.metadata, reviewBeforeExecution: true, hostedPlan: plan } };
    const digest = reviewDigest('r', 'review', 'Plan A');
    const input = { runId: 'r', reviewId: 'review', context: active, review: { text: 'Plan A', digest },
      response: { status: 'answered' as const, answers: { decision: 'approve', digest } }, policy: { mode: 'auto' as const }, decision };
    expect(resolveHostedPlanReview(input)).toEqual({ ok: true, decision: 'approve' });
    expect(resolveHostedPlanReview({ ...input, reviewId: 'old' })).toMatchObject({ ok: false });
    expect(resolveHostedPlanReview({ ...input, policy: { mode: 'manual' } })).toMatchObject({ ok: true, decision: 'approve' });
    expect(resolveHostedPlanReview({ ...input, decision: { ...decision, policyVersion: 'v2' } })).toMatchObject({ ok: false });
    expect(resolveHostedPlanReview({ ...input, response: { status: 'answered', answers: { decision: 'revise', digest, feedback: 'Add tests' } } })).toEqual({ ok: true, decision: 'revise' });
    expect(hostedPlanAccessBlock(active, plan, { ...decision, source: 'rule' })).toBeDefined();
    expect(hostedPlanningTransitionBlock(active, 'enter', { mode: 'auto' }, decision)).toBeDefined();
  });
});

import { initializeExplicitHostedPlan } from './hostedPlanLifecycle.js';

it('enters the canonical document lifecycle from explicit review without authorizing implementation', () => {
  const metadata = { sessionId: 's', chatUserMessageId: 'm', reviewBeforeExecution: true };
  const context = { metadata, isSubagent: false, unrestricted: true };
  const decision: PermissionDecision = { action: 'ask', reason: 'review', source: 'mode', policyVersion: 'v1' };
  const input = { runId: 'r', context, policy: { mode: 'auto' as const }, decision };
  const plan = initializeExplicitHostedPlan(input);
  expect(plan).toMatchObject({ runId: 'r', sessionId: 's', revision: 0, content: null, digest: null });
  expect(initializeExplicitHostedPlan({ ...input, policy: { mode: 'manual' } })).toEqual(plan);
  expect(initializeExplicitHostedPlan({ ...input, policy: { mode: 'auto', autoPolicies: { dontAsk: true } } })).toBeUndefined();
  expect(initializeExplicitHostedPlan({ ...input, context: { ...context, unrestricted: false } })).toBeUndefined();
  expect(initializeExplicitHostedPlan({ ...input, context: { ...context, metadata: { ...metadata, nonInteractive: true } } })).toBeUndefined();
  expect(initializeExplicitHostedPlan({ ...input, context: { ...context, metadata: { ...metadata, hostedPlan: plan } } })).toBeUndefined();
  expect(initializeExplicitHostedPlan({ ...input, decision: { ...decision, action: 'deny' } })).toBeUndefined();
});

// Mode selection is not review consent: the same digest stays pending while
// explicit denial, policy drift and non-interactive contexts stay blocked.
import { selectHostedPlanReviewMode } from './hostedPlanLifecycle.js';
it('validates a durable mode switch without changing the exact plan',()=>{
  const original=createHostedPlan('r','s','v1');
  const plan=applyHostedPlanFileTool(original,'Write',{path:original.path,content:'Plan A'}).plan;
  const context={metadata:{sessionId:'s',chatUserMessageId:'m',reviewBeforeExecution:true,hostedPlan:plan,interactionMode:'manual'},isSubagent:false,unrestricted:true};
  const review={text:'Plan A',digest:reviewDigest('r','review','Plan A')};
  const decision:PermissionDecision={action:'ask',source:'mode',reason:'review',policyVersion:'v1'};
  const input={runId:'r',reviewId:'review',context,review,policy:{mode:'manual' as const},decision,selection:'auto'};
  expect(selectHostedPlanReviewMode(input)).toEqual({ok:true,interactionMode:'auto'});
  expect(context.metadata.interactionMode).toBe('manual');
  expect(context.metadata.hostedPlan).toEqual(plan);
  expect(selectHostedPlanReviewMode({...input,reviewId:'stale'})).toMatchObject({ok:false});
  expect(selectHostedPlanReviewMode({...input,decision:{...decision,policyVersion:'v2'}})).toMatchObject({ok:false});
  expect(selectHostedPlanReviewMode({...input,context:{...context,metadata:{...context.metadata,nonInteractive:true}}})).toMatchObject({ok:false});
});
