import { literalBashReadOnly, splitLiteralBash } from '@ocean/core';
import type { PermissionDecision } from '@ocean/core/permission-policy';
import type { PermissionPolicy } from '../utils/permission-policy.js';

export function inspectBashCommand(input: Record<string, unknown>) {
  const parsed = splitLiteralBash(input.command);
  if (!parsed) return { segments: [] as string[], parsed: [], reason: 'Shell syntax requires review' };
  const unclassified = parsed.find(segment => !literalBashReadOnly(segment));
  return { segments: parsed.map(segment => segment.text), parsed,
    reason: input.cwd && input.cwd !== '.' ? 'An explicit working directory requires review'
      : unclassified ? 'Needs approval for ' + unclassified.text.slice(0,160) : undefined };
}

/** Whole-command restrictions and every subcommand are checked first.
 * Only independently allowed or proven read-only segments may proceed. */
export function bashPermissionDecision(input: Record<string, unknown>, policy: Pick<PermissionPolicy,'evaluateDecision'>): 'allow' | 'ask' | 'deny' {
  const review = inspectBashCommand(input);
  const current = policy.evaluateDecision('bash', input);
  const parts = review.parsed.map(segment => policy.evaluateDecision('bash', { ...input, command: segment.text }));
  const explicitDeny = (d: PermissionDecision) => d.action === 'deny' && d.source !== 'default';
  const explicitAsk = (d: PermissionDecision) => d.action === 'ask' && d.source !== 'default';
  if (explicitDeny(current) || parts.some(explicitDeny)) return 'deny';
  if (explicitAsk(current) || parts.some(explicitAsk)) return 'ask';
  if (!review.parsed.length) return current.action === 'deny' ? 'deny' : 'ask';
  if (current.action === 'allow' && current.source === 'session') return 'allow';
  const authorized = review.parsed.every((segment,i) => {
    const part = parts[i];
    if (part.action === 'allow' && ['rule','session','mode'].includes(part.source)) return true;
    return !current.managedRulesOnly && (!input.cwd || input.cwd === '.') &&
      !!literalBashReadOnly(segment) && part.action !== 'deny';
  });
  if (authorized) return 'allow';
  return current.action === 'deny' ? 'deny' : 'ask';
}

/** Rewrite only verified, literal Git read commands; quoted text and
 * mutation commands are never accidentally rewritten by a global regex. */
export function hardenedBashCommand(input: {command: string; cwd?: string}): string {
  const review = inspectBashCommand(input);
  if (!review.parsed.length) return input.command;
  return review.parsed.map(segment => {
    const read = literalBashReadOnly(segment);
    let text = segment.text;
    if (read?.git) {
      text = text.replace(/^git +/, 'git --no-pager --no-optional-locks -c core.fsmonitor=false -c log.showSignature=false ');
      if (['diff','log','show'].includes(segment.words[1])) text = text.replace(/ (diff|log|show)(?= |$)/, ' $1 --no-ext-diff --no-textconv');
    }
    return text + (segment.operator ? ' ' + segment.operator + ' ' : '');
  }).join('');
}
