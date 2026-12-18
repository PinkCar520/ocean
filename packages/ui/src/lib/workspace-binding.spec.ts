import { describe, it, expect } from 'vitest';
import {
  bindingChipDisplay, bindingChipReducer, bindingErrorCode,
  bindingErrorMessageKey, bindingRequestBody, bindingStateFromServer,
  countBranchNotFound, parseBindingMutation, parseRepositoryChoices,
  parseSessionBinding, parseSessionBindingInit, parseWorkspaceChoices,
  unboundBindingState, workspaceBindingPath,
  type BindingChipState,
} from './workspace-binding';

const cloudBinding = {
  environment: 'cloud' as const,
  repositoryId: 'repo-1',
  branch: 'main',
  boundAt: '2026-12-18T07:00:00.000Z',
};

describe('binding chip state machine', () => {
  it('goes unbound to binding to bound, keeping the picked label', () => {
    const binding = bindingChipReducer(unboundBindingState, {
      type: 'bind-requested',
      target: { environment: 'cloud', repositoryId: 'repo-1', label: 'ocean' },
    });
    expect(binding.kind).toBe('binding');
    expect(bindingChipDisplay(binding)).toMatchObject({
      environment: null, busy: true, warning: false,
    });
    const bound = bindingChipReducer(binding, {
      type: 'bind-succeeded', binding: cloudBinding,
    });
    expect(bound.kind).toBe('bound');
    expect(bindingChipDisplay(bound)).toEqual({
      kind: 'bound', environment: 'cloud', label: 'ocean', branch: 'main',
      busy: false, warning: false, stale: false,
    });
  });

  it('rolls back to the previous state when a request fails', () => {
    const bound = bindingStateFromServer(cloudBinding, 'ocean');
    const rebinding = bindingChipReducer(bound, {
      type: 'bind-requested',
      target: { environment: 'local', workspaceId: 'ws-1', label: 'desk' },
    });
    // While rebinding the chip still shows the old binding, marked busy.
    expect(bindingChipDisplay(rebinding)).toMatchObject({
      environment: 'cloud', label: 'ocean', branch: 'main', busy: true,
    });
    expect(bindingChipReducer(rebinding, { type: 'request-failed' })).toEqual(bound);

    const unbinding = bindingChipReducer(bound, { type: 'unbind-requested' });
    expect(bindingChipReducer(unbinding, { type: 'request-failed' })).toEqual(bound);
    expect(bindingChipReducer(unbinding, { type: 'unbind-succeeded' }))
      .toEqual({ kind: 'unbound' });
  });

  it('ignores a second request while one is in flight', () => {
    const binding = bindingChipReducer(unboundBindingState, {
      type: 'bind-requested',
      target: { environment: 'cloud', repositoryId: 'repo-1' },
    });
    expect(bindingChipReducer(binding, { type: 'unbind-requested' })).toBe(binding);
    expect(bindingChipReducer(binding, {
      type: 'server-binding', binding: null,
    })).toBe(binding);
  });

  it('shows the stale warning state from a normalized server binding', () => {
    const state = bindingStateFromServer({
      environment: 'cloud', branch: 'main', stale: true,
    });
    expect(state).toEqual({ kind: 'stale', environment: 'cloud', branch: 'main' });
    expect(bindingChipDisplay(state)).toMatchObject({
      label: null, branch: 'main', warning: true, stale: true,
    });
    // Rebinding from stale is allowed and failure returns to stale.
    const rebinding = bindingChipReducer(state, {
      type: 'bind-requested',
      target: { environment: 'cloud', repositoryId: 'repo-2' },
    });
    expect(bindingChipReducer(rebinding, { type: 'request-failed' })).toEqual(state);
  });

  it('turns bound into branch-warning and clears it on a successful rebind', () => {
    const bound = bindingStateFromServer(cloudBinding, 'ocean');
    const warning = bindingChipReducer(bound, { type: 'branch-not-found' });
    expect(warning.kind).toBe('branch-warning');
    expect(bindingChipDisplay(warning)).toMatchObject({
      label: 'ocean', branch: 'main', warning: true, stale: false,
    });
    const fixing = bindingChipReducer(warning, {
      type: 'bind-requested',
      target: { environment: 'cloud', repositoryId: 'repo-1', branch: 'dev', label: 'ocean' },
    });
    const fixed = bindingChipReducer(fixing, {
      type: 'bind-succeeded', binding: { ...cloudBinding, branch: 'dev' },
    });
    expect(bindingChipDisplay(fixed)).toMatchObject({
      kind: 'bound', branch: 'dev', warning: false,
    });
    // Branch warnings do not apply to unbound or stale chips.
    expect(bindingChipReducer(unboundBindingState, { type: 'branch-not-found' }))
      .toBe(unboundBindingState);
  });
});

describe('binding payload mapping', () => {
  it('parses live, stale and missing bindings', () => {
    expect(parseSessionBinding(cloudBinding)).toEqual(cloudBinding);
    expect(parseSessionBinding({ environment: 'local', branch: 'main', stale: true }))
      .toEqual({ environment: 'local', branch: 'main', stale: true });
    // A live environment without its target id is a deleted target.
    expect(parseSessionBinding({ environment: 'cloud', branch: 'main' }))
      .toEqual({ environment: 'cloud', branch: 'main', stale: true });
    expect(parseSessionBinding(null)).toBeNull();
    expect(parseSessionBinding({ environment: 'mars', branch: 'main' })).toBeNull();
  });

  it('parses mutation and session-init envelopes', () => {
    expect(parseBindingMutation({
      success: true, data: { binding: cloudBinding, scene: 'code' },
    })).toEqual({ binding: cloudBinding, scene: 'code' });
    expect(parseBindingMutation({
      success: true, data: { binding: null, scene: 'work' },
    })).toEqual({ binding: null, scene: 'work' });
    expect(parseSessionBindingInit({
      success: true, data: { binding: cloudBinding, scene: 'work' },
    })).toEqual({ binding: cloudBinding, scene: 'work' });
    expect(parseSessionBindingInit({ success: true, data: {} }))
      .toEqual({ binding: null, scene: null });
  });

  it('marks url-only repositories unavailable and drops archived workspaces', () => {
    expect(parseRepositoryChoices({
      data: [
        { id: 'a', name: 'ocean', path: '/srv/ocean', defaultBranch: 'main' },
        { id: 'b', name: 'remote-only', url: 'https://example.invalid/x.git', path: null, defaultBranch: 'dev' },
        { id: 'c', name: 'no-path-field', defaultBranch: 'main' },
        { name: 'missing-id' },
      ],
    })).toEqual([
      { id: 'a', name: 'ocean', defaultBranch: 'main', available: true },
      { id: 'b', name: 'remote-only', defaultBranch: 'dev', available: false },
      { id: 'c', name: 'no-path-field', defaultBranch: 'main', available: true },
    ]);
    expect(parseWorkspaceChoices({
      data: [
        { id: 'w1', name: 'desk', status: 'active' },
        { id: 'w2', name: 'old', status: 'archived' },
      ],
    })).toEqual([{ id: 'w1', name: 'desk' }]);
  });

  it('builds request bodies and paths', () => {
    expect(bindingRequestBody({ environment: 'cloud', repositoryId: 'r1' }))
      .toEqual({ environment: 'cloud', repositoryId: 'r1' });
    expect(bindingRequestBody({ environment: 'local', workspaceId: 'w1', branch: 'dev' }))
      .toEqual({ environment: 'local', workspaceId: 'w1', branch: 'dev' });
    expect(bindingRequestBody({
      environment: 'local', workspaceId: 'w1', branch: 'dev', branchVerified: true,
    })).toEqual({
      environment: 'local', workspaceId: 'w1', branch: 'dev', branchVerified: true,
    });
    // Cloud targets never carry the host verification flag.
    expect(bindingRequestBody({
      environment: 'cloud', repositoryId: 'r1', branchVerified: true,
    })).toEqual({ environment: 'cloud', repositoryId: 'r1' });
    expect(workspaceBindingPath('s 1')).toBe('/api/sessions/s%201/workspace-binding');
  });

  it('extracts known error codes for toast copy', () => {
    expect(bindingErrorCode({ data: { code: 'SESSION_ARCHIVED' } }))
      .toBe('SESSION_ARCHIVED');
    expect(bindingErrorCode({ data: { error: { code: 'SPACE_ACCESS_DENIED' } } }))
      .toBe('SPACE_ACCESS_DENIED');
    expect(bindingErrorCode(new Error('boom'))).toBeNull();
    expect(bindingErrorMessageKey('SESSION_ARCHIVED'))
      .toBe('chat.binding.error.session_archived');
    expect(bindingErrorMessageKey(null)).toBe('chat.binding.error.generic');
  });

  it('counts branch-missing tool results in stream data', () => {
    expect(countBranchNotFound([
      { type: 'data-artifact', data: { artifactId: 'a' } },
      { type: 'tool-result', result: { code: 'BRANCH_NOT_FOUND', branch: 'gone' } },
    ])).toBe(1);
    expect(countBranchNotFound(undefined)).toBe(0);
    expect(countBranchNotFound([{ error: 'BRANCH_NOT_FOUND' }])).toBe(1);
  });

  it('keeps the settled face while unbinding', () => {
    const bound: BindingChipState = bindingStateFromServer(
      { environment: 'local', workspaceId: 'w1', branch: 'main' }, 'desk');
    const unbinding = bindingChipReducer(bound, { type: 'unbind-requested' });
    expect(bindingChipDisplay(unbinding)).toMatchObject({
      kind: 'binding', environment: 'local', label: 'desk', busy: true,
    });
  });
});
