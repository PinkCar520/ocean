/**
 * Browser tab cookie retention (docs/specs/workspace-panels.md). The three tiers are
 * three different guest-session partitions on Desktop, not one
 * partition with a label:
 *
 * - `always`: a persistent partition; cookies and site data survive
 *   quitting the app.
 * - `until-quit`: an in-memory partition shared by every Browser tab
 *   mount during one app run; the host drops it when the app quits.
 * - `never`: a fresh in-memory partition per Browser tab mount, and
 *   the pane clears it when the tab unmounts or the tier changes, so
 *   nothing is kept between mounts either. Selecting `never` also
 *   purges the two kept partitions.
 *
 * On surfaces without a guest session (Web iframe preview) there is
 * no partition to control, so the menu items are disabled with the
 * reason instead of pretending.
 */
export type KeepCookies = 'until-quit' | 'always' | 'never';

export const KEEP_COOKIES_VALUES: readonly KeepCookies[] = [
  'until-quit', 'always', 'never',
];

export function parseKeepCookies(value: string | null): KeepCookies {
  return value === 'always' || value === 'never' ? value : 'until-quit';
}

export const BROWSER_PARTITION_PERSISTENT = 'persist:ocean-browser';
export const BROWSER_PARTITION_SESSION = 'ocean-browser';
export const BROWSER_PARTITION_EPHEMERAL_PREFIX = 'ocean-browser-ephemeral-';

/** Partition for a tier; `never` needs the mount's ephemeral nonce. */
export function browserPartition(
  keep: KeepCookies,
  ephemeralNonce: string,
): string {
  switch (keep) {
    case 'always':
      return BROWSER_PARTITION_PERSISTENT;
    case 'never':
      return `${BROWSER_PARTITION_EPHEMERAL_PREFIX}${ephemeralNonce}`;
    default:
      return BROWSER_PARTITION_SESSION;
  }
}

/**
 * Partitions the host may clear on request. The Desktop main process
 * enforces the same allowlist before touching a guest session, so a
 * renderer can never ask it to wipe an arbitrary partition.
 */
export function isClearableBrowserPartition(value: unknown): boolean {
  return value === BROWSER_PARTITION_PERSISTENT
    || value === BROWSER_PARTITION_SESSION
    || (typeof value === 'string'
      && new RegExp(
        `^${BROWSER_PARTITION_EPHEMERAL_PREFIX}[A-Za-z0-9-]{1,64}$`,
      ).test(value));
}
