// Reference: restored-src/src/utils/collapseReadSearch.ts, the accumulator,
// flushGroup and result-ownership algorithms. This host currently supports
// successful Read/Grep/Glob receipts only; do not hide failed or pending tools.
// Vendor-only memory/REPL/Bash/MCP and hook attachment categories are not
// silently simulated or classified by a name heuristic.
import type { DisplayToolCall, DisplayToolResult, ToolGroup } from './ToolCallDisplay.js';
import type { AssistantContentBlock } from './assistantContent.js';
import { isToolUseRequestMessage, type MessageLookups, type ToolUseMessage, type ToolResultMessage } from './messagePipeline.js';
import { applyGrouping, type GroupableMessage } from './groupToolUses.js';

const record=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
export function successfulReadSearch(call:DisplayToolCall,receipt?:DisplayToolResult):boolean {
  if(!receipt||receipt.id!==call.id||receipt.name!==call.name)return false;
  const result=record(receipt.result);
  if(result.error||result.success===false)return false;
  const data=record(result.data);
  return call.name==='file_read'
    ? typeof data.linesRead==='number'||data.kind==='image'||data.kind==='notebook'
    : call.name==='grep'?Array.isArray(data.matches)
    : call.name==='glob'&&Array.isArray(data.files);
}
export function supportsGroupedRendering(msg:ToolUseMessage,lookups:MessageLookups):boolean {
  return successfulReadSearch(msg.block.call,lookups.toolResultByToolUseID.get(msg.invocationKey)?.receipt);
}
export type CollapsedReadSearchGroup={
  type:'collapsed_read_search';
  uuid:string;
  sourceIndex:number;
  turn:number;
  messages:GroupableMessage[];
  displayMessage:ToolUseMessage;
  toolUseIds:string[];
  group:ToolGroup;
  readCount:number;
  searchCount:number;
};
export type CollapsedMessage=GroupableMessage|CollapsedReadSearchGroup;
type GroupAccumulator={
  messages:GroupableMessage[];
  calls:ToolUseMessage[];
  results:ToolResultMessage[];
  toolUseIds:Set<string>;
  rawIds:Set<string>;
  readFilePaths:Set<string>;
  readOperationCount:number;
  searchCount:number;
};
function createEmptyGroup():GroupAccumulator {
  return {messages:[],calls:[],results:[],toolUseIds:new Set(),rawIds:new Set(),readFilePaths:new Set(),readOperationCount:0,searchCount:0};
}
function getCollapsibleToolUses(msg:GroupableMessage,lookups:MessageLookups):ToolUseMessage[] {
  if(msg.type==='grouped_tool_use')return msg.messages.every(m=>supportsGroupedRendering(m,lookups))?msg.messages:[];
  if(isToolUseRequestMessage(msg)&&supportsGroupedRendering(msg,lookups))return [msg];
  return [];
}
function createCollapsedGroup(group:GroupAccumulator):CollapsedReadSearchGroup {
  const first=group.calls[0]!;
  return {type:'collapsed_read_search',uuid:'collapsed-'+first.uuid,sourceIndex:first.sourceIndex,turn:first.turn,
    messages:group.messages,displayMessage:first,toolUseIds:[...group.toolUseIds],
    group:{calls:group.calls.map(m=>m.block.call),results:group.results.map(m=>m.receipt)},
    readCount:group.readFilePaths.size+group.readOperationCount,searchCount:group.searchCount};
}
export function getToolUseIdsFromCollapsedGroup(message:CollapsedReadSearchGroup):string[]{return message.toolUseIds;}
export function collapseReadSearchGroups(messages:readonly GroupableMessage[],lookups:MessageLookups,verbose=false):CollapsedMessage[] {
  if(verbose)return [...messages];
  const result:CollapsedMessage[]=[];
  let currentGroup=createEmptyGroup();
  function flushGroup():void {
    if(!currentGroup.calls.length)return;
    // A singleton retains its original row and tool detail.
    if(currentGroup.calls.length===1)result.push(...currentGroup.messages);
    else result.push(createCollapsedGroup(currentGroup));
    currentGroup=createEmptyGroup();
  }
  for(const msg of messages){
    const calls=getCollapsibleToolUses(msg,lookups);
    if(calls.length){
      if(currentGroup.calls.length&&(currentGroup.calls[0]!.turn!==msg.turn||calls.some(m=>currentGroup.rawIds.has(m.block.call.id))))flushGroup();
      currentGroup.messages.push(msg);
      for(const node of calls){
        currentGroup.calls.push(node);
        currentGroup.toolUseIds.add(node.invocationKey);
        currentGroup.rawIds.add(node.block.call.id);
        if(node.block.call.name==='file_read'){
          const path=record(node.block.call.args).path;
          if(typeof path==='string'&&path)currentGroup.readFilePaths.add(path);
          else currentGroup.readOperationCount++;
        }else currentGroup.searchCount++;
      }
      if(msg.type==='grouped_tool_use')currentGroup.results.push(...msg.results);
    }else if(msg.type==='tool_result'&&currentGroup.toolUseIds.has(msg.invocationKey)){
      currentGroup.messages.push(msg);
      currentGroup.results.push(msg);
    }else{
      // All visible text, user input, other tools and failed receipts break
      // the collapse. No provider or tool invocation is modified.
      flushGroup();result.push(msg);
    }
  }
  flushGroup();
  return result;
}
export function projectGroupedBlocks(messages:readonly GroupableMessage[],lookups:MessageLookups,verbose=false){
  const grouped=applyGrouping(messages.filter(m=>m.type!=='grouped_tool_use') as import('./messagePipeline.js').NormalizedMessage[],lookups,supportsGroupedRendering,verbose);
  const collapsed=collapseReadSearchGroups(grouped.messages,lookups,verbose);
  const blocksBySource=new Map<number,AssistantContentBlock[]>();
  const append=(sourceIndex:number,block:AssistantContentBlock)=>{
    const blocks=blocksBySource.get(sourceIndex)??[];
    // Do not merge separate collapsed/failed groups back together.
    blocks.push(block);blocksBySource.set(sourceIndex,blocks);
  };
  for(const msg of collapsed){
    if(msg.type==='collapsed_read_search')append(msg.sourceIndex,{kind:'tools',group:msg.group});
    else if(msg.type==='grouped_tool_use')append(msg.sourceIndex,{kind:'tools',group:{calls:msg.messages.map(m=>m.block.call),results:msg.results.map(m=>m.receipt)}});
    else if(msg.type==='assistant'){
      if(isToolUseRequestMessage(msg)){
        const receipt=lookups.toolResultByToolUseID.get(msg.invocationKey)?.receipt;
        append(msg.sourceIndex,{kind:'tools',group:{calls:[msg.block.call],results:receipt?[receipt]:[]}});
      }else if(msg.block.type==='text')append(msg.sourceIndex,{kind:'text',text:msg.block.text});
    }
  }
  return {grouped:grouped.messages,collapsed,blocksBySource};
}
