export type CliTheme = 'terminal' | 'light' | 'dark';
export function resolveCliTheme(env: NodeJS.ProcessEnv = process.env): CliTheme {
  if (env.OCEAN_CLI_THEME === 'light' || env.OCEAN_CLI_THEME === 'dark') return env.OCEAN_CLI_THEME;
  if (env.OCEAN_CLI_THEME === 'terminal') return 'terminal';
  const last = env.COLORFGBG?.split(';').at(-1);
  if (last && /^\d+$/.test(last)) {
    const index = Number(last);
    if (index >= 0 && index <= 15) return index === 7 || index === 15 ? 'light' : index === 0 || index === 8 ? 'dark' : 'terminal';
  }
  return 'terminal';
}
export function noCliColor(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.NO_COLOR) || env.FORCE_COLOR === '0' || env.TERM === 'dumb';
}
