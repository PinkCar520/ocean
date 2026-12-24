import Fuse from 'fuse.js';
import { generateProgressiveArgumentHint, parseArguments } from '@ocean/core';

/** Reference commands.ts and commandSuggestions.ts: a single catalog for native and
 * prompt commands. Ocean retains its own native dispatch names and permissions. */
export interface CommandDescriptor {
  name: string;
  desc: string;
  aliases?: readonly string[];
  argumentHint?: string;
  argNames?: readonly string[];
  source?: 'builtin' | 'user' | 'project' | 'plugin' | 'mcp';
  hidden?: boolean;
  isEnabled?: () => boolean;
}

export const COMMANDS = [
  { name: '/help', desc: 'Show commands and keyboard shortcuts', argumentHint: '[command]' },
  { name: '/login', desc: 'Sign in to Ocean Gateway' },
  { name: '/logout', desc: 'Remove local credentials' },
  { name: '/status', desc: 'Show account, session and runtime status' },
  { name: '/clear', desc: 'Clear conversation history' },
  { name: '/new', desc: 'Start a new persistent session' },
  { name: '/compact', desc: 'Compact conversation context', argumentHint: '[optional summary focus]' },
  { name: '/resume', desc: 'Resume a previous conversation', aliases: ['/continue'], argumentHint: '[session id or title]' },
  { name: '/plan', desc: 'Plan a task, view or edit the current plan', argumentHint: '[open|--review task|task description]' },
  { name: '/tasks', desc: 'Show the current task list and status' },
  { name: '/permissions', desc: 'Manage allow, ask and deny tool permission rules', argumentHint: '[mode]', aliases: ['/allowed-tools'] },
  { name: '/model', desc: 'Select or switch models', argumentHint: '[name]' },
  { name: '/skills', desc: 'List active skills' },
  { name: '/tools', desc: 'List built-in tools' },
  { name: '/mcp', desc: 'List MCP servers' },
  { name: '/debug', desc: 'Enable, inspect or export local diagnostic logging', argumentHint: '[paths|tail|export|perfetto|diagnose]' },
  { name: '/export', desc: 'Export current conversation text', argumentHint: '[filename]' },
  { name: '/voice', desc: 'Toggle hold-to-talk voice mode' },
  { name: '/add-dir', desc: 'Add a session working directory', argumentHint: '<path>' },
  { name: '/remove-dir', desc: 'Remove a session working directory', argumentHint: '<path>' },
  { name: '/mode', desc: 'Show or set the permission mode', argumentHint: '[manual|auto|bypass]' },
  { name: '/rewind', desc: 'Rewind code and/or conversation to before a turn (file-tool edits only; shell changes are not tracked)', aliases: ['/undo', '/checkpoint'], argumentHint: '[turn] [both|code|conversation] [confirm]' },
  { name: '/sync', desc: 'Sync this session to the Gateway unified list (off by default; on uploads message text and tool activity)', argumentHint: '[on|off|status]' },
  { name: '/exit', desc: 'Quit the application' },
  { name: '/quit', desc: 'Alias for /exit' },
] as const satisfies readonly CommandDescriptor[];

const BUILTINS: readonly CommandDescriptor[] = COMMANDS;

export function builtinCommandName(input: string): string | undefined {
  const name = input.trim().split(/\s+/)[0].toLowerCase();
  return BUILTINS.find(command => command.name === name || command.aliases?.includes(name))?.name;
}

/** A command is invoked by one bare leading word. Prose that merely starts with
 * a command name — `/status这是？` — is a question about the command, not an
 * invocation, so it stays a model prompt. An unrecognized command word still
 * reaches the dispatcher, which reports it. */
const COMMAND_WORD = /^\/[a-zA-Z0-9_:-]+$/;
const BUILTIN_NAMES = new Set(BUILTINS.flatMap(command => [command.name, ...(command.aliases ?? [])]).map(name => name.toLowerCase()));
export function isCommandInvocation(input: string): boolean {
  const token = input.trim().split(/\s+/)[0] ?? '';
  return token.startsWith('/') && (BUILTIN_NAMES.has(token.toLowerCase()) || COMMAND_WORD.test(token));
}

/** Availability is evaluated on every read, not captured by a stale suggestion cache.
 * Keep Ocean's existing menu order; native names and aliases always retain priority. */
export function commandCatalog(dynamic: readonly CommandDescriptor[] = []): CommandDescriptor[] {
  const seen = new Set<string>();
  const result: CommandDescriptor[] = [];
  for (const command of [...BUILTINS, ...dynamic]) {
    if (command.isEnabled && !command.isEnabled()) continue;
    const name = command.name.toLowerCase();
    if (seen.has(name) || (!BUILTINS.includes(command) && builtinCommandName(name))) continue;
    seen.add(name);
    result.push(command);
  }
  return result;
}

/** Port the reference command search keys and scoring. Cache only immutable
 * searchable metadata; dispatch and availability always use the live catalog. */
type CommandSearchItem = {
  commandName: string;
  partKey: string[] | undefined;
  descriptionKey: string[];
  aliasKey: string[] | undefined;
};
let fuseCache: {signature:string;fuse:Fuse<CommandSearchItem>} | undefined;
function getCommandFuse(catalog: readonly CommandDescriptor[]): Fuse<CommandSearchItem> {
  const data=catalog.filter(cmd=>!cmd.hidden).map(cmd=>{
    const commandName=cmd.name.slice(1);
    const parts=commandName.split(/[:_-]/g).filter(Boolean);
    return {commandName,partKey:parts.length>1?parts:undefined,
      descriptionKey:cmd.desc.split(' ').map(word=>word.toLowerCase().replace(/[^a-z0-9]/g,'')).filter(Boolean),
      aliasKey:cmd.aliases?.map(alias=>alias.replace(/^\//,''))};
  });
  const signature=JSON.stringify(data);
  if(fuseCache?.signature===signature)return fuseCache.fuse;
  const fuse=new Fuse(data,{includeScore:true,threshold:0.3,location:0,distance:100,
    keys:[{name:'commandName',weight:3},{name:'partKey',weight:2},
      {name:'aliasKey',weight:2},{name:'descriptionKey',weight:0.5}]});
  fuseCache={signature,fuse};
  return fuse;
}

export function commandSuggestions(input: string, dynamic: readonly CommandDescriptor[] = [], prefixOnly = false, usage: ReadonlyMap<string,number> = new Map()): CommandDescriptor[] {
  if (!input.startsWith('/') || /\s/.test(input)) return [];
  const query=input.toLowerCase(),word=query.slice(1);
  const catalog=commandCatalog(dynamic);
  const usageScore=(command:CommandDescriptor)=>BUILTINS.includes(command)?0:usage.get(command.name)??0;
  // Preserve Ocean's existing native menu order for an empty query.
  if(!word){
    const visible=catalog.filter(command=>!command.hidden);
    const recent=visible.filter(command=>usageScore(command)>0).sort((a,b)=>usageScore(b)-usageScore(a)).slice(0,5);
    return [...recent,...visible.filter(command=>!recent.includes(command))];
  }
  const fuzzy=new Map<string,number>();
  if(!prefixOnly)for(const result of getCommandFuse(catalog).search(word))
    fuzzy.set('/'+result.item.commandName.toLowerCase(),result.score??0.5);
  const priority=(command:CommandDescriptor)=>{
    const name=command.name.toLowerCase(),aliases=command.aliases?.map(alias=>alias.toLowerCase())??[];
    if(name===query)return 0;
    if(command.hidden)return 9;
    if(aliases.includes(query))return 1;
    if(name.startsWith(query))return 2;
    if(aliases.some(alias=>alias.startsWith(query)))return 3;
    return !prefixOnly&&fuzzy.has(name)?4:9;
  };
  const aliasLength=(command:CommandDescriptor)=>Math.min(...(command.aliases??[]).filter(alias=>alias.toLowerCase().startsWith(query)).map(alias=>alias.length));
  return catalog.map((command,index)=>({command,index,priority:priority(command),score:fuzzy.get(command.name.toLowerCase())??0}))
    .filter(item=>item.priority<9).sort((a,b)=>{
      if(a.priority!==b.priority)return a.priority-b.priority;
      if(a.priority===2&&a.command.name.length!==b.command.name.length)return a.command.name.length-b.command.name.length;
      if(a.priority===3&&aliasLength(a.command)!==aliasLength(b.command))return aliasLength(a.command)-aliasLength(b.command);
      const difference=a.score-b.score;
      if(Math.abs(difference)>0.1)return difference;
      return usageScore(b.command)-usageScore(a.command)||a.index-b.index;
    }).map(item=>item.command);
}

/** Reference useTypeahead: static hint for the initial space, then remaining
 * argument names only at token boundaries. Never replace submitted args. */
export function commandArgumentHint(input: string, dynamic: readonly CommandDescriptor[] = []): string | undefined {
  const match = /^(\/\S+) ([\s\S]*)$/.exec(input);
  if (!match || !input.endsWith(' ')) return;
  const command = commandCatalog(dynamic).find(cmd=>cmd.name===match[1] || cmd.aliases?.includes(match[1]));
  if (!command || command.hidden) return;
  if (!match[2] && command.argumentHint) return command.argumentHint;
  if (command.argNames?.length) return generateProgressiveArgumentHint([...command.argNames],parseArguments(match[2]));
}

/** Adapt reference skillUsageTracking to Ocean's existing per-user/project
 * bounded prompt history. Seven-day half-life, one event per minute per name.
 * No extra prompt log or unbounded persistent counter is introduced. */
export function commandUsageScores(entries: readonly {display:string;timestamp:number}[], now=Date.now()): ReadonlyMap<string,number> {
  const usage = new Map<string,{count:number;latest:number;lastCounted:number}>();
  for (const entry of [...entries].sort((a,b)=>b.timestamp-a.timestamp)) {
    const name = /^\/[^\s/]+/.exec(entry.display.trim())?.[0];
    if (!name || builtinCommandName(name) || !Number.isFinite(entry.timestamp) || entry.timestamp>now) continue;
    const current=usage.get(name);
    if (!current) usage.set(name,{count:1,latest:entry.timestamp,lastCounted:entry.timestamp});
    else if (current.lastCounted-entry.timestamp>=60_000) {current.count++;current.lastCounted=entry.timestamp;}
  }
  return new Map([...usage].map(([name,item])=>[name,item.count*Math.max(0.1,Math.pow(0.5,(now-item.latest)/(7*24*60*60*1000)))]));
}
