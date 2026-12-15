import {describe,it,expect,vi} from 'vitest';
import {InputQueue} from './inputQueue.js';
import {SubmissionGuard} from './submissionGuard.js';

describe('reference-derived input queue',()=>{
  it('publishes stable immutable snapshots and orders eligible items by priority and FIFO',()=>{
    const queue=new InputQueue();
    const listener=vi.fn();
    const off=queue.subscribe(listener);
    const initial=queue.getSnapshot();
    const a=queue.enqueue('first','s');
    const b=queue.enqueue('second','s');
    queue.enqueue('other session','other','now');
    const c=queue.enqueue('urgent','s','now');
    expect(queue.getSnapshot()).not.toBe(initial);
    expect(Object.isFrozen(queue.getSnapshot())).toBe(true);
    expect(queue.getSnapshot()).toBe(queue.getSnapshot());
    const eligible=(x:{sessionId:string})=>x.sessionId==='s';
    expect(queue.peek(eligible)).toBe(c);
    expect(queue.remove(c)).toBe(true);
    expect(queue.peek(eligible)).toBe(a);
    expect(queue.remove(a)).toBe(true);
    expect(queue.peek(eligible)).toBe(b);
    expect(queue.remove(a)).toBe(false);
    off();expect(listener).toHaveBeenCalledTimes(6);
  });
  it('recalls exact input including slash commands, shell mode and references without executing',()=>{
    const queue=new InputQueue();
    queue.enqueue('/model','s');
    queue.enqueue('!printf hello','s');
    queue.enqueue('read @file.ts','s');
    queue.enqueue('private other session','other');
    expect(queue.recall('s')?.value).toBe('/model');
    expect(queue.recall('s')?.value).toBe('!printf hello');
    expect(queue.recall('s')?.value).toBe('read @file.ts');
    expect(queue.recall('s')).toBeUndefined();
    expect(queue.getSnapshot()).toHaveLength(1);
  });
  it('notifies after cancellation cleanup releases the actual owner',()=>{
    const guard=new SubmissionGuard();
    const listener=vi.fn();
    guard.subscribe(listener);
    const release=guard.tryAcquire()!;
    expect(guard.getSnapshot()).toBe(true);
    expect(guard.tryAcquire()).toBeUndefined();
    release();
    const next=guard.tryAcquire()!;
    release();expect(guard.getSnapshot()).toBe(true);
    next();expect(guard.getSnapshot()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(4);
  });
  it('retains pending entries while paused and notifies when resumed',()=>{
    const queue=new InputQueue();
    const item=queue.enqueue('next','s');
    const listener=vi.fn();queue.subscribe(listener);
    queue.setPaused('s',true);expect(queue.getPaused('s')).toBe(true);
    expect(queue.peek()).toBe(item);
    queue.setPaused('s',false);expect(queue.getPaused('s')).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});


it('clears a stale pause when the final pending command is recalled',()=>{
  const queue=new InputQueue();
  queue.enqueue('first','s');
  queue.setPaused('s',true);
  expect(queue.recall('s')?.value).toBe('first');
  expect(queue.getPaused('s')).toBe(false);
  expect(queue.getSnapshot()).toHaveLength(0);
});


it('scopes pause and recall to the owning session, including a switch back',()=>{
  const queue=new InputQueue();
  const first=queue.enqueue('first session','a');
  const second=queue.enqueue('second session','b');
  queue.setPaused('a',true);
  expect(queue.getPaused('a')).toBe(true);
  expect(queue.getPaused('b')).toBe(false);
  expect(queue.peek(item=>item.sessionId==='b')).toBe(second);
  queue.remove(second);
  expect(queue.getPaused('a')).toBe(true);
  expect(queue.peek(item=>item.sessionId==='a')).toBe(first);
  queue.recall('a');
  expect(queue.getPaused('a')).toBe(false);
  queue.setPaused('a',true);
  queue.enqueue('fresh','a');
  expect(queue.getPaused('a')).toBe(false);
});


it('batches contiguous ordinary prompts without overtaking commands or crossing sessions',()=>{
  const queue=new InputQueue();
  const a=queue.enqueue('one','s'), b=queue.enqueue('two','s');
  queue.enqueue('other','other');
  const command=queue.enqueue('/status','s');
  const c=queue.enqueue('three','s');
  expect(queue.peekBatch('s')).toEqual([a,b]);
  expect(queue.removeBatch([a,b])).toBe(true);
  expect(queue.removeBatch([a,b])).toBe(false);
  expect(queue.peekBatch('s')).toEqual([command]);
  queue.remove(command);
  expect(queue.peekBatch('s')).toEqual([c]);
});
