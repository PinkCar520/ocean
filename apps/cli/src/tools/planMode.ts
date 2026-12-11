import { z } from 'zod';
import type { PermissionPolicy } from '../utils/permission-policy.js';
import type { ToolPolicyContext } from '@ocean/core';

export const isPlanModeTool=(name:string):boolean=>name==='EnterPlanMode'||name==='ExitPlanMode';
const enterInput=z.object({}).strict();
const exitInput=z.object({plan:z.string().trim().min(1).max(16000)}).strict();
type ApprovedTransition={name:string; input:string; version:string};

/** Reference EnterPlanModeTool / ExitPlanModeV2Tool: distinct permission
 * lifecycle, interactive consent and restoration of the previous mode.
 * This Host adapter is deliberately root interactive only. Approval evidence
 * is run-local and single-use; neither a tool argument nor an allow rule
 * supplies consent. The plan is shown verbatim as an approved input here;
 * the reference's dedicated plan-file resource is a separate pending port. */
export function createInteractivePlanModeTools(options:{
  policy:PermissionPolicy; sessionId:string; currentSessionId:()=>string;
  signal:AbortSignal; verifyTrust?:()=>void;
}){
  const approvals=new Map<string,ApprovedTransition>();
  const blocked=(direction:'enter'|'exit')=>{
    if(options.signal.aborted||options.currentSessionId()!==options.sessionId)return 'Plan approval session is no longer active.';
    try{options.verifyTrust?.();return options.policy.planModeTransitionBlock(direction);}
    catch{return 'Workspace trust could not be verified.';}
  };
  function definition(name:'EnterPlanMode'|'ExitPlanMode',direction:'enter'|'exit'){
    const inputSchema=direction==='enter'?enterInput:exitInput;
    return {
      description:direction==='enter'
        ?'Ask the user to enter read-only Plan mode for exploration and design. Use only when a distinct planning phase is warranted; ordinary task tracking does not need this tool.'
        :'Present the complete implementation plan to the user for approval and leave Plan mode. Restores the prior permission mode, not blanket permission for changes.',
      inputSchema, requiresApproval:true,
      beforeApproval:async(input:unknown)=>{
        if(!inputSchema.safeParse(input).success)return 'Invalid Plan mode tool arguments.';
        return blocked(direction);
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
          const mode=options.policy.applyPlanModeTransition(direction,{sessionId:options.sessionId,policyVersion:receipt.version});
          return {data:{mode,message:direction==='enter'
            ?'Entered Plan mode. Explore read-only and present a complete plan with ExitPlanMode.'
            :'Plan approved. Restored permission mode: '+mode+'. Continue under all active permissions.'}};
        }catch(error){return {error:error instanceof Error?error.message:String(error)};}
      },
    };
  }
  return {
    tools:{EnterPlanMode:definition('EnterPlanMode','enter'),ExitPlanMode:definition('ExitPlanMode','exit')},
    /** Called only by the native root approval callback after a one-time Yes. */
    recordApproval(context:ToolPolicyContext,version:string):boolean{
      const direction=context.toolName==='EnterPlanMode'?'enter':'exit';
      if(!isPlanModeTool(context.toolName)||context.skillApprovalContext||blocked(direction)||
          version!==options.policy.getPolicyVersion())return false;
      const parsed=(direction==='enter'?enterInput:exitInput).safeParse(context.input);
      if(!parsed.success||approvals.has(context.invocationId))return false;
      approvals.set(context.invocationId,{name:context.toolName,input:JSON.stringify(parsed.data),version});
      return true;
    },
  };
}
