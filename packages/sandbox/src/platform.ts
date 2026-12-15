import { readFileSync } from 'node:fs';

export type SandboxPlatform = 'macos' | 'windows' | 'wsl' | 'linux' | 'unknown';
export interface SandboxPlatformInfo { platform: SandboxPlatform; wslVersion?: number }

/** Distinguish WSL from native Linux. Keep unknown WSL versions
 * conservative; the backend still makes its own support check. */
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
  } catch { /* Fall back to native Linux on read failure. */ }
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
