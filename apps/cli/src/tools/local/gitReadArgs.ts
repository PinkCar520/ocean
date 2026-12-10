/** Shared read-only hardening for literal Bash and trusted internal Git
 * reads. Never apply this to mutations: preserve user hooks and signing. */
export const gitReadGlobalArgs = ['--no-pager', '--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false'] as const;
export const gitReadDiffArgs = ['--no-ext-diff', '--no-textconv'] as const;

export function gitReadArgs(action: 'status' | 'diff' | 'log' | 'show' | 'branch' | 'rev-parse' | 'worktree', args: readonly string[]): string[] {
  return [...gitReadGlobalArgs, action, ...(['diff', 'log', 'show'].includes(action) ? gitReadDiffArgs : []), ...args];
}
