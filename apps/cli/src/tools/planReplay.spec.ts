import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  applyHostedPlanFileTool, createInteractivePlanModeTools, PlanFile,
  PLAN_ENTRY_APPROVE, PLAN_ENTRY_QUESTION, readHostedPlan, resolveHostedPlanEntry,
  resolveHostedPlanReview, reviewDigest,
} from '@ocean/core';
import { PermissionPolicy } from '@ocean/local-tools/utils/permission-policy.js';

it.each(['manual', 'auto'] as const)('replays the same review decisions through CLI and durable Core in %s', async mode => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-review-replay-'));
  try {
    const home = join(root, 'home');
    await mkdir(home);
    const policy = new PermissionPolicy(root, home, { mode, sessionId: 's' });
    const bind = () => createInteractivePlanModeTools({
      planFile: new PlanFile(root, 's', root), policy, sessionId: 's',
      currentSessionId: () => 's', signal: new AbortController().signal,
    });
    const cli = bind();
    const enter = { runId: 'r', invocationId: 'enter', toolName: 'EnterPlanMode', input: {} };
    expect(cli.recordApproval(enter, policy.getPolicyVersion())).toBe(true);
    expect(await cli.tools.EnterPlanMode.execute({}, {toolCallId:'enter'})).toMatchObject({ data:{mode} });
    const decision = { action:'ask' as const, reason:'review', source:'mode' as const, policyVersion:'v1' };
    const context = { metadata:{sessionId:'s',chatUserMessageId:'m'}, unrestricted:true, isSubagent:false };
    const entry = resolveHostedPlanEntry({runId:'r', context, policy:{mode}, decision, expectedVersion:'v1',
      response:{status:'answered', answers:{[PLAN_ENTRY_QUESTION]:PLAN_ENTRY_APPROVE}}});
    if (!entry.ok || entry.decision !== 'enter') throw Error('Durable entry rejected');
    let plan = entry.plan;
    const file = new PlanFile(root, 's', root);
    for (const action of ['revise', 'cancel', 'approve'] as const) {
      const text = action === 'revise' ? 'Inspect' : 'Inspect and test';
      if (plan.content !== text) {
        await file.write(text, file.read()?.digest, () => {});
        plan = applyHostedPlanFileTool(plan,'Write',{path:plan.path,content:text}).plan;
      }
      const restored = readHostedPlan(JSON.parse(JSON.stringify(plan)), 'r','s');
      const native = bind();
      expect(native.reviewPlan()?.content).toBe(restored.content);
      expect(policy.evaluate('file_edit',{path:'src.ts'})).toBe('deny');
      const digest = reviewDigest('r', action, text);
      const response = action === 'cancel' ? { status:'dismissed' as const } : {
        status:'answered' as const, answers: action === 'revise'
          ? {decision:action,digest,feedback:'Add tests'} : {decision:action,digest},
      };
      const durable = resolveHostedPlanReview({runId:'r', reviewId:action, review:{text,digest}, policy:{mode}, decision, response,
        context:{...context,metadata:{...context.metadata,reviewBeforeExecution:true,hostedPlan:restored}}});
      expect(durable).toEqual({ok:true,decision:action});
      const call = {...enter,toolName:'ExitPlanMode',invocationId:action};
      const recorded = native.recordApproval(call,policy.getPolicyVersion(call.toolName),native.reviewPlan(),response);
      expect(recorded).toBe(action !== 'cancel');
      const result = await native.tools.ExitPlanMode.execute({}, {toolCallId:action});
      if (!recorded) expect(result).toHaveProperty('error');
      else expect(result).toHaveProperty('data');
      expect(policy.isPlanning()).toBe(action !== 'approve');
      expect(policy.getSelectedMode()).toBe(mode);
      expect(await native.tools.ExitPlanMode.execute({}, {toolCallId:action})).toHaveProperty('error');
    }
  } finally { await rm(root,{recursive:true,force:true}); }
});
