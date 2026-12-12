import { splitLiteralBash } from '@ocean/core';
import { recordGitOperation, debugCaptureToken } from '../observability/debugLog.js';

// Adapted from reference tools/shared/gitOperationTracking.ts.
// These are observed command receipts, not independent proof of remote state.
export const gitOperationKinds = ['commit', 'amend', 'cherry_pick', 'push', 'pull', 'merge', 'rebase', 'pr_create', 'pr_edit', 'pr_merge', 'pr_comment', 'pr_close', 'pr_ready'] as const;
export type GitOperationKind = typeof gitOperationKinds[number];
export type GitOperationReceipt = { operation: GitOperationKind; evidence: 'command_output'; commitSha?: string; prNumber?: number };

export function classifyGitOperation(command: string, shell: 'bash' | 'powershell'): GitOperationKind | undefined {
  // Do not attribute the exit status of a compound command to one of its
  // children. The reference regex is useful for analytics, not that proof.
  if (shell === 'powershell' && /[\x60$@\r\n;&|<>]/.test(command)) return undefined;
  const segments = splitLiteralBash(command);
  if (!segments || segments.length !== 1) return undefined;
  const words = segments[0].words;
  const executable = words[0];
  if (executable === 'gh') {
    if (words[1] !== 'pr') return undefined;
    switch (words[2]) {
      case 'create': return 'pr_create';
      case 'edit': return 'pr_edit';
      case 'merge': return 'pr_merge';
      case 'comment': return 'pr_comment';
      case 'close': return 'pr_close';
      case 'ready': return 'pr_ready';
      default: return undefined;
    }
  }
  if (executable === 'glab' && words[1] === 'mr' && words[2] === 'create') return 'pr_create';
  if (executable !== 'git') return undefined;
  let i = 1;
  while (i < words.length) {
    if (words[i] === '-C' || words[i] === '-c') { i += 2; continue; }
    if (/^--(?:git-dir|work-tree|namespace)=/.test(words[i])) { i++; continue; }
    break;
  }
  switch (words[i]) {
    case 'commit': return words.slice(i + 1).includes('--amend') ? 'amend' : 'commit';
    case 'cherry-pick': return 'cherry_pick';
    case 'push': return words.slice(i + 1).some(word => ['--dry-run', '-n'].includes(word)) ? undefined : 'push';
    case 'pull': return 'pull';
    case 'merge': return 'merge';
    case 'rebase': return 'rebase';
    default: return undefined;
  }
}

export function detectGitOperation(command: string, output: string, shell: 'bash' | 'powershell'): GitOperationReceipt | undefined {
  const operation = classifyGitOperation(command, shell);
  if (!operation) return undefined;
  const receipt: GitOperationReceipt = { operation, evidence: 'command_output' };
  if (['commit', 'amend', 'cherry_pick'].includes(operation)) {
    const sha = output.match(/^\[[\w./-]+(?: \(root-commit\))? ([0-9a-f]{4,64})\]/m)?.[1];
    if (!sha) return undefined;
    receipt.commitSha = sha;
  } else if (operation === 'push') {
    if (!/^\s*[+*-]?\s*(?:\[new branch\]|\[new tag\]|[0-9a-f]+\.\.+[0-9a-f]+)\s+\S+\s*->\s*\S+/m.test(output)) return undefined;
  } else if (operation === 'merge') {
    if (!/^(?:Fast-forward|Merge made by)/m.test(output)) return undefined;
  } else if (operation === 'rebase') {
    if (!/Successfully rebased/.test(output)) return undefined;
  } else if (operation === 'pull') {
    if (!/^(?:Fast-forward|Already up to date\.)/m.test(output)) return undefined;
  } else {
    const number = output.match(/https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/(\d+)/)?.[1]
      ?? output.match(/https?:\/\/[^/\s]+\/[^\s]+\/-\/merge_requests\/(\d+)/)?.[1]
      ?? output.match(/[Pp]ull request (?:\S+#)?#?(\d+)/)?.[1];
    if (!number || !Number.isSafeInteger(Number(number)) || Number(number) <= 0) return undefined;
    receipt.prNumber = Number(number);
  }
  return receipt;
}

export function beginGitObservation(command: string, shell: 'bash' | 'powershell') {
  const token = debugCaptureToken();
  return (stdout: string, stderr: string): GitOperationReceipt | undefined => {
    try {
      const receipt = detectGitOperation(command, stdout + '\n' + stderr, shell);
      if (receipt) recordGitOperation(token, receipt.operation, shell);
      return receipt;
    } catch { return undefined; } // Observation cannot change tool execution.
  };
}
