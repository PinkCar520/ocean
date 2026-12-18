/**
 * CLI session sync list annotation.
 *
 * A local CLI session only appears in the unified list while the user has
 * explicitly enabled sync for that session in the CLI; the Gateway marks
 * such rows with channel "cli" plus a cliSync state. Turning sync off in
 * the CLI removes the row from the list and deletes the synced copy, so
 * a visible CLI row always means sync is currently on.
 */
export interface CliSyncState {
  enabled: boolean;
  syncedAt?: string | null;
}

export interface CliSyncBadge {
  /** i18n key for the badge label. */
  labelKey: 'sidebar.cli_synced';
  /** i18n key explaining the upload semantics on hover. */
  hintKey: 'sidebar.cli_synced_hint';
}

export function cliSyncBadge(chat: {
  channel?: string;
  cliSync?: CliSyncState | null;
}): CliSyncBadge | null {
  if (chat.channel !== 'cli' || !chat.cliSync?.enabled) return null;
  return {
    labelKey: 'sidebar.cli_synced',
    hintKey: 'sidebar.cli_synced_hint',
  };
}
