import type { ReferencePathPermissionContext, ReferenceReadOnlyHost } from './validationHost.js';
import type { PermissionRule, PermissionRuleValue, ReferenceDecisionReason } from './migrationPermissionTypes.js';

export type BashInput={command:string;cwd?:string};
/** Reference engine inputs are host-owned; production authorization remains
 * with the native versioned policy and Host execution safety boundary. */
export interface ReferenceBashPermissionContext extends ReferencePathPermissionContext {
  readOnlyHost:ReferenceReadOnlyHost;
  getRules(behavior:'allow'|'ask'|'deny'):ReadonlyMap<string,PermissionRule>;
  shouldUseSandbox(input:BashInput):boolean;
}
export interface ToolUseContext {
  getAppState():{toolPermissionContext:ReferenceBashPermissionContext};
  abortController:AbortController;
  options:{isNonInteractiveSession:boolean};
}
export const BashTool={name:'Bash'} as const;
export function getRuleByContentsForTool(context:ReferenceBashPermissionContext,_tool:typeof BashTool,behavior:'allow'|'ask'|'deny'):Map<string,PermissionRule>{
  return new Map(context.getRules(behavior));
}
export function permissionRuleValueToString(rule:PermissionRuleValue):string{
  return rule.ruleContent===undefined?rule.toolName:rule.toolName+'('+rule.ruleContent+')';
}
export function createPermissionRequestMessage(tool:string,reason?:ReferenceDecisionReason):string {
  return 'Permission required for '+tool+(reason&&'reason' in reason&&reason.reason?': '+reason.reason:'.');
}
export function count<T>(items:readonly T[],predicate:(item:T)=>boolean):number{
  return items.filter(predicate).length;
}
// External distribution: no internal classifiers, shadow mode, or sandbox
// auto-allow until the actual host execution boundary has been accepted.
export function feature(_name:string):boolean{return false;}
export function getFeatureValue_CACHED_MAY_BE_STALE<T>(_name:string,fallback:T):T{return fallback;}
// Do not permit a foreign environment flag to disable Ocean's injection checks.
export function isEnvTruthy(_value:unknown):boolean{return false;}
export class AbortError extends Error{constructor(){super('Aborted');this.name='AbortError';}}
export class APIUserAbortError extends AbortError{}
export function logForDebugging(_message:string,_options?:{level?:string}):void{
  // Reference diagnostics are retained in the source; raw command data is not logged.
}
export function windowsPathToPosixPath(value:string):string{
  if(value.startsWith('\\\\'))return value.replace(/\\/g,'/');
  const match=value.match(/^([A-Za-z]):[/\\]/);
  if(match)return '/'+match[1]!.toLowerCase()+value.slice(2).replace(/\\/g,'/');
  return value.replace(/\\/g,'/');
}
