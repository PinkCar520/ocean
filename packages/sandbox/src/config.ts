/** Policy consumed by Ocean's sandbox backends (Landlock/seccomp helper
 * on Linux, Seatbelt on macOS). Hosts project their own settings and
 * permission rules into this shape; the package enforces it at the OS
 * level and fails closed on any setup error. */
export interface SandboxConfig {
  network: { allowedDomains: string[]; deniedDomains: string[]; allowLocalBinding: false };
  filesystem: {
    denyRead: string[];
    allowWrite: string[];
    denyWrite: string[];
    /** Exact files carved out of the deny lists (a working root's
     * `.ocean/launch.json`): read/write of that file and creation of
     * its parent directory are allowed; nothing else under the
     * denied directory is. */
    exemptFiles?: string[];
  };
  /** Environment policy: built from empty (see env.ts). `passthrough`
   * names the only host variables authorized to enter, projected by
   * the host from user/managed settings only. Optional at the library
   * boundary: a config without `env` (or without `passthrough`) means
   * no passthrough — fail-closed, never host-environment inheritance. */
  env?: { passthrough?: string[] };
}

/** The passthrough names a config authorizes; absent env means none. */
export function sandboxEnvPassthrough(
  config: Pick<SandboxConfig, 'env'>,
): readonly string[] {
  return config.env?.passthrough ?? [];
}
