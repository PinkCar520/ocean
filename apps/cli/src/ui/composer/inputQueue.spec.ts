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
    queue.setPaused(true);expect(queue.getPaused()).toBe(true);
    expect(queue.peek()).toBe(item);
    queue.setPaused(false);expect(queue.getPaused()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});


it('clears a stale pause when the final pending command is recalled',()=>{
  const queue=new InputQueue();
  queue.enqueue('first','s');
  queue.setPaused(true);
  expect(queue.recall('s')?.value).toBe('first');
  expect(queue.getPaused()).toBe(false);
  expect(queue.getSnapshot()).toHaveLength(0);
});
