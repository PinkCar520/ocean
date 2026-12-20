import { restrictRunDecision } from './run-permission';
import { planningToolScope } from '../config/gateway-product-profile';
import { evaluateToolDecision, normalizeRules } from '@ocean/core';

it('does not turn Auto or malformed request metadata into an authorization grant', () => {
  const ask = evaluateToolDecision('file_edit', [], {}, 'manual');
  const deny = evaluateToolDecision('file_edit', normalizeRules({ deny: ['file_edit'] }), {}, 'manual');
  const automatic = evaluateToolDecision('file_edit', [], {}, 'auto', undefined, undefined, { autoPolicies: { acceptEdits: true } });
  const hostBypass = evaluateToolDecision('unknown', [], {}, 'bypass');
  expect(restrictRunDecision(hostBypass, 'auto').action).toBe('ask');
  expect(restrictRunDecision(hostBypass, 'manual').action).toBe('ask');
  expect(restrictRunDecision(hostBypass, 'bypass').action).toBe('allow');
  expect(restrictRunDecision(ask, 'auto').action).toBe('ask');
  expect(restrictRunDecision(deny, 'auto').action).toBe('deny');
  expect(restrictRunDecision(automatic, 'manual').action).toBe('ask');
  expect(restrictRunDecision(automatic, 'forged-mode' as never).action).toBe('deny');
});

it('intersects read-only planning with explicit scopes, including an empty scope', () => {
  expect(planningToolScope([], true)).toEqual([]);
  expect(planningToolScope(['local_file_read','delegate_task','local_file_write'], true)).toEqual(['local_file_read']);
  expect(planningToolScope(undefined, true)).not.toContain('mcp_call_tool');
  expect(planningToolScope(undefined, false)).toBeUndefined();
});

it('keeps explicit ask/deny and read grants equal in every selection without remote filesystem authority',()=>{
  for (const selection of ['manual','auto','bypass'] as const) {
    const read=evaluateToolDecision('file_read',[],{path:'src.ts'},'manual');
    const ask=evaluateToolDecision('file_edit',normalizeRules({ask:['file_edit']}),{path:'src.ts'},'manual');
    const deny=evaluateToolDecision('file_edit',normalizeRules({deny:['file_edit']}),{path:'src.ts'},'manual');
    expect(restrictRunDecision(read,selection)).toEqual(read);
    expect(restrictRunDecision(ask,selection)).toEqual(ask);
    expect(restrictRunDecision(deny,selection)).toEqual(deny);
  }
});
