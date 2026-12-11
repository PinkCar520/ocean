import { useEffect, useSyncExternalStore } from 'react';
import type { InputQueue, QueuedInput } from './inputQueue.js';
import type { SubmissionGuard } from './submissionGuard.js';

/** Reference useQueueProcessor: subscribe to both synchronous ownership
 * and queue changes, and never dispatch while local UI owns the input.
 * Ocean's Core accepts one durable user submission at a time, so each
 * command follows the existing individually authorized execution path. */
export function useQueueProcessor({queue,guard,sessionId,blocked,executeQueuedInput}:{
  queue: InputQueue;
  guard: SubmissionGuard;
  sessionId:string;
  blocked:boolean;
  executeQueuedInput:(command:QueuedInput)=>Promise<void>;
}):void {
  const active=useSyncExternalStore(guard.subscribe,guard.getSnapshot);
  const snapshot=useSyncExternalStore(queue.subscribe,queue.getSnapshot);
  const paused=useSyncExternalStore(queue.subscribe,queue.getPaused);
  useEffect(()=>{
    if(active || blocked || paused || snapshot.length===0 || guard.isActive || queue.getPaused())return;
    const next=queue.peek(command=>command.sessionId===sessionId);
    if(next)void executeQueuedInput(next).catch(()=>{
      // Unexpected host rejection must not trigger an automatic retry or
      // unhandled promise rejection. The host reports the execution error.
      queue.setPaused(true);
    });
  },[active,blocked,paused,snapshot,guard,queue,sessionId,executeQueuedInput]);
}
