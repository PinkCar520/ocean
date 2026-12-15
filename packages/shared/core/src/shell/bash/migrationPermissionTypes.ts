import type { FilesystemPermissionSuggestion } from '../../permissions/filesystem.js';
import type { AutoPolicies, PermissionMode } from '../../permission-policy.js';
export type PermissionRuleValue={toolName:string;ruleContent?:string};
export type PermissionRule={source:string;ruleBehavior:'allow'|'ask'|'deny';ruleValue:PermissionRuleValue};
export type PermissionUpdate=FilesystemPermissionSuggestion|{type:'addRules';rules:readonly PermissionRuleValue[];behavior:'allow';destination:'localSettings'|'session'};
export type PendingClassifierCheck={command:string;cwd:string;descriptions:string[]};
export type ReferenceDecisionReason =
  | {type:'other'|'safetyCheck';reason:string}
  | {type:'autoPolicy';policy:'acceptEdits'}
  | {type:'rule';reason?:string;rule?:PermissionRule}
  | {type:'subcommandResults';reasons:Map<string,PermissionResult>}
  | {type:'classifier';classifier:string;reason:string};
export type PermissionDecisionReason=ReferenceDecisionReason;
type Common={decisionReason?:ReferenceDecisionReason;suggestions?:PermissionUpdate[];pendingClassifierCheck?:PendingClassifierCheck};
export type PermissionResult = Common & (
  | {behavior:'allow';updatedInput?:{command:string};message?:string}
  | {behavior:'ask';message:string;isBashSecurityCheckForMisparsing?:boolean;blockedPath?:string}
  | {behavior:'deny';message:string}
  | {behavior:'passthrough';message:string}
);
export interface ToolPermissionContext {mode:PermissionMode;autoPolicies?:AutoPolicies;planning?:boolean;}
