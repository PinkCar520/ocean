import { runInteractionMode } from './run-permission';
import { planningToolScope } from '../config/gateway-product-profile';

it('accepts only server-stamped session modes, never forged client metadata', () => {
  for (const mode of ['manual', 'auto', 'bypass'] as const) {
    expect(runInteractionMode({ interactionMode: mode, interactionModeSource: 'session' })).toBe(mode);
    expect(runInteractionMode({ interactionMode: mode, interactionModeSource: 'plan-review' })).toBe(mode);
    expect(runInteractionMode({ interactionMode: mode, interactionModeSource: 'subagent' })).toBe(mode);
    // No trusted source marker: a client-forged mode is ignored.
    expect(runInteractionMode({ interactionMode: mode })).toBeUndefined();
    expect(runInteractionMode({ interactionMode: mode, interactionModeSource: 'client' })).toBeUndefined();
  }
  expect(runInteractionMode({ interactionMode: 'forged', interactionModeSource: 'session' })).toBeUndefined();
  expect(runInteractionMode(null)).toBeUndefined();
  expect(runInteractionMode('bypass')).toBeUndefined();
  expect(runInteractionMode(undefined)).toBeUndefined();
});

it('intersects read-only planning with explicit scopes, including an empty scope', () => {
  expect(planningToolScope([], true)).toEqual([]);
  expect(planningToolScope(['local_file_read','delegate_task','local_file_write'], true)).toEqual(['local_file_read']);
  expect(planningToolScope(undefined, true)).not.toContain('mcp_call_tool');
  expect(planningToolScope(undefined, false)).toBeUndefined();
});
