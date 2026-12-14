import { collectBashHostAuthorizationEvidence, resolveHostedBashPermission, changesBashShellState, agreesWithBashStructure, literalBashReadOnly, splitLiteralBash, analyzeReferenceBash, parseShellCommand, type FilesystemPermissionSuggestion } from '@ocean/core';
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

/** Host policy and execution evidence for the complete migrated engine. */
export function bashHostAuthorizationEvidence(input: Record<string, unknown>, policy: Pick<PermissionPolicy,'evaluateDecision'> & Partial<Pick<PermissionPolicy,'getSelectedMode'|'getAutoPolicies'|'isPlanning'>>, verifiedDefaultCwd = false, verifiedScopedRead = false, verifiedModeMutation = false, verifiedFiniteRead = false) {
  // Core's BashPermissionPolicyPort still names the selected-mode getter getMode.
  const port = {
    evaluateDecision: (toolName: string, args?: Record<string, unknown>) => policy.evaluateDecision(toolName, args),
    getMode: () => policy.getSelectedMode?.() ?? 'manual' as const,
    getSelectedMode: () => policy.getSelectedMode?.() ?? 'manual' as const,
    getAutoPolicies: () => policy.getAutoPolicies?.(),
    isPlanning: () => policy.isPlanning?.() === true,
  };
  return collectBashHostAuthorizationEvidence(input,inspectBashCommand(input).parsed,port,{
    verifiedDefaultCwd,verifiedScopedRead,verifiedModeMutation,verifiedFiniteRead,
    isScopedRead:()=>!!scopedBashRead(input),
    isPlanRead:()=>isPlanReadOnlyGit(input,verifiedDefaultCwd),
    restrictionCandidates:bashRestrictionCandidates(input.command),
    additionalRestrictions:()=>gitRuleRestrictions(input.command,policy),
  });
}

/** Unbound compatibility adapter. Production uses the asynchronous Host
 * adapter in toAgentToolSet and the complete reference engine. */
export function bashPermissionDecision(input: Record<string,unknown>,policy:Pick<PermissionPolicy,'evaluateDecision'> & Partial<Pick<PermissionPolicy,'getSelectedMode'|'getAutoPolicies'|'isPlanning'>>,verifiedDefaultCwd=false,verifiedScopedRead=false):'allow'|'ask'|'deny'{
  return resolveHostedBashPermission({behavior:'passthrough'},bashHostAuthorizationEvidence(input,policy,verifiedDefaultCwd,verifiedScopedRead));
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

/** Reference exact/prefix suggestion semantics, with bounded locally
 * certifiable scopes. A suggestion is not permission and is only persisted
 * by the existing explicit approval/update transaction. */
export function bashPermissionSuggestions(input: Record<string, unknown>, policy: Pick<PermissionPolicy,'evaluateDecision'>): FilesystemPermissionSuggestion[] {
  const review = inspectBashCommand(input);
  if (analyzeReferenceBash(input.command).kind !== 'simple' || !review.parsed.length || (input.cwd && input.cwd !== '.') ||
      review.parsed.some(segment => segment.redirects?.length || changesBashShellState(segment.words[0]))) return [];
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
  const review=inspectBashCommand(input);
  if(!review.parsed.length || !agreesWithBashStructure(input.command,review.parsed))return input.command;
  // Keep every byte outside the explicitly hardened segment. In particular,
  // do not reserialize quoting, inter-command whitespace or operators.
  let cursor=0,result='';
  for(const [i,segment] of review.parsed.entries()){
    const at=input.command.indexOf(segment.text,cursor);
    if(at<0)return input.command;
    const read=literalBashReadOnly(segment);
    const scopedRead=read??literalBashReadOnly(segment,true,i>0&&review.parsed[i-1].operator==='|');
    let text=segment.text;
    if(scopedRead&&segment.words[0]==='rg')text=text.replace(/^rg +/,'rg --no-config ');
    if(read?.git){
      text=text.replace(/^git +/,'git '+gitReadGlobalArgs.join(' ')+' ');
      if(['diff','log','show'].includes(segment.words[1]))text=text.replace(/ (diff|log|show)(?= |$)/,' $1 '+gitReadDiffArgs.join(' '));
    }
    result+=input.command.slice(cursor,at)+text;
    cursor=at+segment.text.length;
  }
  return result+input.command.slice(cursor);
}


/** Project the complete engine's rule proposals into the native approval
 * transaction. Only keep a native rule when the reference proposal covers its
 * entire scope. Never import a wider prefix, wildcard, path or mode update,
 * and never offer a partial compound-command grant. */
export function intersectReferenceBashSuggestions(
  native:readonly FilesystemPermissionSuggestion[],
  reference:readonly {type:string;behavior?:string;destination?:string;rules?:readonly {toolName:string;ruleContent?:string}[]}[]|undefined,
):FilesystemPermissionSuggestion[]{
  if(!native.length||!reference?.length)return [];
  const candidates=reference.flatMap(update=>
    update.type==='addRules'&&update.behavior==='allow'&&update.destination==='localSettings'
      ? (update.rules??[]).filter(rule=>rule.toolName==='Bash').map(rule=>rule.ruleContent??'') : []);
  const covers=(outer:string,inner:string)=>{
    if(!outer||!inner)return false;
    if(outer===inner)return true;
    if(!outer.endsWith(':*'))return false;
    const prefix=outer.slice(0,-2);
    // Only compare plain word-bounded prefixes, not wildcard languages.
    if(!/^[A-Za-z0-9_./ =-]+$/.test(prefix))return false;
    const command=inner.endsWith(':*')?inner.slice(0,-2):inner;
    return /^[A-Za-z0-9_./ =-]+$/.test(command)&&(command===prefix||command.startsWith(prefix+' '));
  };
  const valid=native.every(update=>update.type==='addRules'&&update.destination==='localSettings'&&
    update.rules.length>0&&update.rules.every(rule=>rule.toolName==='Bash'&&candidates.some(candidate=>covers(candidate,rule.ruleContent))));
  return valid?[...native]:[];
}
