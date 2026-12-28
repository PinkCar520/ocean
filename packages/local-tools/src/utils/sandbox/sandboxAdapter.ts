import { runSandboxedCommand } from '@ocean/sandbox';
import { observeShellProgress, type ShellProgressListener } from '../../tools/shellProgress.js';
import type { SandboxPolicy } from './sandboxConfig.js';
import { shouldUseSandbox } from './shouldUseSandbox.js';
export { convertToSandboxConfig, convertToSandboxConfigWithWarnings, convertToSandboxRuntimeConfig, resolvePathPatternForSandbox } from './sandboxConfig.js';
export type { SandboxConfig, SandboxPolicy, SandboxRuntimeConfig } from './sandboxConfig.js';

export function isSandboxingEnabled(policy: SandboxPolicy): boolean {
  // failIfUnavailable implies enabled (see shouldUseSandbox).
  return policy.enabled || policy.failIfUnavailable === true;
}

interface ExecutionOptions {
  cwd: string; timeout: number; maxBuffer: number; signal?: AbortSignal;
}

/** Thin CLI接入 over @ocean/sandbox: policy projection stays in
 * sandboxConfig.ts, OS enforcement lives in the package. */
export async function wrapWithSandbox(
  command: string, policy: SandboxPolicy, options: ExecutionOptions, verifyPolicy?: () => void, progress?: ShellProgressListener,
): Promise<{ stdout: string; stderr: string }> {
  if (!shouldUseSandbox({ command }, policy) || !policy.config) throw new Error('Missing required sandbox policy');
  return runSandboxedCommand(command, policy.config, {
    ...options,
    verifyPolicy,
    observe: child => observeShellProgress(child, progress),
  });
}

export function shellQuote(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}
