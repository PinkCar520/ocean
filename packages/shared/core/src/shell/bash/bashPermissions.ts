import type { PermissionDecision, PermissionAction } from '../../permission-policy.js';
import { literalBashReadOnly } from '../bashReadOnly.js';
import type { LiteralBashSegment } from './commands.js';
import { analyzeReferenceBash, referenceBashCreatePaths } from './evidence.js';
import { agreesWithBashStructure } from './parsedCommand.js';
import { checkSedConstraints } from './sedValidation.js';
import { changesBashShellState, collectBashCommandDecisions, reduceBashCommandRestrictions, type BashPermissionPolicyPort } from './bashCommandHelpers.js';

export interface BashPermissionHostEvidence {
  verifiedDefaultCwd:boolean;
  verifiedScopedRead:boolean;
  isScopedRead:()=>boolean;
  isPlanRead:()=>boolean;
  restrictionCandidates:readonly string[];
  additionalRestrictions:()=>readonly PermissionDecision[];
}

/** Shared deterministic permission decision. The Host owns path verification,
 * workspace trust, sandbox selection, session grants and approval binding.
 * Core cannot mint that evidence from model input. This consolidates the
 * existing CLI decision path; it does not broaden the authorized subset. */
export function evaluateBashPermissions(
  input:Record<string,unknown>,segments:readonly LiteralBashSegment[],
  policy:BashPermissionPolicyPort,host:BashPermissionHostEvidence,
):PermissionAction {
  const {current,parts,normalizedRestrictions}=collectBashCommandDecisions(input,segments,policy,host.restrictionCandidates);
  const nativePlan=policy.getMode?.()==='plan';
  const planRead=nativePlan&&host.isPlanRead();
  if(nativePlan&&!planRead)return 'deny';
  const decisions=[current,...parts,...normalizedRestrictions];
  const restriction=reduceBashCommandRestrictions([...decisions,...host.additionalRestrictions()],planRead);
  if(restriction)return restriction;
  if(planRead&&!decisions.some(d=>d.managedRulesOnly))return 'allow';
  const fallback=()=>current.action==='deny'?'deny' as const:'ask' as const;
  // The complete reference Sed validator adds a restriction only. Never
  // confer permission to native writes before BP03 path/mode integration.
  if(typeof input.command==='string'&&segments.some(segment=>segment.words[0]==='sed')&&
      checkSedConstraints({command:input.command},{mode:policy.getMode?.()??'default'}).behavior==='ask')return fallback();
  if(!segments.length)return fallback();
  if(analyzeReferenceBash(input.command).kind!=='simple')return fallback();
  if(!agreesWithBashStructure(input.command,segments))return fallback();
  const cwdAllowed=!input.cwd||input.cwd==='.'||host.verifiedDefaultCwd;
  if(host.isScopedRead()){
    if(host.verifiedScopedRead&&cwdAllowed&&decisions.every(d=>!d.managedRulesOnly&&d.action!=='deny'))return 'allow';
    return fallback();
  }
  if(segments.some(segment=>segment.redirects?.length))return fallback();
  if(segments.length>1&&segments.some(segment=>changesBashShellState(segment.words[0])))return fallback();
  if(current.action==='allow'&&current.source==='session')return 'allow';
  const authorized=segments.every((segment,i)=>{
    const part=parts[i];
    if(part.action==='allow'&&['rule','session','mode'].includes(part.source))return true;
    return !current.managedRulesOnly&&cwdAllowed&&part.action!=='deny'&&
      (!!literalBashReadOnly(segment)||!!referenceBashCreatePaths(policy.getMode?.()??'default',segment.words));
  });
  return authorized?'allow':fallback();
}
