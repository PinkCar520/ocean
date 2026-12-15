import { spawn, type ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { buildSandboxInvocation } from './backend.js';
import { startSandboxProxy, type SandboxProxy } from './proxy.js';
import { getSandboxPlatform } from './platform.js';
import type { SandboxConfig } from './config.js';

/** One invocation per worker process: it owns the domain-allowlist
 * proxy and the sandboxed process group, and guarantees both are torn
 * down when the command finishes, times out or is interrupted. The
 * runner supplies private config; only the backend argv built
 * here is executed, never the original command string directly. */
async function main(): Promise<void> {
  const [settingsPath, command] = process.argv.slice(2);
  if (!settingsPath || !command) throw new Error('Missing sandbox invocation');
  const settings = JSON.parse(await readFile(settingsPath, 'utf8')) as {
    config: SandboxConfig; helperPath?: string; writableTmp: string;
  };
  const { config, helperPath, writableTmp } = settings;
  let proxy: SandboxProxy | undefined;
  let child: ChildProcess | undefined;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const signalGroup = (signal: NodeJS.Signals) => {
    if (!child?.pid) return;
    try { process.kill(-child.pid, signal); } catch { /* process already exited */ }
  };
  const interrupt = () => {
    signalGroup('SIGTERM');
    if (!killTimer) {
      killTimer = setTimeout(() => signalGroup('SIGKILL'), 2000);
      killTimer.unref();
    }
  };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    if (config.network.allowedDomains.length > 0)
      proxy = await startSandboxProxy(config.network.allowedDomains, config.network.deniedDomains);
    const invocation = buildSandboxInvocation(getSandboxPlatform().platform, config, command, {
      helperPath, writableTmp, proxyPort: proxy?.port,
    });
    // Scrub inherited proxy settings (they may carry host credentials
    // and would bypass the allowlist); invocation.env re-adds only the
    // sandbox proxy when domains are allowed.
    const env = { ...process.env };
    for (const key of Object.keys(env))
      if (/^(https?|all|no)_proxy$/i.test(key)) delete env[key];
    child = spawn(invocation.argv[0], invocation.argv.slice(1), {
      detached: true, stdio: ['ignore', 'inherit', 'inherit'],
      env: { ...env, ...invocation.env },
    });
    const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      child!.once('error', reject);
      child!.once('close', (code, signal) => resolve({ code, signal }));
    });
    // Ensure any lingering subprocess in the invocation group is
    // terminated before releasing the network proxy.
    signalGroup('SIGKILL');
    if (result.signal || result.code !== 0)
      process.exitCode = result.code && result.code > 0 ? result.code : 1;
  } finally {
    signalGroup('SIGKILL');
    if (killTimer) clearTimeout(killTimer);
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
    await proxy?.close().catch(() => undefined);
  }
}

main().catch(error => {
  process.stderr.write('Sandbox execution failed: ' + (error instanceof Error ? error.message : String(error)) + '\n');
  process.exitCode = 1;
});
