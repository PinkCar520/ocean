import { describe, expect, it } from 'vitest';
import { evaluateToolDecision, normalizeRules, parsePermissionSettings } from './permission-policy.js';

describe('canonical notebook tool identity', () => {
  it('shares scoped filesystem rules without sharing whole-tool allows', () => {
    const policy = normalizeRules({ deny: ['Read(/private/**)', 'Edit(/private/**)'] }, { settingsRoot: '/work', workspaceRoot: '/work' });
    expect(evaluateToolDecision('NotebookRead', policy, { path: '/work/private/n.ipynb' }).action).toBe('deny');
    expect(evaluateToolDecision('NotebookEdit', policy, { path: '/work/private/n.ipynb' }, 'auto', 'unversioned', undefined, { autoPolicies: { acceptEdits: true } }).action).toBe('deny');
    expect(evaluateToolDecision('NotebookEdit', normalizeRules({ allow: ['Edit'] }), { path: 'n.ipynb' }).action).toBe('ask');
    expect(evaluateToolDecision('NotebookEdit', normalizeRules({ allow: ['NotebookEdit'] }), { path: 'n.ipynb' }).action).toBe('allow');
  });
  it('rejects retired identities without falling through to a permissive policy', () => {
    for (const name of ['notebook_read','local_notebook_read','notebook_edit','local_notebook_edit']) {
      expect(parsePermissionSettings({ deny: [name] })).toBeNull();
      expect(evaluateToolDecision(name, [], {}, 'bypass').action).toBe('deny');
    }
    expect(parsePermissionSettings({ deny: ['local_*'] })).toBeNull();
    expect(evaluateToolDecision('NotebookRead', normalizeRules({ deny: ['local_notebook_read'] })).action).toBe('deny');
    expect(evaluateToolDecision('NotebookRead', normalizeRules({ deny: ['file_read'] })).action).toBe('deny');
  });
  it('treats NotebookRead as read-only and does not let NotebookEdit escape planning', () => {
    expect(evaluateToolDecision('NotebookRead', [], {}, 'manual', 'unversioned', undefined, { planning: true }).action).toBe('allow');
    expect(evaluateToolDecision('NotebookEdit', [], {}, 'manual', 'unversioned', undefined, { planning: true }).action).toBe('deny');
  });
  it('rejects retired permission mode values in settings', () => {
    for (const mode of ['default', 'acceptEdits', 'plan', 'dontAsk', 'bypassPermissions']) {
      expect(parsePermissionSettings({ mode })).toBeNull();
      expect(parsePermissionSettings({ permissions: { defaultMode: mode } })).toBeNull();
    }
    expect(parsePermissionSettings({ mode: 'manual' })).toMatchObject({ mode: 'manual' });
    expect(parsePermissionSettings({ mode: 'auto', autoPolicies: { acceptEdits: true }, planning: true }))
      .toMatchObject({ mode: 'auto', autoPolicies: { acceptEdits: true }, planning: true });
    expect(parsePermissionSettings({ autoPolicies: { bypass: 'yes' } })).toBeNull();
    expect(parsePermissionSettings({ autoPolicies: { bypass: true } })).toBeNull();
    expect(parsePermissionSettings({ planning: 'yes' })).toBeNull();
  });
});
