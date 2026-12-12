// Reference: restored-src/src/utils/messages.ts (normalizeMessages,
// reorderMessagesInUI, buildMessageLookups). The original module also owns
// provider request construction and unrelated runtime features. This UI
// boundary operates on Ocean's committed transcript, never on model proposals.
import type { ModelMessage } from 'ai';
import type { DisplayToolCall, DisplayToolResult, ToolGroup } from './ToolCallDisplay.js';
import { projectAssistantContent, type AssistantContentBlock } from './assistantContent.js';

type Base = {uuid:string; sourceIndex:number; turn:number};
export type UserMessage = Base & {type:'user'; message:Extract<ModelMessage,{role:'user'}>};
export type AssistantTextMessage = Base & {type:'assistant'; block:{type:'text';text:string}};
export type ToolUseMessage = Base & {type:'assistant'; block:{type:'tool_use';call:DisplayToolCall}; invocationKey:string; responseKey:string};
export type ToolResultMessage = Base & {type:'tool_result'; receipt:DisplayToolResult; invocationKey:string};
export type NormalizedMessage = UserMessage | AssistantTextMessage | ToolUseMessage | ToolResultMessage;
export type MessageLookups = {
  siblingToolUseIDs:Map<string,ReadonlySet<string>>;
  toolUseByToolUseID:Map<string,ToolUseMessage>;
  toolResultByToolUseID:Map<string,ToolResultMessage>;
  resolvedToolUseIDs:Set<string>;
  erroredToolUseIDs:Set<string>;
  normalizedMessageCount:number;
};
export const isToolUseRequestMessage = (message:NormalizedMessage):message is ToolUseMessage =>
  message.type==='assistant' && message.block.type==='tool_use';
function toolReceipt(part:Extract<Extract<ModelMessage,{role:'tool'}>['content'][number],{type:'tool-result'}>):DisplayToolResult {
  const output=part.output;
  const result=output.type==='json' ? output.value
    : output.type==='text' ? output.value
    : output.type==='error-text' || output.type==='error-json' ? {error:output.value}
    : {summary:'Structured tool output'};
  return {id:part.toolCallId,name:part.toolName,result};
}

// The reference splits content into deterministic block identities. Ocean's
// source IDs are session-local stable object identities, not provider UUIDs.
// Invocation identity is scoped to the actual owning message and block.
// Reused provider tool IDs across turns must never alias receipts.
export function normalizeMessages(messages:readonly ModelMessage[], sourceIds:readonly string[]):NormalizedMessage[] {
  const result:NormalizedMessage[]=[];
  const pending=new Map<string,ToolUseMessage>();
  let turn=0;
  for(let sourceIndex=0;sourceIndex<messages.length;sourceIndex++){
    const message=messages[sourceIndex]!;
    const sourceId=sourceIds[sourceIndex] ?? 'source:'+sourceIndex;
    const base=(index:number):Base=>({uuid:sourceId+':'+index,sourceIndex,turn});
    if(message.role==='user'){
      turn++;
      pending.clear();
      result.push({...base(0),type:'user',message});
    } else if(message.role==='assistant'){
      const calls:DisplayToolCall[]=Array.isArray(message.content)?message.content.flatMap(part=>part.type==='tool-call'?[{id:part.toolCallId,name:part.toolName,args:part.input}]:[]):[];
      const content=projectAssistantContent(message,{calls,results:[]});
      let index=0;
      // Only use host-authored group provenance, never a provider ID alone.
      const localGroup=message.providerOptions?.ocean?.messageGroupId;
      const responseKey=typeof localGroup==='string'&&localGroup ? turn+':group:'+localGroup : sourceId;
      for(const block of content){
        if(block.kind==='text'){
          result.push({...base(index++),type:'assistant',block:{type:'text',text:block.text}});
        }else{
          for(const call of block.group.calls){
            const identity=base(index++);
            const node:ToolUseMessage={...identity,type:'assistant',block:{type:'tool_use',call},invocationKey:identity.uuid,responseKey};
            result.push(node);
            pending.set(call.id,node);
          }
        }
      }
    } else if(message.role==='tool'){
      for(const [index,part] of message.content.entries()){
        if(part.type!=='tool-result')continue;
        const owner=pending.get(part.toolCallId);
        if(!owner || owner.block.call.name!==part.toolName)continue;
        result.push({...base(index),type:'tool_result',receipt:toolReceipt(part),invocationKey:owner.invocationKey});
        pending.delete(part.toolCallId);
      }
    }
  }
  return result;
}

// Reference two-pass reorder: collect related results, then emit them after
// their invocation in source order. Host invariant: a result is linked only
// by an observed, matching invocation in the same user turn. No synthetic
// receipts and no reordering of the durable ModelMessage transcript.
export function reorderMessagesInUI(messages:readonly NormalizedMessage[]):NormalizedMessage[] {
  const toolUseGroups=new Map<string,{toolUse:ToolUseMessage|null;toolResult:ToolResultMessage|null}>();
  for(const message of messages){
    if(isToolUseRequestMessage(message)){
      const group=toolUseGroups.get(message.invocationKey)??{toolUse:null,toolResult:null};
      group.toolUse=message;toolUseGroups.set(message.invocationKey,group);
    }else if(message.type==='tool_result'){
      const group=toolUseGroups.get(message.invocationKey)??{toolUse:null,toolResult:null};
      group.toolResult=message;toolUseGroups.set(message.invocationKey,group);
    }
  }
  const result:NormalizedMessage[]=[];
  const processedToolUses=new Set<string>();
  for(const message of messages){
    if(isToolUseRequestMessage(message)){
      const key=message.invocationKey;
      if(!processedToolUses.has(key)){
        processedToolUses.add(key);
        const group=toolUseGroups.get(key);
        if(group?.toolUse){result.push(group.toolUse);if(group.toolResult)result.push(group.toolResult);}
      }
      continue;
    }
    if(message.type==='tool_result')continue;
    result.push(message);
  }
  return result;
}

export function buildMessageLookups(normalizedMessages:readonly NormalizedMessage[]):MessageLookups {
  const toolUseIDsByMessageID=new Map<string,Set<string>>();
  const toolUseIDToMessageID=new Map<string,string>();
  const toolUseByToolUseID=new Map<string,ToolUseMessage>();
  for(const msg of normalizedMessages){
    if(!isToolUseRequestMessage(msg))continue;
    let ids=toolUseIDsByMessageID.get(msg.responseKey);
    if(!ids){ids=new Set();toolUseIDsByMessageID.set(msg.responseKey,ids);}
    ids.add(msg.invocationKey);
    toolUseIDToMessageID.set(msg.invocationKey,msg.responseKey);
    toolUseByToolUseID.set(msg.invocationKey,msg);
  }
  const siblingToolUseIDs=new Map<string,ReadonlySet<string>>();
  for(const [id,messageID] of toolUseIDToMessageID)siblingToolUseIDs.set(id,toolUseIDsByMessageID.get(messageID)!);
  const toolResultByToolUseID=new Map<string,ToolResultMessage>();
  const resolvedToolUseIDs=new Set<string>(),erroredToolUseIDs=new Set<string>();
  for(const msg of normalizedMessages){
    if(msg.type!=='tool_result')continue;
    const owner=toolUseByToolUseID.get(msg.invocationKey);
    if(!owner||owner.block.call.id!==msg.receipt.id||owner.block.call.name!==msg.receipt.name)continue;
    toolResultByToolUseID.set(msg.invocationKey,msg);
    resolvedToolUseIDs.add(msg.invocationKey);
    const value=msg.receipt.result;
    if(value&&typeof value==='object'&&('error' in value&&!!value.error||'success' in value&&value.success===false))erroredToolUseIDs.add(msg.invocationKey);
  }
  return {siblingToolUseIDs,toolUseByToolUseID,toolResultByToolUseID,resolvedToolUseIDs,erroredToolUseIDs,normalizedMessageCount:normalizedMessages.length};
}

/** One historical projection shared by the compatibility tool-history API
 * and the Messages renderer. Keep O(n) association and source order. */
export function buildMessagePipeline(messages:readonly ModelMessage[],sourceIds:readonly string[]=[]){
  const normalizedMessages=normalizeMessages(messages,sourceIds);
  const orderedMessages=reorderMessagesInUI(normalizedMessages);
  const lookups=buildMessageLookups(normalizedMessages);
  const history=new Map<number,ToolGroup>();
  const blocksBySource=new Map<number,AssistantContentBlock[]>();
  for(const node of orderedMessages){
    if(node.type!=='assistant')continue;
    let blocks=blocksBySource.get(node.sourceIndex);
    if(!blocks){blocks=[];blocksBySource.set(node.sourceIndex,blocks);}
    if(node.block.type==='text'){
      blocks.push({kind:'text',text:node.block.text});
      continue;
    }
    const call=node.block.call;
    const receipt=lookups.toolResultByToolUseID.get((node as ToolUseMessage).invocationKey)?.receipt;
    let group=history.get(node.sourceIndex);
    if(!group){group={calls:[],results:[]};history.set(node.sourceIndex,group);}
    group.calls.push(call);if(receipt)group.results.push(receipt);
    const last=blocks.at(-1);
    if(last?.kind==='tools'){last.group.calls.push(call);if(receipt)last.group.results.push(receipt);}
    else blocks.push({kind:'tools',group:{calls:[call],results:receipt?[receipt]:[]}});
  }
  return {normalizedMessages,orderedMessages,lookups,history,blocksBySource};
}
