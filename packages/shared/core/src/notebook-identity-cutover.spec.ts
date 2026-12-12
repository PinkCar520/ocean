import { describe, expect, it } from 'vitest';
import { evaluateToolDecision, normalizeRules, parsePermissionSettings } from './permission-policy.js';

describe('canonical notebook tool identity', () => {
  it('shares scoped filesystem rules without sharing whole-tool allows', () => {
    const policy = normalizeRules({ deny: ['Read(/private/**)', 'Edit(/private/**)'] }, { settingsRoot: '/work', workspaceRoot: '/work' });
    expect(evaluateToolDecision('NotebookRead', policy, { path: '/work/private/n.ipynb' }).action).toBe('deny');
    expect(evaluateToolDecision('NotebookEdit', policy, { path: '/work/private/n.ipynb' }, 'acceptEdits').action).toBe('deny');
    expect(evaluateToolDecision('NotebookEdit', normalizeRules({ allow: ['Edit'] }), { path: 'n.ipynb' }).action).toBe('ask');
    expect(evaluateToolDecision('NotebookEdit', normalizeRules({ allow: ['NotebookEdit'] }), { path: 'n.ipynb' }).action).toBe('allow');
  });
  it('rejects retired identities without falling through to a permissive mode', () => {
    for (const name of ['notebook_read','local_notebook_read','notebook_edit','local_notebook_edit']) {
      expect(parsePermissionSettings({ deny: [name] })).toBeNull();
      expect(evaluateToolDecision(name, [], {}, 'bypassPermissions').action).toBe('deny');
    }
    expect(parsePermissionSettings({ deny: ['local_*'] })).toBeNull();
    expect(evaluateToolDecision('NotebookRead', normalizeRules({ deny: ['local_notebook_read'] })).action).toBe('deny');
    expect(evaluateToolDecision('NotebookRead', normalizeRules({ deny: ['file_read'] })).action).toBe('deny');
  });
  it('treats NotebookRead as read-only and does not let NotebookEdit escape plan mode', () => {
    expect(evaluateToolDecision('NotebookRead', [], {}, 'plan').action).toBe('allow');
    expect(evaluateToolDecision('NotebookEdit', [], {}, 'plan').action).toBe('deny');
  });
});
