import { expect, it } from 'vitest';
import { COMMANDS, builtinCommandName, commandHelp } from './slashCommands.js';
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
