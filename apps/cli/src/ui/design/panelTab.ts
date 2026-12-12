import { resolveCliColors } from './tokens.js';
import { resolveCliTheme } from './theme.js';

export interface PanelTabPresentation {
  label: string;
  bold: boolean;
  color: string | undefined;
  backgroundColor: string | undefined;
}

/**
 * Panel navigation has its own contrasting foreground, without changing
 * the shared selection/caret tokens used by other CLI components.
 */
export function panelTabPresentation(label: string, selected: boolean, env: NodeJS.ProcessEnv = process.env): PanelTabPresentation {
  const colors = resolveCliColors(env);
  if (!selected) return { label: ' ' + label + ' ', bold: false, color: undefined, backgroundColor: undefined };
  if (colors.monochrome) return { label: '[' + label + ']', bold: true, color: undefined, backgroundColor: undefined };
  // A terminal without a reliable background hint is not necessarily dark
  // (e.g. macOS Terminal). Use the light-safe, high-contrast pair unless
  // dark mode is explicitly resolved. RGB avoids ANSI palette remapping.
  const dark = resolveCliTheme(env) === 'dark';
  return {
    label: ' ' + label + ' ',
    bold: true,
    color: dark ? '#000000' : '#FFFFFF',
    backgroundColor: dark ? colors.accent : resolveCliColors({ ...env, OCEAN_CLI_THEME: 'light' }).accent,
  };
}
