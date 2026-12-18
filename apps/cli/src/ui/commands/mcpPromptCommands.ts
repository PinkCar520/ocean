import type { McpClientManager } from '../../mcp/client.js';
import type { PermissionPolicy } from '@ocean/local-tools/utils/permission-policy.js';
import type { LifecycleHooks } from '../../utils/lifecycle-hooks.js';
import { allowedReferenceTool, attachMcpPrompt, type ReferencePrompt } from '../references/contextReferences.js';
import type { CommandDescriptor } from './slashCommands.js';

type PromptTool = 'mcp_list_prompts' | 'mcp_get_prompt';
type Reader = (name: PromptTool, input: Record<string,unknown>)=>Promise<any>;
type Argument = {name:string;required?:boolean};
export type McpPromptCommand = CommandDescriptor & {server:string;promptName:string;arguments:Argument[]};

/** Host-only reference tools: do not expose prompt RPCs as model tools or
 * interpret selecting a slash command as an implicit permission grant. */
export function createMcpPromptReader(manager: McpClientManager, policy: PermissionPolicy, hooks: LifecycleHooks, signal?: AbortSignal): Reader {
  const version = policy.getPolicyVersion();
  const blocked = () => policy.isPlanning() ? 'MCP prompts require an authorized execution session.' : undefined;
  const tools = {
    mcp_list_prompts: {
      beforeApproval: blocked,
      execute: async (raw: unknown) => {
        const input = raw as {server:string;cursor?:string};
        return manager.listPrompts(input.server,input.cursor,signal);
      },
    },
    mcp_get_prompt: {
      beforeApproval: blocked,
      execute: async (raw: unknown) => {
        const input = raw as {server:string;name:string;arguments:Record<string,string>};
        return manager.getPrompt(input.server,input.name,input.arguments,signal);
      },
    },
  };
  return async (name,input) => {
    if (policy.getPolicyVersion()!==version) throw Error('Permission policy changed during MCP prompt resolution');
    return allowedReferenceTool(name,input,tools,policy,hooks,signal);
  };
}

const namePattern = /^[a-zA-Z0-9_.:-]{1,128}$/;
const description = (value: unknown) => typeof value==='string' ? value.replace(/[\x00-\x1f\x7f-\x9f]/g,' ').slice(0,240) : '';

/** Reference fetchCommandsForClient: map MCP prompts to namespaced commands,
 * with bounded paginated discovery and ambiguity quarantine. */
export async function discoverMcpPromptCommands(servers: readonly string[], read: Reader): Promise<McpPromptCommand[]> {
  const results = await Promise.allSettled(servers.map(async server=>{
    const commands: McpPromptCommand[] = [];
    const seen = new Set<string>();
    let cursor: string|undefined;
    if (!namePattern.test(server)) return commands;
    for (let page=0;page<8;page++) {
      const response = await read('mcp_list_prompts',{server,...(cursor?{cursor}:{})});
      if (!Array.isArray(response?.prompts)) throw Error('Invalid MCP prompt catalog');
      for (const prompt of response.prompts) {
        if (typeof prompt?.name!=='string' || !namePattern.test(prompt.name)) continue;
        const args: Argument[] = Array.isArray(prompt.arguments) ? prompt.arguments : [];
        if (args.length>64 || args.some(arg=>typeof arg?.name!=='string'||!namePattern.test(arg.name)) ||
            new Set(args.map(arg=>arg.name)).size!==args.length) continue;
        commands.push({name:'/mcp__'+server+'__'+prompt.name,desc:[description(prompt.description),args.map(arg=>arg.required?'<'+arg.name+'>':'['+arg.name+']').join(' ')].filter(Boolean).join(' '),
          source:'mcp',argNames:args.map(arg=>arg.name),argumentHint:args.map(arg=>arg.required?'<'+arg.name+'>':'['+arg.name+']').join(' ') || undefined,server,promptName:prompt.name,arguments:args.map(arg=>({name:arg.name,required:arg.required===true}))});
        if (commands.length>=512) return commands;
      }
      cursor = typeof response.nextCursor==='string'&&response.nextCursor?response.nextCursor:undefined;
      if (!cursor||seen.has(cursor)) break;
      seen.add(cursor);
    }
    return commands;
  }));
  const all=results.flatMap(result=>result.status==='fulfilled'?result.value:[]);
  const counts=new Map<string,number>();
  for (const command of all) counts.set(command.name.toLowerCase(),(counts.get(command.name.toLowerCase())??0)+1);
  return all.filter(command=>counts.get(command.name.toLowerCase())===1);
}

export function isMcpPromptCommand(input:string) { return /^\/mcp__\S+/.test(input); }

function parseArgs(raw:string):string[] {
  const result:string[]=[];
  let value='',quote='',active=false;
  for (const char of raw) {
    if (quote) { if (char===quote) quote=''; else value+=char; }
    else if (char==='"'||char==="'") { quote=char;active=true; }
    else if (/\s/.test(char)) { if (active) {result.push(value);value='';active=false;} }
    else {value+=char;active=true;}
  }
  if (quote) throw Error('Unclosed MCP prompt argument quote');
  if (active) result.push(value);
  return result;
}

export async function resolveMcpPromptCommand(input:string, servers:readonly string[], read:Reader):Promise<ReferencePrompt> {
  const match=/^(\/\S+)(?:\s+([\s\S]*))?$/.exec(input);
  const command=(await discoverMcpPromptCommands(servers,read)).find(item=>item.name===match?.[1]);
  if (!command) throw Error('MCP prompt unavailable or requires permission: '+(match?.[1]??input));
  const values=parseArgs(match?.[2]??'');
  if (values.length>command.arguments.length) throw Error('Too many MCP prompt arguments');
  const args:Record<string,string>=Object.create(null);
  for (let i=0;i<command.arguments.length;i++) {
    const arg=command.arguments[i];
    if (values[i]===undefined) {if(arg.required)throw Error('Missing MCP prompt argument: '+arg.name);}
    else {if(values[i].length>16000)throw Error('MCP prompt argument exceeds limit');args[arg.name]=values[i];}
  }
  const result=await read('mcp_get_prompt',{server:command.server,name:command.promptName,arguments:args});
  return attachMcpPrompt(input,command.name,result);
}
