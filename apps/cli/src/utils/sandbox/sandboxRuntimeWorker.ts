import { spawn, type ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createSandboxManager, type BaseSandboxManagerPort } from './sandboxManager.js';
import type { SandboxRuntimeConfig } from './sandboxAdapter.js';

/** A fresh process is required because the upstream SandboxManager uses
 * process-global state (cwd, proxy, mounts, cleanup and signal handlers).
 * The parent resolves the trusted package and supplies private config. */
async function main(): Promise<void> {
  const [modulePath, settingsPath, command] = process.argv.slice(2);
  if (!modulePath || !settingsPath || !command) throw new Error('Missing sandbox invocation');
  const runtime = await import(pathToFileURL(modulePath).href) as {
    SandboxManager: BaseSandboxManagerPort;
    SandboxRuntimeConfigSchema: { parse(value: unknown): SandboxRuntimeConfig };
  };
  const config = runtime.SandboxRuntimeConfigSchema.parse(JSON.parse(await readFile(settingsPath, 'utf8')));
  const manager = createSandboxManager(runtime.SandboxManager, config);
  const interrupted = new AbortController();
  let child: ChildProcess | undefined;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const signalGroup = (signal: NodeJS.Signals) => {
    if (!child?.pid) return;
    try { process.kill(-child.pid, signal); } catch { /* process already exited */ }
  };
  const interrupt = () => {
    interrupted.abort(new Error('Sandbox execution interrupted'));
    signalGroup('SIGTERM');
    if (!killTimer) {
      killTimer = setTimeout(() => signalGroup('SIGKILL'), 2000);
      killTimer.unref();
    }
  };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    await manager.initialize();
    const sandboxedCommand = await manager.wrapWithSandbox(command, undefined, undefined, interrupted.signal);
    interrupted.signal.throwIfAborted();
    // Same runtime wrapping and shell spawn contract as reference SRT CLI.
    // Only the returned wrapped string is executed, never the original input.
    child = spawn(sandboxedCommand, {
      shell: true, detached: true, stdio: ['ignore', 'inherit', 'pipe'],
    });
    let stderr = '';
    const maxDiagnosticChars = 64 * 1024;
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      process.stderr.write(chunk);
      if (stderr.length < maxDiagnosticChars) stderr += chunk.slice(0, maxDiagnosticChars - stderr.length);
    });
    const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      child!.once('error', reject);
      child!.once('close', (code, signal) => resolve({ code, signal }));
    });
    // Ensure any lingering subprocess in the invocation group is terminated
    // before releasing the runtime network proxy or mount resources.
    signalGroup('SIGKILL');
    interrupted.signal.throwIfAborted();
    if (result.signal || result.code !== 0) {
      const annotated = manager.annotateStderrWithSandboxFailures(command, stderr);
      if (annotated && annotated !== stderr) process.stderr.write('\n' + annotated + '\n');
      process.exitCode = result.code && result.code > 0 ? result.code : 1;
    }
  } finally {
    signalGroup('SIGKILL');
    if (killTimer) clearTimeout(killTimer);
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
    try { manager.cleanupAfterCommand(); } finally { await manager.reset(); }
  }
}

main().catch(error => {
  process.stderr.write('Sandbox execution failed: ' + (error instanceof Error ? error.message : String(error)) + '\n');
  process.exitCode = 1;
});
