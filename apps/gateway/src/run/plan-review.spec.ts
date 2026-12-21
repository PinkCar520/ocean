import { createPlanReview } from './plan-review';
import { RunService } from './run.service';
import { runInquirySchema, storedInquirySchema, createPlanEntry } from './run-inquiry';
import { createHostedPlan, applyHostedPlanFileTool, PLAN_ENTRY_QUESTION, PLAN_ENTRY_APPROVE, PLAN_ENTRY_DECLINE } from '@ocean/core';

function fixture() {
  const call = createPlanReview('r','Inspect and test the changes.');
  const step = { id: 'step', input: call, status: 'started', output: undefined };
  const tx = {
    agentRun: {
      findFirst: jest.fn().mockResolvedValue({ status:'waiting_for_input', priority:'interactive',
        metadata:{ sessionId:'s', interactionMode:'auto',interactionModeSource:'session', reviewBeforeExecution:true } }),
      updateMany: jest.fn().mockResolvedValue({count:1}),
    },
    runStep: { findFirst: jest.fn().mockResolvedValue(step), updateMany: jest.fn().mockResolvedValue({count:1}) },
    runEvent: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn() },
  };
  const outbox = { enqueueRunRequested: jest.fn() };
  const service = new RunService({$transaction: async (cb: any) => cb(tx)} as never, outbox as never, {} as never, {} as never, {} as never);
  const answer = (answers?: Record<string,string>) => service.answerInquiry('r','user',call.id,answers ? {status:'answered',answers} : {status:'dismissed'});
  return { call, step, tx, outbox, service, answer, digest:call.input.planReview.digest };
}

it('keeps host review payloads out of the model schema and binds each revision separately', () => {
  const {call, digest} = fixture();
  expect(runInquirySchema.safeParse(call.input).success).toBe(false);
  expect(storedInquirySchema.parse(call.input)).toEqual(call.input);
  expect(createPlanReview('r',call.input.planReview.text).input.planReview.digest).not.toBe(digest);
  expect(() => createPlanReview('r','   ')).toThrow();
});

it('rejects stale or modified versions and failed concurrent claims', async () => {
  const {call, tx, answer, digest, outbox} = fixture();
  await expect(answer({digest:'old',decision:'approve'})).rejects.toThrow('Invalid plan');
  await expect(answer({digest,decision:'revise'})).rejects.toThrow('Invalid plan');
  tx.runStep.updateMany.mockResolvedValueOnce({count:0});
  await expect(answer({digest,decision:'approve'})).rejects.toThrow('no longer pending');
  call.input.planReview.text = 'Changed';
  await expect(answer({digest,decision:'approve'})).rejects.toThrow('changed');
  expect(outbox.enqueueRunRequested).not.toHaveBeenCalled();
});

it('approves only this version, preserves the selection and queues once', async () => {
  const {tx, answer, digest, step, outbox} = fixture();
  const answers = {digest,decision:'approve'};
  await answer(answers);
  expect(tx.agentRun.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:{status:'queued',
    metadata:{interactionMode:'auto',interactionModeSource:'session',sessionId:'s',reviewBeforeExecution:false,approvedPlanDigest:digest}}}));
  Object.assign(step,{status:'succeeded',output:{answers,status:'answered'}});
  await answer(answers);
  await expect(answer({digest,decision:'revise',feedback:'more tests'})).rejects.toThrow('already reviewed');
  expect(outbox.enqueueRunRequested).toHaveBeenCalledTimes(1);
});

it('requests a revision without lifting the current restriction', async () => {
  const {tx, answer, digest} = fixture();
  await answer({digest,decision:'revise',feedback:'Include rollback'});
  expect(tx.agentRun.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:{status:'queued'}}));
});

it('cancels through the existing Run cancellation path without enqueueing execution', async () => {
  const {service, tx, answer, outbox} = fixture();
  const cancel = jest.spyOn(service,'cancelInTransaction').mockResolvedValue(0);
  await answer();
  expect(cancel).toHaveBeenCalledWith(tx,'r','user');
  expect(outbox.enqueueRunRequested).not.toHaveBeenCalled();
});

it('rejects client-supplied evidence of approval', async () => {
  const { service, tx, digest } = fixture();
  await expect(service.createInTransaction(tx as never, 'user',
    { metadata: { approvedPlanDigest: digest } } as never, { id: 's', type: 'personal' }))
    .rejects.toThrow('assigned by the host');
});

describe('canonical hosted plan transitions', () => {
  const policyVersion = 'policy-v1';
  const initial = { sessionId: 's', chatUserMessageId: 'm', interactionMode: 'auto', interactionModeSource: 'session' };
  function hostedFixture(call: { id: string; name: string; input: Record<string, unknown> }, metadata: Record<string, unknown>) {
    const tx = {
      agentRun: { findFirst: jest.fn().mockResolvedValue({ status: 'waiting_for_input', priority: 'interactive', metadata }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      runStep: { findFirst: jest.fn().mockResolvedValue({ id: 'step', input: call, status: 'started' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      runEvent: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn() },
    };
    const permissions = { ensureUserPolicy: jest.fn().mockResolvedValue({}), getPlanPolicyVersion: jest.fn().mockReturnValue(policyVersion), evaluateToolDecision: jest.fn().mockReturnValue({ action: 'ask', policyVersion }), getMode: jest.fn().mockReturnValue('auto'), getAutoPolicies: jest.fn().mockReturnValue(undefined) };
    const outbox = { enqueueRunRequested: jest.fn() };
    const service = new RunService({ $transaction: async (cb: any) => cb(tx) } as never, outbox as never,
      {} as never, {} as never, {} as never, permissions as never);
    return { tx, service, permissions, outbox, answer: (answers: Record<string, string>) =>
      service.answerInquiry('r', 'user', call.id, { status: 'answered', answers }) };
  }
  it('requires a real entry decision before creating the document and restriction', async () => {
    const call = { id: 'enter', name: 'EnterPlanMode', input: createPlanEntry(policyVersion) };
    const { tx, answer, outbox } = hostedFixture(call, initial);
    await expect(answer({ [PLAN_ENTRY_QUESTION]: 'fake' })).rejects.toThrow('Invalid plan entry');
    expect(outbox.enqueueRunRequested).not.toHaveBeenCalled();
    await answer({ [PLAN_ENTRY_QUESTION]: PLAN_ENTRY_APPROVE });
    expect(tx.agentRun.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: {
      status: 'queued', metadata: { ...initial, reviewBeforeExecution: true, hostedPlan: createHostedPlan('r', 's', policyVersion) },
    } }));
  });
  it('declines entry without mutating permission policy or creating a plan', async () => {
    const { tx, answer } = hostedFixture({ id: 'enter', name: 'EnterPlanMode', input: createPlanEntry(policyVersion) }, initial);
    await answer({ [PLAN_ENTRY_QUESTION]: PLAN_ENTRY_DECLINE });
    expect(tx.agentRun.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'queued' } }));
  });
  it('rejects drifted entry policy and client-assigned plan state', async () => {
    const { service, tx, answer, permissions, outbox } = hostedFixture({ id: 'enter', name: 'EnterPlanMode', input: createPlanEntry(policyVersion) }, initial);
    permissions.getPlanPolicyVersion.mockReturnValue('changed');
    await expect(answer({ [PLAN_ENTRY_QUESTION]: PLAN_ENTRY_APPROVE })).rejects.toThrow('permission changed');
    await expect(service.createInTransaction(tx as never, 'user',
      { metadata: { hostedPlan: createHostedPlan('r', 's', policyVersion) } } as never, { id: 's', type: 'personal' }))
      .rejects.toThrow('assigned by the host');
    expect(outbox.enqueueRunRequested).not.toHaveBeenCalled();
  });
  it('exits only with the exact saved private draft and restores the selected policy', async () => {
    const empty = createHostedPlan('r', 's', policyVersion);
    const plan = applyHostedPlanFileTool(empty, 'Write', { path: empty.path, content: 'Implement and test' }).plan;
    const call = { ...createPlanReview('r', plan.content!, 'exit'), name: 'ExitPlanMode' };
    const metadata = { ...initial, hostedPlan: plan, reviewBeforeExecution: true };
    const { tx, answer, outbox } = hostedFixture(call, metadata);
    await expect(answer({ digest: 'stale', decision: 'approve' })).rejects.toThrow('Invalid plan');
    const revised = applyHostedPlanFileTool(plan, 'Write', { path: plan.path, content: 'Revised draft' }).plan;
    const stale = hostedFixture(call, { ...metadata, hostedPlan: revised });
    await expect(stale.answer({ digest: call.input.planReview.digest, decision: 'approve' })).rejects.toThrow('changed');
    await answer({ digest: call.input.planReview.digest, decision: 'approve' });
    expect(tx.agentRun.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: {
      status: 'queued', metadata: { ...initial, reviewBeforeExecution: false, approvedPlanDigest: call.input.planReview.digest },
    } }));
    expect(outbox.enqueueRunRequested).toHaveBeenCalledTimes(1);
  });
});

it('does not release an unattended legacy review into execution', async () => {
  const {tx, answer, digest, outbox} = fixture();
  tx.agentRun.findFirst.mockResolvedValue({status:'waiting_for_input',priority:'interactive',
    metadata:{sessionId:'s',interactionMode:'auto',interactionModeSource:'session',reviewBeforeExecution:true,nonInteractive:true}});
  await expect(answer({digest,decision:'approve'})).rejects.toThrow('unattended');
  expect(outbox.enqueueRunRequested).not.toHaveBeenCalled();
});
