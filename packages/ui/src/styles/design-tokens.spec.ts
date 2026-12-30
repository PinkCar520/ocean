import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import packageJson from '../../package.json';

const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), 'utf8');
const designMd = read('../../../../DESIGN.md');
const tokensCss = read('./tokens.css');
const indexCss = read('./index.css');

/**
 * Drift guard: DESIGN.md frontmatter is the machine-readable spec and
 * tokens.css is the single source for token values. If either side is
 * edited without the other, this spec fails instead of letting the
 * handbook and the code diverge silently.
 */

type Frontmatter = Record<string, Record<string, string> | Record<string, Record<string, string>>>;

/** Parse the small, fixed-shape YAML frontmatter used by DESIGN.md. */
function parseFrontmatter(markdown: string): Frontmatter {
  const match = markdown.match(/^---\n([\s\S]*?)\n---\n/);
  if (!match) throw new Error('DESIGN.md frontmatter not found');
  const root: Record<string, unknown> = {};
  const stack: Array<{ indent: number; node: Record<string, unknown> }> = [{ indent: -1, node: root }];
  for (const line of match[1].split('\n')) {
    if (!line.trim()) continue;
    const indent = line.length - line.trimStart().length;
    const pair = line.trim().match(/^([\w-]+):\s*(.*)$/);
    if (!pair) throw new Error(`Unparseable frontmatter line: ${line}`);
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop();
    const parent = stack[stack.length - 1].node;
    if (pair[2] === '') {
      const child: Record<string, unknown> = {};
      parent[pair[1]] = child;
      stack.push({ indent, node: child });
    } else {
      parent[pair[1]] = pair[2].replace(/^"(.*)"$/, '$1');
    }
  }
  return root as Frontmatter;
}

/** Declarations of the first rule whose selector contains `selectorPart`. */
function declarationsFor(css: string, selectorPart: string): Map<string, string> {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  let searchFrom = 0;
  for (;;) {
    const open = stripped.indexOf('{', searchFrom);
    if (open === -1) throw new Error(`Selector not found in tokens.css: ${selectorPart}`);
    const selector = stripped.slice(searchFrom, open);
    let depth = 1;
    let close = open + 1;
    while (depth > 0 && close < stripped.length) {
      if (stripped[close] === '{') depth += 1;
      else if (stripped[close] === '}') depth -= 1;
      close += 1;
    }
    const body = stripped.slice(open + 1, close - 1);
    if (selector.includes(selectorPart) && !body.includes('{')) {
      const declarations = new Map<string, string>();
      for (const decl of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
        declarations.set(decl[1], decl[2].trim());
      }
      return declarations;
    }
    // Descend into wrapping blocks such as @layer base.
    searchFrom = body.includes('{') ? open + 1 : close;
  }
}

const normalize = (value: string) => value.replace(/\s+/g, ' ').replace(/,\s+/g, ',').trim();
/** Frontmatter writes `hsl(20 40% 98%)`; tokens store the bare triplet. */
const normalizeColor = (value: string) => normalize(value.replace(/^hsl\((.*)\)$/, '$1'));

const frontmatter = parseFrontmatter(designMd);
const light = declarationsFor(tokensCss, ':root');
const dark = declarationsFor(tokensCss, ':root.dark');

describe('DESIGN.md frontmatter matches tokens.css', () => {
  it('core colors agree in light and dark', () => {
    const colors = frontmatter.colors as Record<string, Record<string, string>>;
    for (const [theme, tokens] of [['light', light], ['dark', dark]] as const) {
      const entries = Object.entries(colors[theme]);
      expect(entries.length).toBeGreaterThan(10);
      for (const [name, value] of entries) {
        expect(tokens.get(`--${name}`), `${theme} --${name}`).toBeDefined();
        expect(normalizeColor(tokens.get(`--${name}`)!), `${theme} --${name}`).toBe(normalizeColor(value));
      }
    }
  });

  it('shadows and font families agree', () => {
    const shadows = frontmatter.shadows as Record<string, string>;
    for (const [name, value] of Object.entries(shadows)) {
      const raw = `--ocean-${name.replace(/^ocean-/, 'shadow-')}`;
      expect(light.get(raw), raw).toBeDefined();
      expect(normalize(light.get(raw)!), raw).toBe(normalize(value));
    }
    const typography = frontmatter.typography as Record<string, string>;
    for (const family of ['sans', 'display'] as const) {
      const raw = `--ocean-font-${family}`;
      expect(normalize(light.get(raw)!.replace(/"/g, '')), raw).toBe(normalize(typography[family]));
    }
  });

  it('rounded scale derives from --radius as documented', () => {
    const rounded = frontmatter.rounded as Record<string, string>;
    const radius = light.get('--radius');
    expect(radius).toBeDefined();
    const rem = radius!.match(/^([\d.]+)rem$/);
    expect(rem, `--radius must stay in rem, got ${radius}`).not.toBeNull();
    const basePx = Number(rem![1]) * 16;
    expect(rounded.lg).toBe(`${basePx}px`);
    expect(rounded.md).toBe(`${basePx - 2}px`);
    expect(rounded.sm).toBe(`${basePx - 4}px`);
    // The Tailwind bridge derives the same scale from the same token.
    expect(indexCss).toContain('--radius-lg: var(--radius);');
    expect(indexCss).toContain('--radius-md: calc(var(--radius) - 2px);');
    expect(indexCss).toContain('--radius-sm: calc(var(--radius) - 4px);');
  });

  it('index.css imports tokens.css and bridges instead of redeclaring values', () => {
    expect(indexCss).toContain('@import "./tokens.css";');
    expect(indexCss).toContain('--shadow-ocean-overlay: var(--ocean-shadow-overlay);');
    expect(indexCss).toContain('--font-sans: var(--ocean-font-sans);');
    expect(indexCss).toContain('--color-terminal-surface: var(--terminal-surface);');
    // Core token literals live in tokens.css only; the incognito
    // overrides in index.css are the deliberate exception and use
    // neutral triplets, never the light/dark core values.
    for (const name of ['background', 'foreground', 'card', 'primary', 'sidebar']) {
      expect(indexCss).not.toContain(`--${name}: ${light.get(`--${name}`)};`);
      expect(indexCss).not.toContain(`--${name}: ${dark.get(`--${name}`)};`);
    }
  });

  it('terminal pane surface matches the light sidebar surface and never flips', () => {
    // The right sidebar and its panes render on --background; the
    // terminal pane pins the light value as a literal so dark and
    // incognito cannot flip it. Convert the light triplet to hex
    // and require exact agreement instead of a second, drifting
    // copy of the surface color.
    const triplet = light.get('--background')!.match(/^([\d.]+) ([\d.]+)% ([\d.]+)%$/);
    expect(triplet, `--background must stay an HSL triplet, got ${light.get('--background')}`)
      .not.toBeNull();
    const [h, s, l] = [Number(triplet![1]) / 360, Number(triplet![2]) / 100,
      Number(triplet![3]) / 100];
    const channel = (n: number) => {
      const k = (n + h * 12) % 12;
      const a = s * Math.min(l, 1 - l);
      return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
    };
    const hex = `#${[channel(0), channel(8), channel(4)]
      .map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    expect(light.get('--terminal-pane-surface')).toBe(hex);
    // Always light: the dark/incognito block must not override the
    // terminal pane tokens, and the removed ghost-button control
    // tokens must not come back.
    for (const name of [...light.keys()].filter((k) => k.startsWith('--terminal-pane-'))) {
      expect(dark.has(name), `dark must not override ${name}`).toBe(false);
    }
    expect(light.has('--terminal-pane-control')).toBe(false);
    expect(light.has('--terminal-pane-control-hover')).toBe(false);
    expect(indexCss).not.toContain('terminal-pane-control');
    expect(indexCss).toContain(
      '--color-terminal-pane-surface: var(--terminal-pane-surface);');
  });

  it('tokens.css is exported for standalone consumers', () => {
    const exportsMap = (packageJson as { exports: Record<string, string> }).exports;
    expect(exportsMap['./styles/tokens.css']).toBe('./src/styles/tokens.css');
    expect(exportsMap['./styles']).toBe('./src/styles/index.css');
  });
});
