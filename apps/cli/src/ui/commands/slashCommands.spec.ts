import { expect, it } from 'vitest';
import { COMMANDS, builtinCommandName, commandCatalog, commandSuggestions, commandArgumentHint, commandUsageScores, isCommandInvocation } from './slashCommands.js';
import { readFileSync } from 'node:fs';

it('keeps help, completion and the actual native dispatch names in sync', () => {
  const source = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
  const dispatch = source.slice(source.indexOf('switch (command)'), source.indexOf('  useInput((input, key)'));
  const names = [...dispatch.matchAll(/case '([a-z-]+)':/g)].map(match => '/' + match[1]).sort();
  expect(COMMANDS.map(command => command.name).sort()).toEqual(names);
  expect(new Set(names).size).toBe(25);
  expect(names).toContain('/plan');
  expect(names).toContain('/debug');
  expect(names).toContain('/export');
  expect(names).toContain('/sync');
  expect(names).toContain('/rewind');
  expect(builtinCommandName('/undo')).toBe('/rewind');
  expect(builtinCommandName('/checkpoint')).toBe('/rewind');
  for (const command of COMMANDS) {
    expect(commandCatalog()).toContain(command);
    expect(builtinCommandName(command.name.toUpperCase() + ' argument')).toBe(command.name);
  }
  expect(builtinCommandName('/unknown')).toBeUndefined();
  expect(builtinCommandName('/allowed-tools')).toBe('/permissions');
  expect(builtinCommandName('/continue')).toBe('/resume');
  expect(builtinCommandName('/sessions')).toBeUndefined();
});

it('dispatches only a bare leading command word and leaves glued prose to the model', () => {
  expect(isCommandInvocation('/status')).toBe(true);
  expect(isCommandInvocation('  /STATUS  ')).toBe(true);
  expect(isCommandInvocation('/status 这是？')).toBe(true);
  expect(isCommandInvocation('/allowed-tools x')).toBe(true);
  expect(isCommandInvocation('/asdf')).toBe(true);
  expect(isCommandInvocation('/status这是？')).toBe(false);
  expect(isCommandInvocation('/status，')).toBe(false);
  expect(isCommandInvocation('/状态')).toBe(false);
  expect(isCommandInvocation('ocean/cli /status这是？')).toBe(false);
  expect(isCommandInvocation('explain /status')).toBe(false);
  expect(isCommandInvocation('')).toBe(false);
});

it('resolves canonical names and aliases, live availability, and dynamic source collisions', () => {
  let enabled = false;
  const dynamic = [
    {name:'/review-code',desc:'Review changes',source:'plugin' as const,isEnabled:()=>enabled},
    {name:'/permissions',desc:'must not override native dispatch'},
    {name:'/allowed-tools',desc:'must not override native alias'},
  ];
  expect(commandSuggestions('/allowed',dynamic)[0]?.name).toBe('/permissions');
  expect(commandSuggestions('/mode',dynamic)[0]?.name).toBe('/mode');
  expect(commandCatalog(dynamic).some(cmd=>cmd.name==='/review-code')).toBe(false);
  enabled = true;
  expect(commandSuggestions('/review',dynamic)[0]?.name).toBe('/review-code');
  expect(commandCatalog(dynamic).filter(cmd=>cmd.name==='/permissions')).toHaveLength(1);
  expect(commandCatalog(dynamic).some(cmd=>cmd.name==='/allowed-tools')).toBe(false);
});

it('shows static and progressive argument hints without replacing typed arguments',()=>{
  const dynamic=[{name:'/review',desc:'Review code',argumentHint:'<file> <mode>',argNames:['file','mode']}];
  expect(commandArgumentHint('/review ',dynamic)).toBe('<file> <mode>');
  expect(commandArgumentHint('/review "a b.ts" ',dynamic)).toBe('[mode]');
  expect(commandArgumentHint('/review "a b.ts" strict ',dynamic)).toBeUndefined();
  expect(commandArgumentHint('/review a',dynamic)).toBeUndefined();
});

it('ranks recently used prompt commands ahead of native rows and preserves exact matches',()=>{
  const now=1_000_000_000;
  const usage=commandUsageScores([
    {display:'/review-code HEAD',timestamp:now},
    {display:'/review-code HEAD',timestamp:now-1000},
    {display:'/review-code HEAD',timestamp:now-60001},
    {display:'/review-old',timestamp:now-7*24*60*60*1000},
    {display:'/help',timestamp:now},
  ],now);
  expect(usage.get('/review-code')).toBe(2);
  expect(usage.get('/review-old')).toBe(0.5);
  expect(usage.has('/help')).toBe(false);
  const dynamic=[{name:'/review-old',desc:'Old'},{name:'/review-code',desc:'Code'}];
  expect(commandSuggestions('/',dynamic,false,usage).slice(0,3).map(cmd=>cmd.name)).toEqual(['/review-code','/review-old','/help']);
  expect(commandSuggestions('/review-old',dynamic,false,usage)[0]?.name).toBe('/review-old');
});


it('uses reference Fuse search for typos and description keys without changing exact and prefix priority',()=>{
  const dynamic=[{name:'/deployment-audit',desc:'Inspect release provenance'},{name:'/review-code',desc:'Check modifications'}];
  expect(commandSuggestions('/deplyment',dynamic).map(cmd=>cmd.name)).toContain('/deployment-audit');
  expect(commandSuggestions('/provenance',dynamic).map(cmd=>cmd.name)).toContain('/deployment-audit');
  expect(commandSuggestions('/deplyment',dynamic,true)).toEqual([]);
  expect(commandSuggestions('/review-code',dynamic)[0]?.name).toBe('/review-code');
  expect(commandSuggestions('/deplyment',[]).map(cmd=>cmd.name)).not.toContain('/deployment-audit');
});
