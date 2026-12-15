import type { PermissionAction, PermissionMode } from './permission-policy.js';
import type { ToolPolicyContext } from './tool-runtime.js';
import { ExitPlanModeV2Tool, exitPlanModeResultMessage } from './planning/ExitPlanModeTool/ExitPlanModeV2Tool.js';
import { EnterPlanModeTool, enterPlanModeResultMessage } from './planning/EnterPlanModeTool/EnterPlanModeTool.js';
import { EXIT_PLAN_MODE_TOOL_NAME } from './planning/ExitPlanModeTool/constants.js';
import { planningApprovalBlock } from './planning/transitionAuthorization.js';
import { resolvePlanReview, reviewDigest, type PlanReviewResponse } from './planReview.js';

/** Host adapters provide storage, current policy and session identity; Core owns the tool lifecycle and approval receipts. */
export interface PlanningPermissionPort {
  planModeTransitionBlock(direction: 'enter' | 'exit'): string | undefined;
  allowsPlanFile(name: string, file: string, sessionId: string): boolean;
  evaluate(toolName: string, args?: Record<string, unknown>): PermissionAction;
  applyPlanModeTransition(direction: 'enter' | 'exit', expected: { sessionId: string; policyVersion: string }): PermissionMode;
  getPolicyVersion(toolName?: string): string;
}
export type { PlanReview as PlanningFileReview } from './planning/planFile.js';
import type { PlanReview as PlanningFileReview } from './planning/planFile.js';
export interface PlanningFilePort {
  readonly path: string;
  verify(): void;
  read(): PlanningFileReview | undefined;
}

export const isPlanModeTool=(name:string):boolean=>name===EnterPlanModeTool.name||name===EXIT_PLAN_MODE_TOOL_NAME;
const enterInput=EnterPlanModeTool.inputSchema;
const exitInput=ExitPlanModeV2Tool.inputSchema;
type ApprovedTransition={name:string; input:string; version:string; planDigest?:string; revisionFeedback?:string};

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
        ?EnterPlanModeTool.description
        :ExitPlanModeV2Tool.description,
      inputSchema, requiresApproval:true,
      beforeApproval:async(input:unknown)=>{
        if(!inputSchema.safeParse(input).success)return 'Invalid Plan mode tool arguments.';
        const reason=blocked(direction);
        if(reason)return reason;
        const denied=planningApprovalBlock({action:options.policy.evaluate(name,{}),policyVersion:options.policy.getPolicyVersion(name)});
        if(denied)return denied;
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
        const denied=planningApprovalBlock({action:options.policy.evaluate(name,parsed.data),policyVersion:options.policy.getPolicyVersion(name),expectedVersion:receipt.version});
        if(denied)return {error:denied};
        try{
          options.planFile.verify();
          const reviewed=direction==='exit'?reviewPlan():undefined;
          if(direction==='exit'&&(!reviewed||reviewed.digest!==receipt.planDigest))return {error:'Plan changed since approval; request a fresh review.'};
          // Revision is a trusted review receipt, not authorization to exit.
          if (direction === 'exit' && receipt.revisionFeedback !== undefined)
            return {data:{planning:true,filePath:options.planFile.path,plan:reviewed!.content,
              message:'The user requested revisions to the plan. Remain in read-only planning. Update the private plan file and request a fresh review. User feedback: ' + receipt.revisionFeedback}};
          const mode=options.policy.applyPlanModeTransition(direction,{sessionId:options.sessionId,policyVersion:receipt.version});
          return {data:{mode,filePath:options.planFile.path,...(reviewed&&{plan:reviewed.content}),message:direction==='enter'
            ?enterPlanModeResultMessage(options.planFile.path)
            :exitPlanModeResultMessage(reviewed!.content,options.planFile.path,mode)}};
        }catch(error){return {error:error instanceof Error?error.message:String(error)};}
      },
    };
  }
  return {
    tools:{EnterPlanMode:definition('EnterPlanMode','enter'),ExitPlanMode:definition('ExitPlanMode','exit')},
    reviewPlan,
    /** Called only by the trusted native root interaction callback. */
    recordApproval(context:ToolPolicyContext,version:string,review?:PlanningFileReview,response?:PlanReviewResponse):boolean{
      const direction=context.toolName==='EnterPlanMode'?'enter':'exit';
      if(!isPlanModeTool(context.toolName)||context.skillApprovalContext||blocked(direction)||
          version!==options.policy.getPolicyVersion(context.toolName))return false;
      const parsed=(direction==='enter'?enterInput:exitInput).safeParse(context.input);
      if(!parsed.success||approvals.has(context.invocationId))return false;
      if(planningApprovalBlock({action:options.policy.evaluate(context.toolName,parsed.data),policyVersion:options.policy.getPolicyVersion(context.toolName),expectedVersion:version}))return false;
      let revisionFeedback: string | undefined;
      if(direction==='exit'){
        const actual=reviewPlan();
        if(!review||!actual||!actual.content.trim()||review.path!==actual.path||review.digest!==actual.digest||review.content!==actual.content)return false;
        if (response) {
          const digest = reviewDigest(context.runId, context.invocationId, actual.content);
          const resolution = resolvePlanReview({runId:context.runId,reviewId:context.invocationId,
            plan:{text:actual.content,digest},reviewPending:true,planOnly:false,isSubagent:false,response});
          if (!resolution.ok || resolution.decision === 'cancel') return false;
          if (resolution.decision === 'revise') {
            if (response.status !== 'answered' || typeof response.answers.feedback !== 'string' ||
                response.answers.feedback.length > 2000) return false;
            revisionFeedback = response.answers.feedback;
          }
        }
      } else if (response) return false;
      approvals.set(context.invocationId,{name:context.toolName,input:JSON.stringify(parsed.data),version,...(review&&{planDigest:review.digest}),...(revisionFeedback!==undefined&&{revisionFeedback})});
      return true;
    },
  };
}
