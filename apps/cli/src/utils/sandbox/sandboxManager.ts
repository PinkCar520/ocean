import type { SandboxRuntimeConfig } from './sandboxAdapter.js';

/** Host adapter for the library API in @anthropic-ai/sandbox-runtime 0.0.83.
 * Reference: restored-src/src/utils/sandbox/sandbox-adapter.ts, initialize,
 * wrapWithSandbox, refreshConfig, reset and BaseSandboxManager forwards.
 * The runtime is installed by the Host; its private singleton belongs to
 * one invocation worker, never to the entire multi-session CLI process. */
export interface BaseSandboxManagerPort {
  initialize(config: SandboxRuntimeConfig, ask?: (host: unknown) => Promise<boolean>, enableLogMonitor?: boolean): Promise<void>;
  isSupportedPlatform(): boolean;
  checkDependencies(): { errors: string[]; warnings: string[] };
  isSandboxingEnabled(): boolean;
  updateConfig(config: SandboxRuntimeConfig): void;
  wrapWithSandbox(command: string, binShell?: string, customConfig?: Partial<SandboxRuntimeConfig>, abortSignal?: AbortSignal): Promise<string>;
  cleanupAfterCommand(): void;
  getSandboxViolationStore(): unknown;
  annotateStderrWithSandboxFailures(command: string, stderr: string): string;
  reset(): Promise<void>;
}

export function createSandboxManager(BaseSandboxManager: BaseSandboxManagerPort, runtimeConfig: SandboxRuntimeConfig) {
  let initializationPromise: Promise<void> | undefined;
  function initialize(): Promise<void> {
    if (initializationPromise) return initializationPromise;
    // Reference initialization promise is assigned before any asynchronous
    // work. In Ocean, an unavailable sandbox is an error, never a fallback.
    initializationPromise = Promise.resolve().then(async () => {
      if (!BaseSandboxManager.isSupportedPlatform()) throw new Error('Sandbox platform is unsupported');
      const dependencies = BaseSandboxManager.checkDependencies();
      if (dependencies.errors.length) throw new Error('Sandbox dependencies missing: ' + dependencies.errors.join(', '));
      // The reference wraps the callback to enforce managed domain policy.
      // Ocean has no interactive network approval port yet: unknown hosts
      // must be denied, even when no managed-only flag is set.
      await BaseSandboxManager.initialize(runtimeConfig, async () => false, true);
      if (!BaseSandboxManager.isSandboxingEnabled()) throw new Error('Sandbox failed to initialize');
    }).catch(error => {
      initializationPromise = undefined;
      throw error;
    });
    return initializationPromise;
  }

  async function wrapWithSandbox(
    command: string,
    binShell?: string,
    customConfig?: Partial<SandboxRuntimeConfig>,
    abortSignal?: AbortSignal,
  ): Promise<string> {
    if (!initializationPromise) throw new Error('Sandbox failed to initialize. ');
    await initializationPromise;
    abortSignal?.throwIfAborted();
    if (!BaseSandboxManager.isSandboxingEnabled()) throw new Error('Sandbox no longer enabled');
    // Only the Host's immutable config can be used. No caller override.
    if (customConfig !== undefined) throw new Error('Per-command sandbox overrides are not supported');
    const wrapped = await BaseSandboxManager.wrapWithSandbox(command, binShell, undefined, abortSignal);
    if (!wrapped || wrapped === command) throw new Error('Sandbox runtime did not wrap command');
    return wrapped;
  }

  function refreshConfig(): void {
    if (!initializationPromise || !BaseSandboxManager.isSandboxingEnabled()) throw new Error('Sandbox not initialized');
    BaseSandboxManager.updateConfig(runtimeConfig);
  }

  async function reset(): Promise<void> {
    initializationPromise = undefined;
    await BaseSandboxManager.reset();
  }

  return {
    initialize,
    wrapWithSandbox,
    refreshConfig,
    reset,
    checkDependencies: () => BaseSandboxManager.checkDependencies(),
    isSupportedPlatform: () => BaseSandboxManager.isSupportedPlatform(),
    isSandboxingEnabled: () => BaseSandboxManager.isSandboxingEnabled(),
    getSandboxViolationStore: () => BaseSandboxManager.getSandboxViolationStore(),
    annotateStderrWithSandboxFailures: (command: string, stderr: string) => BaseSandboxManager.annotateStderrWithSandboxFailures(command, stderr),
    cleanupAfterCommand: () => BaseSandboxManager.cleanupAfterCommand(),
  };
}
