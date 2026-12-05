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
  { name: '/permissions', desc: 'Manage allow, ask and deny tool permission rules' },
  { name: '/model', desc: 'Select or switch models' },
  { name: '/skills', desc: 'List active skills' },
  { name: '/tools', desc: 'List built-in tools' },
  { name: '/mcp', desc: 'List MCP servers' },
  { name: '/add-dir', desc: 'Add a session working directory' },
  { name: '/remove-dir', desc: 'Remove a session working directory' },
  { name: '/mode', desc: 'Show or set the permission mode' },
  { name: '/exit', desc: 'Quit the application' },
  { name: '/quit', desc: 'Alias for /exit' },
] as const;

export function builtinCommandName(input: string): string | undefined {
  const name = input.trim().split(/\s+/)[0].toLowerCase();
  if (name === '/allowed-tools') return '/permissions';
  return COMMANDS.find(command => command.name === name)?.name;
}
export function commandHelp(): string {
  return '▤ Available Commands:\n' + COMMANDS.map(command => '  ' + command.name.padEnd(18) + ' - ' + command.desc).join('\n');
}
