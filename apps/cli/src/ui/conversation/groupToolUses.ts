// Reference: restored-src/src/utils/groupToolUses.ts.
// Preserve its two-pass group-by-response/tool-name and receipt collection
// structure. Ocean scopes grouping to uninterrupted successful tool runs;
// explicit text and failure boundaries must not be relocated or hidden.
import { isToolUseRequestMessage, type NormalizedMessage, type ToolUseMessage, type ToolResultMessage, type MessageLookups } from './messagePipeline.js';

export type GroupedToolUseMessage = {
  type:'grouped_tool_use';
  uuid:string;
  sourceIndex:number;
  turn:number;
  toolName:string;
  messageId:string;
  messages:ToolUseMessage[];
  results:ToolResultMessage[];
  displayMessage:ToolUseMessage;
};
export type GroupableMessage = NormalizedMessage | GroupedToolUseMessage;
export type GroupingResult = {messages:GroupableMessage[]};
export type SupportsGroupedRendering = (msg:ToolUseMessage,lookups:MessageLookups)=>boolean;

function getToolUseInfo(msg:NormalizedMessage):{messageId:string;toolUseId:string;toolName:string}|null {
  if(!isToolUseRequestMessage(msg))return null;
  return {messageId:msg.responseKey,toolUseId:msg.invocationKey,toolName:msg.block.call.name};
}

export function applyGrouping(
  messages:readonly NormalizedMessage[],
  lookups:MessageLookups,
  supportsGrouping:SupportsGroupedRendering,
  verbose=false,
):GroupingResult {
  if(verbose)return {messages:[...messages]};

  // First pass: group by response identity and tool name. A visible
  // non-tool node, unsupported/failed invocation, or change of run breaks
  // the group; unlike the vendor host, Ocean must preserve interleaved text.
  const groups=new Map<string,ToolUseMessage[]>();
  const groupKeyByInvocation=new Map<string,string>();
  let segment=0;
  let previous:string|undefined;
  for(const msg of messages){
    if(msg.type==='tool_result')continue;
    const info=getToolUseInfo(msg);
    if(!info||!isToolUseRequestMessage(msg)||!supportsGrouping(msg,lookups)){
      segment++;previous=undefined;continue;
    }
    const identity=JSON.stringify([info.messageId,info.toolName]);
    if(previous!==identity)segment++;
    previous=identity;
    const key=JSON.stringify([segment,identity]);
    const group=groups.get(key)??[];
    // Repeated raw IDs cannot be passed to a renderer keyed by raw call ID.
    if(group.some(m=>m.block.call.id===msg.block.call.id)){
      segment++;previous=undefined;continue;
    }
    group.push(msg);
    groups.set(key,group);
    groupKeyByInvocation.set(info.toolUseId,key);
  }

  // Identify valid groups (2+ items) and collect their tool use IDs.
  const validGroups=new Map<string,ToolUseMessage[]>();
  const groupedToolUseIds=new Set<string>();
  for(const [key,group] of groups){
    if(group.length>=2){
      validGroups.set(key,group);
      for(const msg of group)groupedToolUseIds.add(msg.invocationKey);
    }
  }

  // Collect the corresponding observed result nodes.
  const resultsByToolUseId=new Map<string,ToolResultMessage>();
  for(const msg of messages){
    if(msg.type==='tool_result'&&groupedToolUseIds.has(msg.invocationKey)){
      const observed=lookups.toolResultByToolUseID.get(msg.invocationKey);
      if(observed===msg)resultsByToolUseId.set(msg.invocationKey,msg);
    }
  }

  // Second pass: emit each group exactly once, at its first tool use.
  const result:GroupableMessage[]=[];
  const emittedGroups=new Set<string>();
  for(const msg of messages){
    const info=getToolUseInfo(msg);
    if(info){
      const key=groupKeyByInvocation.get(info.toolUseId);
      const group=key===undefined?undefined:validGroups.get(key);
      if(group&&key!==undefined){
        if(!emittedGroups.has(key)){
          emittedGroups.add(key);
          const firstMsg=group[0]!;
          const results:ToolResultMessage[]=[];
          for(const assistantMsg of group){
            const resultMsg=resultsByToolUseId.get(assistantMsg.invocationKey);
            if(resultMsg)results.push(resultMsg);
          }
          result.push({
            type:'grouped_tool_use',
            toolName:info.toolName,
            messages:group,
            results,
            displayMessage:firstMsg,
            uuid:'grouped-'+firstMsg.uuid,
            sourceIndex:firstMsg.sourceIndex,
            turn:firstMsg.turn,
            messageId:info.messageId,
          });
        }
        continue;
      }
    }
    if(msg.type==='tool_result'&&groupedToolUseIds.has(msg.invocationKey))continue;
    result.push(msg);
  }
  return {messages:result};
}
