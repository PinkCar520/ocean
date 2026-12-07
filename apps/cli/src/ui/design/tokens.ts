import { noCliColor, resolveCliTheme } from './theme.js';

/** Shared UI primary HSL(20,86%,50%) rounded to RGB. */
export const OCEAN_BRAND = '#ED5B12';
export function resolveCliColors(env: NodeJS.ProcessEnv = process.env) {
  const theme = resolveCliTheme(env);
  const light = theme === 'light';
  const disabled = noCliColor(env);
  const color = (value: string): string | undefined => disabled ? undefined : value;
  return {
    brand: color(light ? '#A83D09' : OCEAN_BRAND),
    accent: color(light ? '#A83D09' : OCEAN_BRAND),
    selection: color(OCEAN_BRAND),
    suggestion: color(light ? '#5769F7' : theme === 'dark' ? '#B1B9F9' : 'blueBright'),
    onAccent: color('black'),
    muted: color(light ? '#666666' : theme === 'dark' ? '#A3A3A3' : 'gray'),
    success: color(light ? '#047857' : theme === 'dark' ? '#34D399' : 'green'),
    warning: color(light ? '#92400E' : theme === 'dark' ? '#FBBF24' : 'yellow'),
    danger: color(light ? '#B91C1C' : theme === 'dark' ? '#F87171' : 'red'),
    info: color(light ? '#075985' : theme === 'dark' ? '#7DD3FC' : 'cyan'),
    permission: color(light ? '#5149C6' : theme === 'dark' ? '#A5A0FF' : 'blue'),
    provider: color(light ? '#7E22CE' : theme === 'dark' ? '#C084FC' : 'magenta'),
    foreground: undefined,
    monochrome: disabled,
  };
}
export const cliColors = resolveCliColors();
