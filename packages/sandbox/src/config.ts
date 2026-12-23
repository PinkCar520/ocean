/** Policy consumed by Ocean's sandbox backends (Landlock/seccomp helper
 * on Linux, Seatbelt on macOS). Hosts project their own settings and
 * permission rules into this shape; the package enforces it at the OS
 * level and fails closed on any setup error. */
export interface SandboxConfig {
  network: { allowedDomains: string[]; deniedDomains: string[]; allowLocalBinding: false };
  filesystem: { denyRead: string[]; allowWrite: string[]; denyWrite: string[] };
  /** Environment policy: built from empty (see env.ts). `passthrough`
   * names the only host variables authorized to enter, projected by
   * the host from user/managed settings only. */
  env: { passthrough: string[] };
}
