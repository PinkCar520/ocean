/** Compatibility types for the reference validators. Decisions are advisory
 * until the native Host, versioned policy and approval transaction agree.
 * BP04 will adapt the complete reference permission result contract. */
export type PermissionResult =
  | {behavior:'allow';updatedInput?:{command:string};decisionReason?:{type:'other'|'safetyCheck';reason:string};message?:string}
  | {behavior:'ask';message:string;decisionReason?:{type:'other'|'safetyCheck';reason:string};isBashSecurityCheckForMisparsing?:boolean}
  | {behavior:'passthrough';message:string};
export interface ToolPermissionContext {mode:string;}
