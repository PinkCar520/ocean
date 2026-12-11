import type { ModelMessage } from 'ai';
import { expect, it } from 'vitest';
import { resolveMessageWindow } from './messageWindow.js';

const records=(n:number):ModelMessage[]=>Array.from({length:n},(_,i)=>({role:'user',content:'message '+i}));
it('budgets terminal rows instead of a fixed number of messages',()=>{
  const messages=records(1000);
  expect(resolveMessageWindow(messages,undefined,80,()=>2).start).toBe(960);
  expect(resolveMessageWindow(messages,undefined,160,()=>2).start).toBe(920);
  expect(resolveMessageWindow(messages,undefined,80,()=>10).start).toBe(992);
});
it('retains the anchor across appends until overscan is exhausted',()=>{
  const messages=records(1000), first=resolveMessageWindow(messages,undefined,80,()=>2,10);
  const grown=[...messages,...records(5)];
  expect(resolveMessageWindow(grown,first.anchor,80,()=>2,10).start).toBe(first.start);
  expect(resolveMessageWindow([...grown,...records(1)],first.anchor,80,()=>2,10).start).toBe(966);
});
it('recovers from cloned transcripts, compaction, resize and empty sessions',()=>{
  const messages=records(100),first=resolveMessageWindow(messages,undefined,40,()=>2);
  expect(resolveMessageWindow(messages.map(item=>({...item})),first.anchor,40,()=>2).start).toBe(first.start);
  expect(resolveMessageWindow(messages,first.anchor,80,()=>2).start).toBe(60);
  expect(resolveMessageWindow(messages.slice(95),first.anchor,40,()=>2).start).toBe(0);
  expect(resolveMessageWindow([],first.anchor,40,()=>2)).toEqual({start:0,anchor:undefined});
});
