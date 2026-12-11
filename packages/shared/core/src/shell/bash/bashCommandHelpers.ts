import type { PermissionDecision } from '../../permission-policy.js';
import type { LiteralBashSegment } from './commands.js';

export interface BashPermissionPolicyPort {
  evaluateDecision(toolName:string,args?:Record<string,unknown>):PermissionDecision;
  getMode?():string;
}

export function changesBashShellState(exe:string):boolean {
  return /^(?:cd|pushd|popd|export|unset|alias|unalias|source|\\.|eval|exec|set|shopt|hash|enable|trap|read|umask)$/.test(exe);
}

/** Evaluate the original command, then each segment and its restriction-only
 * normalized forms. A normalized Allow is not a grant. Preserve rule
 * provenance and the full command text for existing Host policy matching. */
export function collectBashCommandDecisions(
  input:Record<string,unknown>, segments:readonly LiteralBashSegment[],
  policy:BashPermissionPolicyPort, restrictionCandidates:readonly string[],
) {
  const current=policy.evaluateDecision('bash',input);
  const parts=segments.map(segment=>policy.evaluateDecision('bash',{...input,command:segment.text}));
  const texts=new Set(segments.map(segment=>segment.text));
  const normalizedRestrictions=[...new Set([...restrictionCandidates,
    ...segments.flatMap(segment=>segment.commandText?[segment.commandText]:[])])]
    .filter(command=>command!==input.command&&!texts.has(command))
    .map(command=>policy.evaluateDecision('bash',{...input,command}));
  return {current,parts,normalizedRestrictions};
}
export function reduceBashCommandRestrictions(decisions:readonly PermissionDecision[],planRead:boolean):'deny'|'ask'|undefined {
  if(decisions.some(d=>d.action==='deny'&&d.source!=='default'&&
    !(planRead&&d.source==='plan'&&!d.managedRulesOnly)))return 'deny';
  if(decisions.some(d=>d.action==='ask'&&d.source!=='default'))return 'ask';
}
