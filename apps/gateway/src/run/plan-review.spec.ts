import { createPlanReview } from './plan-review';
import { RunService } from './run.service';
import { runInquirySchema, storedInquirySchema } from './run-inquiry';

function fixture() {
  const call = createPlanReview('r','Inspect and test the changes.');
  const step = { id: 'step', input: call, status: 'started', output: undefined };
  const tx = {
    agentRun: {
      findFirst: jest.fn().mockResolvedValue({ status:'waiting_for_input', priority:'interactive',
        metadata:{ sessionId:'s', interactionMode:'auto', reviewBeforeExecution:true } }),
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
    metadata:{interactionMode:'auto',sessionId:'s',reviewBeforeExecution:false,approvedPlanDigest:digest}}}));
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
