import React, { useEffect, useRef, useState } from 'react';
import { Box, Text } from 'ink';
import { useTerminalStdout as useStdout } from '../terminal/useTerminalStdout.js';
import type { StreamMode } from '../../llm/contentStream.js';
import { cliColors } from '../design/tokens.js';
import { stringWidth } from '../markdown/format.js';
import { activeElapsed, executionStatusDetails, fitExecutionStatus, type ExecutionProgress } from './executionProgress.js';
import { ANIMATION_INTERVAL, advanceTokenEstimate, animationFrame, blendColor, reducedMotion } from './spinnerAnimation.js';

type RunStatusProps = {
  active: boolean; mode?: StreamMode; streamingText?: string; progress?: ExecutionProgress; hasActiveTools?: boolean;
};

/** REPL-owned status. Only the visible animation row subscribes to its clock;
 * neither transcript nor composer rerenders on the animation tick. */
export function RunStatus({ active, mode, streamingText = '', progress, hasActiveTools = false }: RunStatusProps) {
  const visible = active && !(streamingText.trim() && (mode === 'responding' || mode === undefined));
  return visible ? <SpinnerAnimationRow mode={mode} progress={progress} hasActiveTools={hasActiveTools} /> : null;
}

function SpinnerAnimationRow({ mode, progress, hasActiveTools }: Pick<RunStatusProps, 'mode' | 'progress' | 'hasActiveTools'>) {
  const { stdout } = useStdout();
  const reduced = reducedMotion();
  const target = Math.ceil((progress?.requestChars ?? 0) / 4);
  const targetRef = useRef(target);
  const [clock, setClock] = useState(() => ({ now: performance.now(), estimate: target }));
  const start = useRef(clock.now);
  const [columns, setColumns] = useState(stdout.columns || 80);
  useEffect(() => {
    const resize = () => setColumns(stdout.columns || 80);
    stdout.on('resize', resize);
    return () => { stdout.off('resize', resize); };
  }, [stdout]);
  useEffect(() => { targetRef.current = target; }, [target]);
  useEffect(() => {
    const interval = reduced ? 250 : ANIMATION_INTERVAL;
    const timer = setInterval(() => {
      const now = performance.now();
      setClock(previous => ({
        now,
        estimate: advanceTokenEstimate(previous.estimate, targetRef.current, reduced, Math.floor((now - previous.now) / ANIMATION_INTERVAL)),
      }));
    }, interval);
    return () => clearInterval(timer);
  }, [reduced]);
  const now = Math.max(clock.now, progress?.startedAt ?? 0);
  const label = mode === 'thinking' ? 'Thinking...' : mode === 'responding' ? 'Responding...' : mode === 'tool-input' ? 'Preparing tool...' : mode === 'tool-use' ? 'Running tools...' : 'Working...';
  const { stalled, details, task } = executionStatusDetails(progress, mode, now, !!hasActiveTools,
    reduced ? target : Math.min(clock.estimate, target));
  const elapsed = progress ? activeElapsed(progress, now) : now - start.current;
  const stalledFor = stalled && progress ? Math.max(1, elapsed - progress.lastActivityAt - 3000) : 0;
  const presentation = fitExecutionStatus(label, details, task, columns);
  const frame = animationFrame(elapsed, mode, stringWidth(presentation.label), stalledFor, reduced);
  const base = cliColors.accent;
  const highlight = cliColors.monochrome ? undefined : blendColor(base, '#FFFFFF', 0.38);
  const color = stalled ? blendColor(base, cliColors.warning, frame.stall) : blendColor(base, highlight, frame.pulse);
  // Status labels are fixed ASCII; task labels remain in the width-fitted
  // suffix, never split into partial Unicode graphemes by the animation.
  const left = Math.max(0, frame.glimmer - 1);
  const right = Math.min(presentation.label.length, frame.glimmer + 2);
  const shimmer = left < right && highlight && !stalled;
  return <Box marginBottom={1}>
    <Text color={color}>{frame.glyph} </Text>
    <Text color={color}>{shimmer ? <><Text>{presentation.label.slice(0, left)}</Text><Text color={highlight}>{presentation.label.slice(left, right)}</Text><Text>{presentation.label.slice(right)}</Text></> : presentation.label}</Text>
    <Text dimColor>{presentation.suffix}</Text>
  </Box>;
}
