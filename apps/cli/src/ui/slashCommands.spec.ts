import { expect, it } from 'vitest';
import { COMMANDS, builtinCommandName, commandHelp, commandCatalog, commandSuggestions } from './slashCommands.js';
import { readFileSync } from 'node:fs';

it('keeps help, completion and the actual native dispatch names in sync', () => {
  const source = readFileSync(new URL('./app.tsx', import.meta.url), 'utf8');
  const dispatch = source.slice(source.indexOf('switch (command)'), source.indexOf('  useInput((input, key)'));
  const names = [...dispatch.matchAll(/case '([a-z-]+)':/g)].map(match => '/' + match[1]).sort();
  expect(COMMANDS.map(command => command.name).sort()).toEqual(names);
  expect(new Set(names).size).toBe(19);
  for (const command of COMMANDS) {
    expect(commandHelp()).toContain(command.name);
    expect(builtinCommandName(command.name.toUpperCase() + ' argument')).toBe(command.name);
  }
  expect(builtinCommandName('/unknown')).toBeUndefined();
  expect(builtinCommandName('/allowed-tools')).toBe('/permissions');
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
  expect(commandHelp(dynamic)).toContain('/review-code');
});
