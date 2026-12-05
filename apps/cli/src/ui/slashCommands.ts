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
  { name: '/help', desc: 'Show available commands' },
  { name: '/login', desc: 'Sign in to Ocean Gateway' },
  { name: '/logout', desc: 'Remove local credentials' },
  { name: '/whoami', desc: 'Show current identity' },
  { name: '/clear', desc: 'Clear conversation history' },
  { name: '/new', desc: 'Start a new persistent session' },
  { name: '/sessions', desc: 'List saved sessions' },
  { name: '/resume', desc: 'Resume a saved session' },
  { name: '/tasks', desc: 'Show the current plan and task status' },
  { name: '/permissions', desc: 'Manage allow, ask and deny tool permission rules', aliases: ['/allowed-tools'] },
  { name: '/model', desc: 'Select or switch models' },
  { name: '/skills', desc: 'List active skills' },
  { name: '/tools', desc: 'List built-in tools' },
  { name: '/mcp', desc: 'List MCP servers' },
  { name: '/add-dir', desc: 'Add a session working directory' },
  { name: '/remove-dir', desc: 'Remove a session working directory' },
  { name: '/mode', desc: 'Show or set the permission mode' },
  { name: '/exit', desc: 'Quit the application' },
  { name: '/quit', desc: 'Alias for /exit' },
] as const satisfies readonly CommandDescriptor[];

const BUILTINS: readonly CommandDescriptor[] = COMMANDS;

export function builtinCommandName(input: string): string | undefined {
  const name = input.trim().split(/\s+/)[0].toLowerCase();
  return BUILTINS.find(command => command.name === name || command.aliases?.includes(name))?.name;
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

/** Reference priority: exact name, exact alias, name prefix, alias prefix,
 * then command-part / description matches. No dependency on an uninstalled
 * Fuse index; deterministic tie order preserves the Ocean command menu. */
export function commandSuggestions(input: string, dynamic: readonly CommandDescriptor[] = [], prefixOnly = false, usage: ReadonlyMap<string,number> = new Map()): CommandDescriptor[] {
  if (!input.startsWith('/') || /\s/.test(input)) return [];
  const query = input.toLowerCase();
  const word = query.slice(1);
  const score = (command: CommandDescriptor) => {
    const name = command.name.toLowerCase();
    const aliases = command.aliases?.map(alias => alias.toLowerCase()) ?? [];
    if (name === query) return 0;
    if (command.hidden) return 9;
    if (aliases.includes(query)) return 1;
    if (name.startsWith(query)) return 2;
    if (aliases.some(alias => alias.startsWith(query))) return 3;
    if (prefixOnly || !word) return 9;
    if (name.slice(1).split(/[:_-]/).some(part => part.startsWith(word))) return 4;
    if (name.includes(word)) return 5;
    if (command.desc.toLowerCase().split(/\s+/).some(part => part.startsWith(word))) return 6;
    return 9;
  };
  const catalog = commandCatalog(dynamic);
  const usageScore = (command: CommandDescriptor) => BUILTINS.includes(command) ? 0 : usage.get(command.name) ?? 0;
  // Preserve Ocean's native order while putting up to five recent prompt
  // commands first, as in the reference empty-query command menu.
  if (!word) {
    const visible = catalog.filter(command => !command.hidden);
    const recent = visible.filter(command=>usageScore(command)>0).sort((a,b)=>usageScore(b)-usageScore(a)).slice(0,5);
    return [...recent,...visible.filter(command=>!recent.includes(command))];
  }
  return catalog.map((command,index)=>({command,index,score:score(command)}))
    .filter(item=>item.score<9).sort((a,b)=>a.score-b.score||
      (a.score===2 ? a.command.name.length-b.command.name.length : 0) ||
      usageScore(b.command)-usageScore(a.command)||a.index-b.index).map(item=>item.command);
}

export function commandHelp(dynamic: readonly CommandDescriptor[] = []): string {
  return '▤ Available Commands:\n' + commandCatalog(dynamic).filter(command=>!command.hidden)
    .map(command => '  ' + command.name.padEnd(18) + ' - ' + command.desc).join('\n');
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
