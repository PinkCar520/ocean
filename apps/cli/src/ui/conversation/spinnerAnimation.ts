import type { StreamMode } from '../../llm/contentStream.js';

const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
export const ANIMATION_INTERVAL = 50;

export function reducedMotion(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(1|true)$/i.test(env.OCEAN_CLI_REDUCED_MOTION ?? '') || env.TERM === 'dumb';
}

/** A single clock drives the glyph, requesting glimmer, tool pulse and stall
 * transition. Based on the reference SpinnerAnimationRow, using Ocean's
 * measured active elapsed time rather than an additional execution clock. */
export function animationFrame(time: number, mode: StreamMode | undefined, width: number, stalledFor: number, reduced: boolean) {
  const t = Math.max(0, time);
  const cycle = Math.max(1, width + 20);
  const requesting = mode === 'requesting';
  const phase = Math.floor(t / (requesting ? 50 : 200)) % cycle;
  const stall = stalledFor > 0 ? reduced ? 1 : Math.min(stalledFor / 2000, 1) : 0;
  return {
    glyph: reduced ? '●' : frames[Math.floor(t / 120) % frames.length]!,
    glimmer: reduced || stalledFor > 0 || mode === 'tool-use' ? -100 : requesting ? phase - 10 : width + 10 - phase,
    pulse: reduced || stalledFor > 0 || mode !== 'tool-use' ? 0 : (Math.sin(t / 1000 * Math.PI) + 1) / 2,
    stall,
  };
}

/** Animate only a provisional token estimate. A provider's reported usage
 * replaces the estimate immediately, including downward corrections. */
export function advanceTokenEstimate(previous: number, target: number, reduced: boolean, ticks = 1): number {
  if (reduced || target <= previous) return target;
  let current = previous;
  for (let i = 0; i < Math.min(100, Math.max(1, ticks)) && current < target; i++) {
    const gap = target - current;
    current += Math.min(gap, gap < 70 ? 3 : gap < 200 ? Math.max(8, Math.ceil(gap * 0.15)) : 50);
  }
  return current;
}

export function blendColor(from: string | undefined, to: string | undefined, opacity: number): string | undefined {
  if (!from || !to) return from;
  if (!/^#[0-9a-f]{6}$/i.test(from) || !/^#[0-9a-f]{6}$/i.test(to)) return opacity >= 0.5 ? to : from;
  const alpha = Math.max(0, Math.min(1, opacity));
  const channel = (offset: number) => Math.round(parseInt(from.slice(offset, offset + 2), 16) * (1 - alpha) + parseInt(to.slice(offset, offset + 2), 16) * alpha).toString(16).padStart(2, '0');
  return '#' + channel(1) + channel(3) + channel(5);
}
