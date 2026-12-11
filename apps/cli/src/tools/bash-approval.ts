import { agreesWithBashStructure, literalBashReadOnly, splitLiteralBash, analyzeReferenceBash, referenceBashCreatePaths, parseShellCommand, type FilesystemPermissionSuggestion } from '@ocean/core';
import type { PermissionDecision } from '@ocean/core/permission-policy';
import type { PermissionPolicy } from '../utils/permission-policy.js';
import { bashRestrictionCandidates } from '../utils/sandbox/excludedCommands.js';
import { gitReadGlobalArgs, gitReadDiffArgs } from './local/gitReadArgs.js';
import { managedDirectorySearch } from './bashSearchTraversal.js';

/** Legacy Git rules remain restrictions on recognizable shell Git operations.
 * Reuse the existing AST/wrapper evidence; this is not a proof about arbitrary
 * scripts, aliases or dynamically generated executable names. Never import Allows. */
function gitRuleRestrictions(command: unknown, policy: Pick<PermissionPolicy, 'evaluateDecision'>): PermissionDecision[] {
  const decisions: PermissionDecision[] = [];
  for (const candidate of bashRestrictionCandidates(command)) {
    const parsed = parseShellCommand(candidate);
    if (parsed.type !== 'command' || !/(?:^|\/)git$/.test(parsed.words[0] ?? '')) continue;
    const args = parsed.words.slice(1);
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) {
      const option = args[i++];
      if (option === '-C' || option === '-c' || ['--git-dir', '--work-tree', '--namespace', '--config-env', '--exec-path'].includes(option)) i++;
    }
    const verb = args[i];
    const action = verb === 'worktree' && ['list', 'add', 'remove'].includes(args[i + 1]) ? 'worktree_' + args[i + 1] : verb;
    decisions.push(policy.evaluateDecision('local_git', { action, command: candidate }));
  }
  return decisions.filter(d => (d.source === 'rule' || d.source === 'deny-rule') && d.action !== 'allow');
}

/** A separate, bounded path-aware read candidate. The decision requires
 * Host evidence and independent AST agreement, not merely this classifier.
 * A leading cd must succeed before subsequent reads execute. */
function redirectsAgree(
  expected: NonNullable<ReturnType<typeof splitLiteralBash>>[number]['redirects'],
  actual: {op: string; target: string; fd?: number}[],
): boolean {
  const normalized = actual.map(r => ({op:r.op,target:r.target,fd:r.fd ?? (r.op === '<' ? 0 : 1)}));
  return JSON.stringify(expected ?? []) === JSON.stringify(normalized);
}

export function scopedBashRead(input: Record<string, unknown>) {
  const segments = splitLiteralBash(input.command, true);
  if (!segments?.length || segments.some(s => s.operator && s.operator !== '&&' && s.operator !== '|')) return;
  const reads = segments.map((segment,i) => literalBashReadOnly(segment, true, i>0 && segments[i-1].operator === '|'));
  if (reads.some(read => !read || read.git)) return;
  const cd = segments[0].words[0] === 'cd';
  if (segments.some((segment, i) => segment.words[0] === 'cd' && i !== 0) ||
      (cd && segments.length > 1 && segments[0].operator !== '&&')) return;
  const hasRedirects = segments.some(segment => segment.redirects?.length);
  // Reference requires review when directory change and output redirection
  // are combined, even for otherwise read-only commands.
  if (cd && hasRedirects) return;
  const managed = managedDirectorySearch(segments);
  if (!cd && !hasRedirects && !managed && !segments.some(segment => !literalBashReadOnly(segment))) return;
  const reference = analyzeReferenceBash(input.command);
  if (reference.kind !== 'simple' || reference.commands.length !== segments.length ||
      reference.commands.some((item, i) => item.command.envVars.length ||
        !redirectsAgree(segments[i].redirects, item.command.redirects) ||
        JSON.stringify(item.command.argv) !== JSON.stringify(segments[i].words))) return;
  if (!agreesWithBashStructure(input.command,segments)) return;
  return { segments, reads: reads.map(read => read!), cd, managed };
}

export function inspectBashCommand(input: Record<string, unknown>) {
  const parsed = splitLiteralBash(input.command, true);
  if (!parsed) return { segments: [] as string[], parsed: [], reason: 'Shell syntax requires review' };
  const unclassified = parsed.find(segment => !literalBashReadOnly(segment));
  return { segments: parsed.map(segment => segment.text), parsed,
    reason: input.cwd && input.cwd !== '.' ? 'An explicit working directory requires review'
      : unclassified ? 'Needs approval for ' + unclassified.text.slice(0,160) : undefined };
}

/** Whole-command restrictions and every subcommand are checked first.
 * Only independently allowed or proven read-only segments may proceed. */
export function bashPermissionDecision(input: Record<string, unknown>, policy: Pick<PermissionPolicy,'evaluateDecision'> & Partial<Pick<PermissionPolicy,'getMode'>>, verifiedDefaultCwd = false, verifiedScopedRead = false): 'allow' | 'ask' | 'deny' {
  const review = inspectBashCommand(input);
  const current = policy.evaluateDecision('bash', input);
  const parts = review.parsed.map(segment => policy.evaluateDecision('bash', { ...input, command: segment.text }));
  const normalizedRestrictions = [...new Set([...bashRestrictionCandidates(input.command),
    ...review.parsed.flatMap(segment => segment.commandText ? [segment.commandText] : [])])]
    .filter(command => command !== input.command && !review.segments.includes(command))
    .map(command => policy.evaluateDecision('bash', { ...input, command }));
  // The shared policy has a deliberately narrow generic Plan allowlist.
  // This native Host can additionally prove a single literal Git read.
  // Only a Plan-mode denial may be refined; actual Deny/Ask and managed
  // policy decisions retain precedence. Path and sandbox checks are
  // still performed by the Host before approval and execution.
  const nativePlan = policy.getMode?.() === 'plan';
  const planRead = nativePlan && isPlanReadOnlyGit(input, verifiedDefaultCwd);
  if (nativePlan && !planRead) return 'deny';
  const explicitDeny = (d: PermissionDecision) => d.action === 'deny' && d.source !== 'default' &&
    !(planRead && d.source === 'plan' && !d.managedRulesOnly);
  const explicitAsk = (d: PermissionDecision) => d.action === 'ask' && d.source !== 'default';
  const gitRestrictions = gitRuleRestrictions(input.command, policy);
  if (explicitDeny(current) || parts.some(explicitDeny) || normalizedRestrictions.some(explicitDeny) || gitRestrictions.some(explicitDeny)) return 'deny';
  if (explicitAsk(current) || parts.some(explicitAsk) || normalizedRestrictions.some(explicitAsk) || gitRestrictions.some(explicitAsk)) return 'ask';
  if (planRead && ![current, ...parts, ...normalizedRestrictions].some(d => d.managedRulesOnly)) return 'allow';
  if (!review.parsed.length) return current.action === 'deny' ? 'deny' : 'ask';
  const reference = analyzeReferenceBash(input.command);
  if (reference.kind !== 'simple') return current.action === 'deny' ? 'deny' : 'ask';
  if (reference.commands.length !== review.parsed.length ||
      reference.commands.some((item,i) => item.command.envVars.length ||
        !redirectsAgree(review.parsed[i].redirects, item.command.redirects) ||
        JSON.stringify(item.command.argv) !== JSON.stringify(review.parsed[i].words))) return 'ask';
  if (!agreesWithBashStructure(input.command,review.parsed)) return 'ask';
  if (scopedBashRead(input)) {
    const decisions = [current, ...parts, ...normalizedRestrictions];
    if (verifiedScopedRead && (!input.cwd || input.cwd === '.' || verifiedDefaultCwd) &&
        decisions.every(d => !d.managedRulesOnly && d.action !== 'deny')) return 'allow';
    return current.action === 'deny' ? 'deny' : 'ask';
  }
  if (review.parsed.some(segment => segment.redirects?.length)) return 'ask';
  // Relative operands after a shell state/cwd change cannot inherit checks
  // performed against the original working directory.
  if (review.parsed.length > 1 && review.parsed.some(segment => changesShellState(segment.words[0]))) return 'ask';
  if (current.action === 'allow' && current.source === 'session') return 'allow';
  const authorized = review.parsed.every((segment,i) => {
    const part = parts[i];
    if (part.action === 'allow' && ['rule','session','mode'].includes(part.source)) return true;
    return !current.managedRulesOnly && (!input.cwd || input.cwd === '.' || verifiedDefaultCwd) && part.action !== 'deny' &&
      (!!literalBashReadOnly(segment) || !!referenceBashCreatePaths(policy.getMode?.() ?? 'default',segment.words));
  });
  if (authorized) return 'allow';
  return current.action === 'deny' ? 'deny' : 'ask';
}

/** Plan-mode Git discovery reuses the reference-derived literal flag and
 * AST evidence. Never allow a sequence, redirect, env assignment or shell
 * state change merely because its last command is a Git read. */
export function isPlanReadOnlyGit(input: Record<string, unknown>, verifiedDefaultCwd = false): boolean {
  if (!input || (input.cwd && input.cwd !== '.' && !verifiedDefaultCwd)) return false;
  const review = inspectBashCommand(input);
  if (review.parsed.length !== 1 || !literalBashReadOnly(review.parsed[0])?.git) return false;
  const reference = analyzeReferenceBash(input.command);
  if (reference.kind !== 'simple' || reference.commands.length !== 1) return false;
  const command = reference.commands[0].command;
  return agreesWithBashStructure(input.command,review.parsed) && command.envVars.length === 0 && command.redirects.length === 0 &&
    JSON.stringify(command.argv) === JSON.stringify(review.parsed[0].words);
}

const changesShellState = (exe: string) =>
  /^(?:cd|pushd|popd|export|unset|alias|unalias|source|\.|eval|exec|set|shopt|hash|enable|trap|read|umask)$/.test(exe);

/** Reference exact/prefix suggestion semantics, with bounded locally
 * certifiable scopes. A suggestion is not permission and is only persisted
 * by the existing explicit approval/update transaction. */
export function bashPermissionSuggestions(input: Record<string, unknown>, policy: Pick<PermissionPolicy,'evaluateDecision'>): FilesystemPermissionSuggestion[] {
  const review = inspectBashCommand(input);
  if (analyzeReferenceBash(input.command).kind !== 'simple' || !review.parsed.length || (input.cwd && input.cwd !== '.') ||
      review.parsed.some(segment => segment.redirects?.length || changesShellState(segment.words[0]))) return [];
  if (!agreesWithBashStructure(input.command,review.parsed) || gitRuleRestrictions(input.command, policy).length) return [];
  const current = policy.evaluateDecision('bash', input);
  if (current.managedRulesOnly || current.action === 'deny' ||
      (current.action === 'ask' && current.source !== 'default')) return [];
  const parts = review.parsed.map(segment => policy.evaluateDecision('bash', { ...input, command: segment.text }));
  if (parts.some(p => p.managedRulesOnly || p.action === 'deny' || (p.action === 'ask' && p.source !== 'default'))) return [];
  if (bashRestrictionCandidates(input.command).some(command => {
    const d = policy.evaluateDecision('bash', { ...input, command });
    return d.managedRulesOnly || (d.action !== 'allow' && d.source !== 'default');
  })) return [];
  const rules: { toolName: 'Bash'; ruleContent: string }[] = [];
  for (const [i, segment] of review.parsed.entries()) {
    if (parts[i].action === 'allow' && parts[i].source !== 'read-only' || literalBashReadOnly(segment)) continue;
    const [exe, sub, script] = segment.words;
    const packageRunner = ['npm','pnpm','yarn','bun'].includes(exe);
    const scope = packageRunner && sub === 'run' && script && /^[a-zA-Z0-9_-]+$/.test(script)
      ? [exe,sub,script] : packageRunner && ['test','build','lint','typecheck'].includes(sub)
      ? [exe,sub] : exe === 'gh' && ['pr','run','issue','repo'].includes(sub) &&
        ['view','list','checks'].includes(script) ? [exe,sub,script] : undefined;
    if (scope && (segment.text === scope.join(' ') || segment.text.startsWith(scope.join(' ') + ' '))) {
      rules.push({toolName:'Bash',ruleContent:scope.join(' ') + ':*'});
    } else {
      // Unknown literal commands can get an exact rule only, never a
      // wildcard inferred from a shell, interpreter, wrapper or deletion.
      if (!/^[a-zA-Z0-9_./ =-]+$/.test(segment.text) ||
          /^(?:rm|sudo|su|sh|bash|zsh|eval|source|exec|env|curl|wget|chmod|chown|python\d*|node|perl|ruby)\b|^git (?:push|reset|clean|config)\b|^(?:npm|pnpm) publish\b/.test(segment.text)) return [];
      rules.push({toolName:'Bash',ruleContent:segment.text});
    }
  }
  return rules.length ? [{type:'addRules',behavior:'allow',destination:'localSettings',
    rules: [...new Map(rules.map(rule => [rule.ruleContent, rule])).values()]}] : [];
}

/** Rewrite only verified, literal Git read commands; quoted text and
 * mutation commands are never accidentally rewritten by a global regex. */
export function hardenedBashCommand(input: {command: string; cwd?: string}): string {
  const review = inspectBashCommand(input);
  if (!review.parsed.length) return input.command;
  return review.parsed.map(segment => {
    const read = literalBashReadOnly(segment);
    let text = segment.text;
    if (read && segment.words[0] === 'rg') text = text.replace(/^rg +/, 'rg --no-config ');
    if (read?.git) {
      text = text.replace(/^git +/, 'git ' + gitReadGlobalArgs.join(' ') + ' ');
      if (['diff','log','show'].includes(segment.words[1])) text = text.replace(/ (diff|log|show)(?= |$)/, ' $1 ' + gitReadDiffArgs.join(' '));
    }
    return text + (segment.operator ? ' ' + segment.operator + ' ' : '');
  }).join('');
}
