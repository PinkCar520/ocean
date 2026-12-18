import { describe, expect, it } from 'vitest';
import { cliSyncBadge } from './cli-sync';
import en from '../locales/en.json';
import zh from '../locales/zh.json';

describe('cliSyncBadge', () => {
  it('annotates a synced CLI session with source and sync state', () => {
    expect(
      cliSyncBadge({ channel: 'cli', cliSync: { enabled: true, syncedAt: '2026-12-19T00:00:00Z' } }),
    ).toEqual({
      labelKey: 'sidebar.cli_synced',
      hintKey: 'sidebar.cli_synced_hint',
    });
  });

  it('does not annotate web sessions or CLI rows without sync state', () => {
    expect(cliSyncBadge({ channel: 'web', cliSync: null })).toBeNull();
    expect(cliSyncBadge({ channel: 'cli', cliSync: null })).toBeNull();
    expect(cliSyncBadge({ channel: 'cli' })).toBeNull();
    // Sync-off rows are filtered out by the Gateway; never badge them.
    expect(
      cliSyncBadge({ channel: 'cli', cliSync: { enabled: false } }),
    ).toBeNull();
  });

  it('has en and zh copy explaining the upload semantics', () => {
    expect(en.sidebar.cli_synced).toContain('CLI');
    expect(zh.sidebar.cli_synced).toContain('CLI');
    expect(en.sidebar.cli_synced_hint).toContain('uploaded');
    expect(zh.sidebar.cli_synced_hint).toContain('上传');
  });
});
