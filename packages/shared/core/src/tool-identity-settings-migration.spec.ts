import { describe, expect, it } from 'vitest';
import { prepareToolIdentitySettings } from './tool-identity-settings-migration.js';

describe('offline tool identity settings migration', () => {
  it('converts exact shell and search identities without changing rule content or unrelated settings', () => {
    const input = {
      mode: 'default' as const,
      rules: [{ action: 'deny' as const, pattern: 'local_bash(git push:*)', comment: 'retain restriction' }],
      deny: ['grep', 'local_powershell(Remove-Item:*)'],
      allow: ['bash(git status)', 'mcp__fixture__read'],
      permissions: { ask: ['glob'], additionalDirectories: ['/approved'] },
      sandbox: { enabled: true },
    };
    const before = structuredClone(input);
    expect(prepareToolIdentitySettings(input)).toEqual({
      status: 'ready', changed: true, settings: {
        ...input,
        rules: [{ ...input.rules[0], pattern: 'Bash(git push:*)' }],
        deny: ['Grep', 'PowerShell(Remove-Item:*)'],
        allow: ['Bash(git status)', 'mcp__fixture__read'],
        permissions: { ...input.permissions, ask: ['Glob'] },
      },
    });
    expect(input).toEqual(before);
  });

  it.each(['Read', 'Edit', 'Edit(*)', 'Read()', 'file_read', 'local_file_read', 'file_write', 'local_file_write', 'file_patch', 'local_notebook_read', 'NotebookEdit'])(
    'blocks overlapping file permission identity %s', pattern => {
      expect(prepareToolIdentitySettings({ deny: [pattern], allow: ['bash'] })).toEqual({
        status: 'blocked', blockers: [{ location: 'deny[0]', reason: 'ambiguous-tool-scope' }],
      });
    },
  );

  it('keeps canonical filesystem operation rules unchanged, independently of tool identity', () => {
    const settings = {
      allow: ['Edit(/src/**)'],
      deny: ['Read(//etc/**)', 'Edit(/secrets/**)'],
      permissions: { ask: ['Read(/private/**)'] },
    };
    expect(prepareToolIdentitySettings(settings)).toEqual({
      status: 'ready', changed: false, settings,
    });
  });

  it('blocks wildcard and previously inactive canonical search rules rather than silently dropping restrictions or broadening grants', () => {
    expect(prepareToolIdentitySettings({
      allow: ['Grep', 'file_*'], deny: ['local_*', 'grep(src/**)'],
    })).toEqual({ status: 'blocked', blockers: [
      { location: 'allow[0]', reason: 'existing-canonical-rule' },
      { location: 'allow[1]', reason: 'wildcard-tool-scope' },
      { location: 'deny[0]', reason: 'wildcard-tool-scope' },
      { location: 'deny[1]', reason: 'ambiguous-tool-scope' },
    ] });
  });

  it('preserves whole-catalog deny and canonical shell rules', () => {
    const settings = { deny: ['*', 'Bash(git push:*)'], permissions: { ask: ['PowerShell'] } };
    expect(prepareToolIdentitySettings(settings)).toEqual({ status: 'ready', changed: false, settings });
  });

  it('blocks invalid settings and explicit version changes', () => {
    expect(prepareToolIdentitySettings({ deny: [42] })).toMatchObject({ status: 'blocked', blockers: [{ reason: 'invalid-settings' }] });
    expect(prepareToolIdentitySettings({ version: 'admin-v1', deny: ['bash'] })).toEqual({
      status: 'blocked', blockers: [{ location: 'version', reason: 'explicit-policy-version' }],
    });
  });
});
