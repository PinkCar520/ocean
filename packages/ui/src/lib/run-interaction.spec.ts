import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerInquiry, createResponseGate, decideApproval, formatApprovalCountdown, selectPlanReviewMode, interactionPath, latestRunEvent, responseKey, startInteractionRecovery,
  type InteractionApi, type RunApproval, type RunInteraction } from './run-interaction';

const approval: RunApproval = { id:'a/1',runId:'r?1',toolName:'fixture',args:{} };
const interaction: RunInteraction = {kind:'approval',data:approval};
const client = (get: ReturnType<typeof vi.fn>, post = vi.fn()) => ({get,post} as unknown as InteractionApi);
afterEach(()=>vi.useRealTimers());

describe('run interaction protocol',()=>{
  it('encodes the session and branch; a terminal null event clears the previous interaction',()=>{
    expect(interactionPath('s/1','l?')).toBe('/api/chat/sessions/s%2F1/pending-interaction?leafId=l%3F');
    expect(interactionPath(null,null)).toBeNull();
    const event={type:'data-run-approval',data:approval};
    expect(latestRunEvent([event,{type:'other'}],'data-run-approval')).toEqual(approval);
    expect(latestRunEvent([event,{type:'data-run-approval',data:null}],'data-run-approval')).toBeNull();
  });
  it('posts the existing Gateway protocol, including denial and dismissal',async()=>{
    const post=vi.fn().mockResolvedValue({});
    const api=client(vi.fn(),post);
    await decideApproval(api,approval,'denied');
    expect(post).toHaveBeenNthCalledWith(1,'/api/runs/r%3F1/approvals/a%2F1/decide',{decision:'rejected',scope:'once'});
    const inquiry={runId:'r?1',toolCallId:'q/1',inquiries:[]};
    await answerInquiry(api,inquiry,{choice:['one','two']});
    await answerInquiry(api,inquiry);
    expect(post).toHaveBeenNthCalledWith(2,'/api/runs/r%3F1/inquiries/q%2F1/answer',{status:'answered',answers:{choice:['one','two']}});
    expect(post).toHaveBeenNthCalledWith(3,'/api/runs/r%3F1/inquiries/q%2F1/answer',{status:'dismissed'});
  });
  it('blocks simultaneous and already-sent requests; failed requests remain retryable',async()=>{
    const gate=createResponseGate(), key=responseKey('approval','run','id'), changed=vi.fn();
    let resolve!: ()=>void;
    const send=vi.fn(()=>new Promise<void>(done=>{resolve=done}));
    const first=gate.submit(key,send,changed);
    await gate.submit(key,send,changed);
    expect(send).toHaveBeenCalledTimes(1);
    expect(gate.state(key)).toBe('sending');
    resolve(); await first;
    await gate.submit(key,send,changed);
    expect(send).toHaveBeenCalledTimes(1);
    expect(gate.state(key)).toBe('sent');
    const other=responseKey('approval','other-run','id');
    await gate.submit(other,async()=>{throw Error('network')},changed);
    expect(gate.state(other)).toBe('error');
    await gate.submit(other,async()=>{},changed);
    expect(gate.state(other)).toBe('sent');
    expect(responseKey('inquiry','run','id')).not.toBe(key);
  });
  it('restores pending interaction, follows the run to terminal status and stops polling',async()=>{
    vi.useFakeTimers();
    const get=vi.fn().mockResolvedValueOnce({interaction}).mockResolvedValueOnce({interaction:null}).mockResolvedValueOnce({status:'succeeded'});
    const update=vi.fn(),finish=vi.fn().mockResolvedValue(undefined);
    const stop=startInteractionRecovery(client(get),'/pending',update,finish);
    await vi.advanceTimersByTimeAsync(0);
    expect(update).toHaveBeenCalledWith(interaction);
    await vi.advanceTimersByTimeAsync(2500);
    expect(update).toHaveBeenLastCalledWith(null);
    expect(get.mock.calls[2][0]).toBe('/api/runs/r%3F1/status');
    expect(finish).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10000);
    expect(get).toHaveBeenCalledTimes(3);
    stop();
  });
  it('cancels an old session response and retries a transient initial failure',async()=>{
    vi.useFakeTimers();
    let resolve!: (value: unknown)=>void;
    const get=vi.fn((_path:string,_options:RequestInit)=>new Promise(done=>{resolve=done}));
    const update=vi.fn(),finish=vi.fn().mockResolvedValue(undefined);
    const stop=startInteractionRecovery(client(get),'/old',update,finish);
    const signal=get.mock.calls[0][1].signal as AbortSignal;
    stop(); resolve({interaction});
    await vi.advanceTimersByTimeAsync(10000);
    expect(signal.aborted).toBe(true);
    expect(update).not.toHaveBeenCalled();
    expect(finish).not.toHaveBeenCalled();
    const retry=vi.fn().mockRejectedValueOnce(Error('network')).mockResolvedValueOnce({interaction:null});
    const stopRetry=startInteractionRecovery(client(retry),'/new',update,finish);
    await vi.advanceTimersByTimeAsync(5000);
    expect(retry).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenCalledWith(null);
    stopRetry();
  });
  it('posts persistent scope for cloud always-allow and bypass plan-review selection',async()=>{
    const post=vi.fn().mockResolvedValue({});
    const api=client(vi.fn(),post);
    await decideApproval(api,approval,'denied','once','  use email instead  ');
    expect(post).toHaveBeenNthCalledWith(1,'/api/runs/r%3F1/approvals/a%2F1/decide',
      {decision:'rejected',scope:'once',feedback:'use email instead'});
    post.mockClear();
    await decideApproval(api,approval,'approved','persistent');
    expect(post).toHaveBeenNthCalledWith(1,'/api/runs/r%3F1/approvals/a%2F1/decide',{decision:'approved',scope:'persistent'});
    const inquiry={runId:'r?1',toolCallId:'q/1',inquiries:[],planReview:{digest:'d1'}} as never;
    await selectPlanReviewMode(api,inquiry,'bypass');
    expect(post).toHaveBeenNthCalledWith(2,'/api/runs/r%3F1/inquiries/q%2F1/mode',{interactionMode:'bypass',digest:'d1'});
  });
  it('formats the approval countdown as a clock',()=>{
    expect(formatApprovalCountdown(86399)).toBe('23:59:59');
    expect(formatApprovalCountdown(65)).toBe('1:05');
    expect(formatApprovalCountdown(0)).toBe('0:00');
    expect(formatApprovalCountdown(-5)).toBe('0:00');
  });
});
