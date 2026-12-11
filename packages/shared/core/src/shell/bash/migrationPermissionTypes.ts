import type { FilesystemPermissionSuggestion } from '../../permissions/filesystem.js';
export type ReferenceDecisionReason =
  | {type:'other'|'safetyCheck';reason:string}
  | {type:'mode';mode:string}
  | {type:'rule';reason?:string};

/** Reference result transport; only the native permission policy grants execution. */
export type PermissionResult =
  | {behavior:'allow';updatedInput?:{command:string};decisionReason?:ReferenceDecisionReason;message?:string}
  | {behavior:'ask';message:string;decisionReason?:ReferenceDecisionReason;isBashSecurityCheckForMisparsing?:boolean;blockedPath?:string;suggestions?:FilesystemPermissionSuggestion[]}
  | {behavior:'deny';message:string;decisionReason?:ReferenceDecisionReason}
  | {behavior:'passthrough';message:string};
export interface ToolPermissionContext {mode:string;}
