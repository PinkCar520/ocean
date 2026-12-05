import { readFileSync } from 'node:fs';
import { containsExcludedCommand } from './excludedCommands.js';

export type SandboxPlatform = 'macos' | 'windows' | 'wsl' | 'linux' | 'unknown';
export interface SandboxPlatformInfo { platform: SandboxPlatform; wslVersion?: number }

/** Reference platform.ts: distinguish WSL from native Linux. Keep unknown
 * WSL versions conservative; the runtime still makes its own support check. */
export function getSandboxPlatform(
  platform: NodeJS.Platform = process.platform,
  readVersion: () => string = () => readFileSync('/proc/version', 'utf8'),
): SandboxPlatformInfo {
  if (platform === 'darwin') return { platform: 'macos' };
  if (platform === 'win32') return { platform: 'windows' };
  if (platform !== 'linux') return { platform: 'unknown' };
  try {
    const version = readVersion();
    if (/microsoft|wsl/i.test(version)) {
      const explicit = version.match(/WSL(\d+)/i);
      return { platform: 'wsl', wslVersion: explicit ? Number(explicit[1]) : 1 };
    }
  } catch { /* Reference falls back to native Linux on read failure. */ }
  return { platform: 'linux' };
}

export function getSandboxUnavailableReason(
  current: SandboxPlatformInfo,
  enabledPlatforms?: readonly SandboxPlatform[],
): string | undefined {
  if (current.platform === 'wsl' && !(current.wslVersion !== undefined && current.wslVersion >= 2))
    return 'WSL1 is not supported (requires WSL2)';
  if (!['macos', 'linux', 'wsl'].includes(current.platform))
    return current.platform + ' is not supported (requires macOS, Linux or WSL2)';
  if (enabledPlatforms && !enabledPlatforms.includes(current.platform))
    return current.platform + ' is not in sandbox.enabledPlatforms';
  return undefined;
}

/** Unlike the reference convenience fallback, Ocean treats an enabled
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
