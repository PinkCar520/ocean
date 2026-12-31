import type { SandboxConfig } from './config.js';
import type { SandboxPlatform } from './platform.js';

/** Ocean's own sandbox backends, replacing the former
 * @anthropic-ai/sandbox-runtime dependency:
 * - Linux/WSL2: native helper (native/ocean-sandbox-helper.c)
 *   using Landlock + seccomp user-notification. No user namespace, so
 *   Ubuntu 24.04 AppArmor restrictions do not apply.
 * - macOS: /usr/bin/sandbox-exec with a generated Seatbelt profile.
 * Both are fail-closed: setup failure means the command does not run. */

export interface SandboxInvocation {
  argv: string[];
  env: Record<string, string>;
}

const seatbeltString = (value: string) => '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

/** Seatbelt profile mirroring the Linux semantics: read everywhere
 * except denyRead, write only in allowWrite roots except denyWrite and
 * denyRead, no network except the allowlist proxy on localhost. Later
 * rules win in SBPL, so denies are emitted after the allows they carve
 * out of. */
export function buildSeatbeltProfile(config: SandboxConfig, writableTmp: string, proxyPort?: number): string {
  const lines = [
    '(version 1)',
    '(deny default)',
    '(allow process-exec)',
    '(allow process-fork)',
    '(allow process-info* (target self))',
    '(allow signal (target self))',
    '(allow sysctl-read)',
    '(allow mach-lookup)',
    '(allow ipc-posix-shm)',
    '(allow user-preference-read)',
    '(allow file-ioctl)',
    '(allow pseudo-tty)',
    '(allow file-read*)',
    ...config.filesystem.denyRead.map(p => `(deny file-read* (subpath ${seatbeltString(p)}))`),
    ...[...config.filesystem.allowWrite, writableTmp].map(p => `(allow file-write* (subpath ${seatbeltString(p)}))`),
    '(allow file-write-data (literal "/dev/null") (literal "/dev/tty") (literal "/dev/ptmx"))',
    '(allow file-write* (subpath "/dev/pts"))',
    ...config.filesystem.denyWrite.map(p => `(deny file-write* (subpath ${seatbeltString(p)}))`),
    ...config.filesystem.denyRead.map(p => `(deny file-write* (subpath ${seatbeltString(p)}))`),
    // Exact exempt files win over the directory denies above; the
    // parent directory may be created, never written through.
    ...(config.filesystem.exemptFiles ?? []).flatMap(p => [
      `(allow file-read* (literal ${seatbeltString(p)}))`,
      `(allow file-write* (literal ${seatbeltString(p)}))`,
      `(allow file-write-create (literal ${seatbeltString(p.slice(0, p.lastIndexOf('/')))}))`,
    ]),
  ];
  if (proxyPort !== undefined) {
    lines.push(`(allow network-outbound (remote ip "localhost:${proxyPort}"))`);
  }
  return lines.join('\n');
}

export function buildSandboxInvocation(
  platform: SandboxPlatform,
  config: SandboxConfig,
  command: string,
  options: { helperPath?: string; writableTmp: string; proxyPort?: number;
    /** Prebuilt sandbox environment (env.ts); system vars below win. */
    env?: Record<string, string> },
): SandboxInvocation {
  const env: Record<string, string> = { ...options.env, TMPDIR: options.writableTmp };
  if (options.proxyPort !== undefined) {
    const proxy = `http://127.0.0.1:${options.proxyPort}`;
    env.HTTP_PROXY = proxy;
    env.HTTPS_PROXY = proxy;
    env.ALL_PROXY = proxy;
    env.http_proxy = proxy;
    env.https_proxy = proxy;
    env.all_proxy = proxy;
    env.NO_PROXY = '';
    env.no_proxy = '';
  }
  if (platform === 'macos') {
    return {
      argv: ['/usr/bin/sandbox-exec', '-p',
        buildSeatbeltProfile(config, options.writableTmp, options.proxyPort),
        '/bin/sh', '-c', command],
      env,
    };
  }
  if (platform === 'linux' || platform === 'wsl') {
    if (!options.helperPath) throw new Error('Sandbox helper is unavailable');
    const argv = [options.helperPath];
    for (const root of [...config.filesystem.allowWrite, options.writableTmp]) argv.push('--rw', root);
    for (const p of config.filesystem.denyRead) argv.push('--deny-read', p);
    for (const p of config.filesystem.denyWrite) argv.push('--deny-write', p);
    for (const p of config.filesystem.exemptFiles ?? []) {
      argv.push('--allow-file', p);
      argv.push('--allow-create-dir', p.slice(0, p.lastIndexOf('/')));
    }
    if (options.proxyPort !== undefined) argv.push('--proxy-port', String(options.proxyPort));
    argv.push('--', '/bin/sh', '-c', command);
    return { argv, env };
  }
  throw new Error('Sandbox unavailable: ' + platform + ' is not supported (requires macOS, Linux or WSL2)');
}
