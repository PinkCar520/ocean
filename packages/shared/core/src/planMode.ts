import { planModeInputSchema } from '@ocean/contracts';
import type { PermissionAction, PermissionMode } from './permission-policy.js';
import type { ToolPolicyContext } from './tool-runtime.js';
import { EXIT_PLAN_MODE_V2_TOOL_PROMPT } from './planning/ExitPlanModeTool/prompt.js';

/** Host adapters provide storage, current policy and session identity; Core owns the tool lifecycle and approval receipts. */
export interface PlanningPermissionPort {
  planModeTransitionBlock(direction: 'enter' | 'exit'): string | undefined;
  allowsPlanFile(name: string, file: string, sessionId: string): boolean;
  evaluate(toolName: string, args?: Record<string, unknown>): PermissionAction;
  applyPlanModeTransition(direction: 'enter' | 'exit', expected: { sessionId: string; policyVersion: string }): PermissionMode;
  getPolicyVersion(): string;
}
export interface PlanningFileReview { path: string; content: string; digest: string }
export interface PlanningFilePort {
  readonly path: string;
  verify(): void;
  read(): PlanningFileReview | undefined;
}

export const isPlanModeTool=(name:string):boolean=>name==='EnterPlanMode'||name==='ExitPlanMode';
const enterInput=planModeInputSchema;
const exitInput=planModeInputSchema;
type ApprovedTransition={name:string; input:string; version:string; planDigest?:string};

/** Reference EnterPlanModeTool / ExitPlanModeV2Tool: distinct permission
 * lifecycle, interactive consent and restoration of the previous mode.
 * This Core lifecycle is deliberately root interactive only. Approval evidence
 * is run-local and single-use; neither a tool argument nor an allow rule
 * supplies consent. Exit reviews the actual private plan file and binds
 * approval to its digest, not to model-provided plan text. */
export function createInteractivePlanModeTools(options:{
  policy:PlanningPermissionPort; sessionId:string; currentSessionId:()=>string;
  signal:AbortSignal; verifyTrust?:()=>void; planFile:PlanningFilePort;
}){
  const approvals=new Map<string,ApprovedTransition>();
  const blocked=(direction:'enter'|'exit')=>{
    if(options.signal.aborted||options.currentSessionId()!==options.sessionId)return 'Plan approval session is no longer active.';
    try{options.verifyTrust?.();return options.policy.planModeTransitionBlock(direction);}
    catch{return 'Workspace trust could not be verified.';}
  };
  function reviewPlan():PlanningFileReview|undefined{
    if(blocked('exit')||!options.policy.allowsPlanFile('file_read',options.planFile.path,options.sessionId))return undefined;
    try{return options.planFile.read();}catch{return undefined;}
  }
  function definition(name:'EnterPlanMode'|'ExitPlanMode',direction:'enter'|'exit'){
    const inputSchema=direction==='enter'?enterInput:exitInput;
    return {
      description:direction==='enter'
        ?'Request a read-only planning phase before implementation when the user asks to review the approach or when competing designs would materially change scope, risk or rework. Consider what you have learned from inspection. Ask a focused question instead if only a fact is missing. Skip formal planning when the approach is clear, regardless of file count. For chat-only proposals, respond without writing a plan file. Wait for consent and use only the private path returned by this tool. Re-enter if new evidence invalidates the approved approach.'
        :EXIT_PLAN_MODE_V2_TOOL_PROMPT + '\nPlan approval restores the prior permission policy; it does not grant new tool permissions.',
      inputSchema, requiresApproval:true,
      beforeApproval:async(input:unknown)=>{
        if(!inputSchema.safeParse(input).success)return 'Invalid Plan mode tool arguments.';
        const reason=blocked(direction);
        if(reason)return reason;
        if(options.policy.evaluate(name,{})==='deny')return 'Plan mode transition denied by policy.';
        try{options.planFile.verify();if(direction==='exit'&&!reviewPlan()?.content.trim())return 'Write the complete plan to '+options.planFile.path+' before requesting approval.';}
        catch{return 'The plan file cannot be safely reviewed.';}
        return undefined;
      },
      execute:async(input:unknown,call:{toolCallId?:string;abortSignal?:AbortSignal})=>{
        const receipt=call.toolCallId?approvals.get(call.toolCallId):undefined;
        if(call.toolCallId)approvals.delete(call.toolCallId);
        const parsed=inputSchema.safeParse(input);
        if(!parsed.success||!receipt||receipt.name!==name||receipt.input!==JSON.stringify(parsed.data))
          return {error:'Plan mode transition requires a fresh, exact user approval.'};
        if(call.abortSignal?.aborted)return {error:'Plan mode transition cancelled.'};
        const reason=blocked(direction);
        if(reason)return {error:reason};
        if(options.policy.evaluate(name,parsed.data)==='deny')return {error:'Plan mode transition denied by policy.'};
        try{
          options.planFile.verify();
          const reviewed=direction==='exit'?reviewPlan():undefined;
          if(direction==='exit'&&(!reviewed||reviewed.digest!==receipt.planDigest))return {error:'Plan changed since approval; request a fresh review.'};
          const mode=options.policy.applyPlanModeTransition(direction,{sessionId:options.sessionId,policyVersion:receipt.version});
          return {data:{mode,filePath:options.planFile.path,...(reviewed&&{plan:reviewed.content}),message:direction==='enter'
            ?'Entered Plan mode. Explore read-only. Write or edit only the plan file at '+options.planFile.path+' and call ExitPlanMode when ready.'
            :'Plan approved. Restored permission mode: '+mode+'. Continue under all active permissions.'}};
        }catch(error){return {error:error instanceof Error?error.message:String(error)};}
      },
    };
  }
  return {
    tools:{EnterPlanMode:definition('EnterPlanMode','enter'),ExitPlanMode:definition('ExitPlanMode','exit')},
    reviewPlan,
    /** Called only by the native root approval callback after a one-time Yes. */
    recordApproval(context:ToolPolicyContext,version:string,review?:PlanningFileReview):boolean{
      const direction=context.toolName==='EnterPlanMode'?'enter':'exit';
      if(!isPlanModeTool(context.toolName)||context.skillApprovalContext||blocked(direction)||
          version!==options.policy.getPolicyVersion())return false;
      const parsed=(direction==='enter'?enterInput:exitInput).safeParse(context.input);
      if(!parsed.success||approvals.has(context.invocationId))return false;
      if(options.policy.evaluate(context.toolName,parsed.data)==='deny')return false;
      if(direction==='exit'){
        const actual=reviewPlan();
        if(!review||!actual||!actual.content.trim()||review.path!==actual.path||review.digest!==actual.digest||review.content!==actual.content)return false;
      }
      approvals.set(context.invocationId,{name:context.toolName,input:JSON.stringify(parsed.data),version,...(review&&{planDigest:review.digest})});
      return true;
    },
  };
}
