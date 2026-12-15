/** Policy consumed by Ocean's sandbox backends (Landlock/seccomp helper
 * on Linux, Seatbelt on macOS). Hosts project their own settings and
 * permission rules into this shape; the package enforces it at the OS
 * level and fails closed on any setup error. */
export interface SandboxConfig {
  network: { allowedDomains: string[]; deniedDomains: string[]; allowLocalBinding: false };
  filesystem: { denyRead: string[]; allowWrite: string[]; denyWrite: string[] };
}
