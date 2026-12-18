import { getSandboxPlatform, getSandboxUnavailableReason } from '@ocean/sandbox';
import type { SandboxPlatform, SandboxPlatformInfo } from '@ocean/sandbox';
import { containsExcludedCommand } from './excludedCommands.js';
export { getSandboxPlatform, getSandboxUnavailableReason };
export type { SandboxPlatform, SandboxPlatformInfo };

/** Ocean treats an enabled
 * sandbox as mandatory. An unsupported platform cannot switch execution
 * to the unsandboxed branch. Excluded commands are recognized, but an
 * exception is denied until one-shot unsandboxed approval is bound. */
export function shouldUseSandbox(
  input: { command?: string; dangerouslyDisableSandbox?: boolean },
  policy: { enabled: boolean; config?: unknown; enabledPlatforms?: readonly SandboxPlatform[]; excludedCommands?: readonly string[] },
  current = getSandboxPlatform(),
): boolean {
  if (!policy.enabled) return false;
  if (!policy.config || typeof input.command !== 'string' || !input.command.trim())
    throw new Error('Missing required sandbox policy or command');
  if (input.dangerouslyDisableSandbox || containsExcludedCommand(input.command, policy.excludedCommands ?? []))
    throw new Error('Sandbox exception requires a dedicated unsandboxed approval; execution denied');
  const reason = getSandboxUnavailableReason(current, policy.enabledPlatforms);
  if (reason) throw new Error('Sandbox enabled but unavailable: ' + reason);
  return true;
}
