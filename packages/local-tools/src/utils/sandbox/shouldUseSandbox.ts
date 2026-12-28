import { getSandboxPlatform, getSandboxUnavailableReason } from '@ocean/sandbox';
import type { SandboxPlatform, SandboxPlatformInfo } from '@ocean/sandbox';
import { containsExcludedCommand } from './excludedCommands.js';
export { getSandboxPlatform, getSandboxUnavailableReason };
export type { SandboxPlatform, SandboxPlatformInfo };

/** Ocean treats an enabled
 * sandbox as mandatory. An unsupported platform cannot switch execution
 * to the unsandboxed branch. Excluded commands are recognized, but an
 * exception is denied until one-shot unsandboxed approval is bound.
 * failIfUnavailable implies enabled at this layer too (not only in
 * getSandboxPolicy's projection), so a policy carrying the switch can
 * never silently run unsandboxed. */
export function shouldUseSandbox(
  input: { command?: string; dangerouslyDisableSandbox?: boolean },
  policy: { enabled: boolean; failIfUnavailable?: boolean; config?: unknown; enabledPlatforms?: readonly SandboxPlatform[]; excludedCommands?: readonly string[] },
  current = getSandboxPlatform(),
): boolean {
  if (!policy.enabled && !policy.failIfUnavailable) return false;
  if (!policy.config || typeof input.command !== 'string' || !input.command.trim())
    throw new Error('Missing required sandbox policy or command');
  if (input.dangerouslyDisableSandbox || containsExcludedCommand(input.command, policy.excludedCommands ?? []))
    throw new Error('Sandbox exception requires a dedicated unsandboxed approval; execution denied');
  const reason = getSandboxUnavailableReason(current, policy.enabledPlatforms);
  if (reason) {
    // Native Windows / WSL1 have no OS sandbox (issue 6): refuse
    // rather than downgrade, and say how to get a sandboxed shell.
    const guidance = current.platform === 'windows' || current.platform === 'wsl'
      ? ' Native Windows and WSL1 cannot sandbox shell commands; run Ocean inside WSL2 (or a container/VM) for a sandboxed shell, or explicitly disable the sandbox (unset both sandbox.enabled and sandbox.failIfUnavailable) to run unsandboxed.'
      : '';
    throw new Error('Sandbox enabled but unavailable: ' + reason + '.' + guidance);
  }
  return true;
}
