import { parseShellCommand } from '../shell-ast.js';
import { buildPrefix } from './specPrefix.js';
export type CommandPrefixResult={commandPrefix:string|null};
export type CommandSubcommandPrefixResult=CommandPrefixResult&{subcommandPrefixes:Map<string,CommandPrefixResult>};
export type PrefixExtractorConfig={toolName:string;policySpec:string;eventName:string;querySource:string;preCheck?:(command:string)=>CommandPrefixResult|null};
const blocked=new Set(['sh','bash','zsh','fish','csh','tcsh','ksh','dash','cmd','cmd.exe','powershell','powershell.exe','pwsh','pwsh.exe','bash.exe','git']);
type Extractor<T>=((command:string,signal:AbortSignal,nonInteractive:boolean)=>Promise<T|null>)&{cache:Map<string,Promise<T|null>>};
function cached<T>(fn:(command:string,signal:AbortSignal,nonInteractive:boolean)=>Promise<T|null>):Extractor<T>{
  const cache=new Map<string,Promise<T|null>>();
  const call=(command:string,signal:AbortSignal,nonInteractive:boolean)=>{
    if(signal.aborted)return Promise.reject(signal.reason??new Error('Aborted'));
    const previous=cache.get(command);
    if(previous){cache.delete(command);cache.set(command,previous);return previous;}
    const result=fn(command,signal,nonInteractive);
    cache.set(command,result);
    if(cache.size>200)cache.delete(cache.keys().next().value!);
    result.catch(()=>{if(cache.get(command)===result)cache.delete(command);});
    return result;
  };
  return Object.assign(call,{cache});
}
/** Provider-neutral adapter for reference commands.ts. Prefixes are advisory.
 * No additional grant path or Anthropic-specific API call. */
export function createCommandPrefixExtractor(config:PrefixExtractorConfig){
  return cached<CommandPrefixResult>(async(command)=>{
    const pre=config.preCheck?.(command);
    if(pre)return pre;
    const parsed=parseShellCommand(command);
    if(parsed.type!=='command')return {commandPrefix:null};
    const [exe,...args]=parsed.words;
    if(!exe||!/^[-A-Za-z0-9_.]+$/.test(exe))return {commandPrefix:null};
    const prefix=await buildPrefix(exe,args,null);
    return {commandPrefix:prefix&&!blocked.has(prefix.toLowerCase())&&(command===prefix||command.startsWith(prefix+' '))?prefix:null};
  });
}
export function createSubcommandPrefixExtractor(getPrefix:ReturnType<typeof createCommandPrefixExtractor>,split:(command:string)=>string[]|Promise<string[]>){
  return cached<CommandSubcommandPrefixResult>(async(command,signal,nonInteractive)=>{
    const parts=await split(command);
    const full=await getPrefix(command,signal,nonInteractive);
    if(!full)return null;
    const pairs=await Promise.all(parts.map(async part=>[part,await getPrefix(part,signal,nonInteractive)] as const));
    const subcommandPrefixes=new Map<string,CommandPrefixResult>();
    for(const [part,result] of pairs)if(result)subcommandPrefixes.set(part,result);
    return {...full,subcommandPrefixes};
  });
}
