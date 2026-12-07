import { createHash } from 'node:crypto';
import type { ModelMessage } from 'ai';
import type { LoadedSkill } from '../types.js';
import { renderSkillInstructions } from './pluginCommandContent.js';

type Call={id:string;name:'bash'|'powershell';input:{command:string}};
/** Trusted Host-only metadata, never accepted from a model tool schema. */
export interface ForkShellRequest { skill: LoadedSkill; body: string; args?: string; revision: string; sessionId: string; activationId: string }
type Span={start:number;end:number;command:string};
/** Reference promptShellExecution.ts syntaxes. Parse the template, never
 * rescan invocation arguments or shell output as executable directives. */
export function parsePluginShellSpans(body:string):Span[]{
  const spans:Span[]=[];
  const blocks=/\x60\x60\x60!\s*\n?([\s\S]*?)\n?\x60\x60\x60/g;
  const inline=/(?<=^|\s)!\x60([^\x60]+)\x60/gm;
  for(const match of body.matchAll(blocks)){
    if(match[1].trim())spans.push({start:match.index,end:match.index+match[0].length,command:match[1].trim()});
  }
  for(const match of body.matchAll(inline)){
    if(match[1].trim()&&!spans.some(span=>match.index>=span.start&&match.index<span.end))
      spans.push({start:match.index,end:match.index+match[0].length,command:match[1].trim()});
  }
  return spans.sort((a,b)=>a.start-b.start);
}
export function pluginShellPlan(skill:LoadedSkill,body:string,args:string|undefined,sessionId:string,runId:string,activationId=''){
  if(!skill.pluginCommand)return {calls:[] as Call[],render:(outputs:readonly string[])=>renderSkillInstructions(skill,body,args,sessionId)};
  const spans=parsePluginShellSpans(body);
  if(spans.length>8)throw Error('Plugin command has too many shell directives.');
  const name=skill.manifest.shell??'bash';
  const calls=spans.map((span,i)=>{
    const command=renderSkillInstructions(skill,span.command,args,sessionId,false);
    if(!command.trim()||command.length>16000||command.includes('\0'))throw Error('Invalid plugin shell command.');
    return {id:'plugin-shell-'+createHash('sha256').update(JSON.stringify([runId,activationId,i,name,command])).digest('hex').slice(0,32),name,input:{command}};
  });
  const render=(outputs:readonly string[])=>{
    if(outputs.length!==spans.length)throw Error('Incomplete plugin shell receipts.');
    let template='',last=0;
    const markers=spans.map((_,i)=>'OCEAN_SHELL_OUTPUT_'+createHash('sha256').update(JSON.stringify([runId,activationId,i,body,args])).digest('hex'));
    if(markers.some(marker=>body.includes(marker)||args?.includes(marker)))throw Error('Plugin shell output marker collision.');
    for(let i=0;i<spans.length;i++){
      template+=body.slice(last,spans[i].start)+markers[i];
      last=spans[i].end;
    }
    template+=body.slice(last);
    const rendered=renderSkillInstructions(skill,template,args,sessionId,true);
    // A placeholder consumed inside a directive must not cause an additional
    // raw argument appendix in the projected prose.
    const original=renderSkillInstructions(skill,body,args,sessionId,true);
    const append=args?'\n\nARGUMENTS: '+args:'';
    const prose=append&&rendered.endsWith(append)&&!original.endsWith(append)?rendered.slice(0,-append.length):rendered;
    // Single replacement pass: arbitrary shell output cannot trigger a
    // further directive or become a replacement-string expression.
    const byMarker=new Map(markers.map((marker,i)=>[marker,outputs[i]]));
    return prose.replace(/OCEAN_SHELL_OUTPUT_[a-f0-9]{64}/g,marker=>byMarker.get(marker)??marker);
  };
  return {calls,render};
}

function jsonResult(part:{output:unknown}):unknown{
  const output=part.output;
  return output&&typeof output==='object'&&'type' in output&&output.type==='json'&&'value' in output?output.value:output;
}
/** The full durable transcript is authoritative, not a model-produced
 * assertion about execution. Each deterministic call must pair with an
 * exact receipt. Never redispatch an invocation with an unknown outcome. */
export function settledPluginShellOutputs(messages:readonly ModelMessage[],calls:readonly Call[]):string[]{
  const outputs:string[]=[];
  for(const call of calls){
    const proposals=messages.flatMap(message=>message.role==='assistant'&&Array.isArray(message.content)
      ?message.content.filter(part=>part.type==='tool-call'&&part.toolCallId===call.id):[]);
    const receipts=messages.flatMap(message=>message.role==='tool'
      ?message.content.filter(part=>part.type==='tool-result'&&part.toolCallId===call.id):[]);
    if(!proposals.length&&!receipts.length)break;
    if(proposals.length!==1||receipts.length!==1||proposals[0].type!=='tool-call'||receipts[0].type!=='tool-result'||
       proposals[0].toolName!==call.name||receipts[0].toolName!==call.name||JSON.stringify(proposals[0].input)!==JSON.stringify(call.input))
      throw Error('Plugin shell invocation has missing or inconsistent durable evidence.');
    const raw=jsonResult(receipts[0]);
    if(!raw||typeof raw!=='object'||'error' in raw||!('data' in raw)||!raw.data||typeof raw.data!=='object')
      throw Error('Plugin shell command did not complete successfully.');
    const data=raw.data as Record<string,unknown>;
    if(typeof data.stdout!=='string'||typeof data.stderr!=='string'||(data.exitCode!==undefined&&data.exitCode!==0)||data.interrupted===true)
      throw Error('Plugin shell command did not complete successfully.');
    const output=[data.stdout.trim(),data.stderr.trim()?'[stderr]\n'+data.stderr.trim():''].filter(Boolean).join('\n');
    if(output.length>40000||outputs.reduce((sum,item)=>sum+item.length,0)+output.length>50000)
      throw Error('Plugin shell output exceeds context budget.');
    outputs.push(output);
  }
  return outputs;
}

/** Project real tool output into the model-facing activation receipt only.
 * Keep the persisted activation, shell receipts and original revision intact. */
export function projectPluginShellPrompt(messages:readonly ModelMessage[],activationId:string,instructions:string):readonly ModelMessage[]{
  let found=0;
  const projected=messages.map(message=>{
    if(message.role!=='tool')return message;
    return {...message,content:message.content.map(part=>{
      if(part.type!=='tool-result'||part.toolCallId!==activationId||part.toolName!=='activate_skill')return part;
      const raw=jsonResult(part);
      if(!raw||typeof raw!=='object'||!('instructions' in raw))throw Error('Missing plugin activation evidence in model context.');
      found++;
      return {...part,output:{type:'json' as const,value:{...raw,instructions}}} as typeof part;
    })};
  });
  if(found!==1)throw Error('Plugin activation evidence is absent from model context.');
  return projected;
}

/** The sidechain retains original task and durable receipts. Its provider sees
 * only rendered instructions, never the hidden preprocessing tool proposals. */
export function projectForkShellPrompt(messages: readonly ModelMessage[], original: string, instructions: string, calls: readonly Call[]): readonly ModelMessage[] {
  const ids = new Set(calls.map(call => call.id));
  let matched = 0;
  const projected: ModelMessage[] = [];
  for (const message of messages) {
    if (message.role === 'user' && message.content === original) {
      matched++;
      projected.push({ ...message, content: instructions });
    } else if (message.role === 'assistant' && Array.isArray(message.content)) {
      const content = message.content.filter(part => part.type !== 'tool-call' || !ids.has(part.toolCallId));
      if (content.length) projected.push({ ...message, content });
    } else if (message.role === 'tool') {
      const content = message.content.filter(part => part.type !== 'tool-result' || !ids.has(part.toolCallId));
      if (content.length) projected.push({ ...message, content });
    } else projected.push(message);
  }
  if (matched !== 1) throw Error('Missing or ambiguous Fork Skill prompt evidence.');
  return projected;
}
