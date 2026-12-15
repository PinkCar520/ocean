import { FrameListeners } from './liveViewport.js';
import React from 'react';
import { render, type DOMElement, type RenderOptions } from 'ink';
import { readFileSync } from 'node:fs';
import { CursorDeclarationContext, NativeCaretContext, type CursorDeclaration, type CursorDeclarationSetter } from './DeclaredCursor.js';
import { filterNativeCursorOutput, resolveCursorDeclaration, SHOW_CURSOR, HIDE_CURSOR, type TerminalPoint } from './terminalCursor.js';

type InkInstance = {
  rootNode: DOMElement;
  setCursorPosition(position: TerminalPoint | undefined): void;
  isUnmounting: boolean;
  isUnmounted: boolean;
  lastOutputHeight: number;
};

/** Version-pinned bridge to Ink's frame scheduler and cursor log.
 * Reference: restored-src/src/ink/ink.tsx (post-layout declaration, park,
 * return-to-bottom and conditional cleanup). Ink tracks parked offsets
 * in its log-update engine; translate visibility at the renderer boundary.
 * No process-wide stdout monkey patch. */
export async function renderTerminal(node: React.ReactNode, options: RenderOptions = {}) {
  const stdout = (options.stdout ?? process.stdout) as NodeJS.WriteStream;
  const stdin = (options.stdin ?? process.stdin) as NodeJS.ReadStream;
  if (!stdout.isTTY || options.debug || options.isScreenReaderEnabled || process.env.INK_SCREEN_READER === 'true') {
    return render(node, options);
  }
  const entry = import.meta.resolve('ink');
  const pkg = JSON.parse(readFileSync(new URL('../package.json', entry), 'utf8')) as { version: string };
  if (pkg.version !== '6.8.0') throw new Error('Ocean terminal cursor adapter requires Ink 6.8.0');
  const { default: instances } = await import(new URL('./instances.js', entry).href) as { default: WeakMap<object, InkInstance> };
  const accessibility = /^(1|true|yes|on)$/i.test(process.env.OCEAN_CLI_ACCESSIBILITY ?? '');
  // The terminal's first visible frame can precede Ink useInput's passive
  // effect. Acquire raw input before painting, so committed IME bytes and
  // Enter cannot be consumed by the kernel's canonical input/echo buffer.
  // Ink still owns its readable subscription and ref-counted input lifecycle.
  const acquireRaw = stdin.isTTY && typeof stdin.setRawMode === 'function' && !stdin.isRaw;
  let rawAcquired = false;
  let declaration: CursorDeclaration | null = null;
  let stopped = false;
  let queued = false;
  let installed = false;
  let instance: InkInstance | undefined;
  let originalRender: (() => void) | undefined;
  const stream = new Proxy(stdout, {
    get(target, key) {
      if (key === 'write') return (chunk: string | Uint8Array, ...args: unknown[]) => {
        const visible = stopped || !!instance?.isUnmounting || accessibility;
        const next = typeof chunk === 'string' ? filterNativeCursorOutput(chunk, visible) : chunk;
        return Reflect.apply(target.write, target, [next, ...args]);
      };
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const requestFrame = () => {
    if (queued || stopped) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (!stopped && instance && !instance.isUnmounting && !instance.isUnmounted) originalRender?.();
    });
  };
  const declare: CursorDeclarationSetter = (next, clearIfNode) => {
    if (!next && clearIfNode !== undefined && declaration?.node !== clearIfNode) return;
    const old = declaration;
    declaration = next;
    if (old?.node !== next?.node || old?.relativeX !== next?.relativeX || old?.relativeY !== next?.relativeY) requestFrame();
  };
  const listeners = new Set<() => void>();
  const wrap = (child: React.ReactNode) => <CursorDeclarationContext.Provider value={declare}>
    <NativeCaretContext.Provider value={accessibility}><FrameListeners.Provider value={listeners}>{child}</FrameListeners.Provider></NativeCaretContext.Provider>
  </CursorDeclarationContext.Provider>;
  const restore = () => {
    if (stopped) return;
    stopped = true;
    declaration = null;
    if (rawAcquired && !stdin.destroyed && stdin.isRaw) stdin.setRawMode(false);
    if (!stdout.destroyed && !stdout.writableEnded) stdout.write(SHOW_CURSOR);
  };
  let app: ReturnType<typeof render>;
  try {
    if (acquireRaw) { stdin.setRawMode(true); rawAcquired = true; }
    stdout.write(HIDE_CURSOR);
    app = render(wrap(node), {
      ...options, stdout: stream,
      onRender: metrics => {
        // Resolve after the real Ink renderer has completed Yoga layout.
        instance = instances.get(stream);
        if (instance && !installed) {
          installed = true;
          originalRender = instance.rootNode.onRender;
          // Match reference scheduling: resetAfterCommit precedes ref attach
          // and layout effects. The microtask reads the committed declaration.
          instance.rootNode.onRender = requestFrame;
        }
        if (instance) {
          let target = instance.isUnmounting ? undefined : resolveCursorDeclaration(declaration, instance.rootNode);
          const height = instance.rootNode.yogaNode?.getComputedHeight() ?? 0;
          const rows = stdout.rows || 24;
          if (target && (target.x >= (stdout.columns || 80) || target.y < Math.max(0, height - rows))) target = undefined;
          // Ink's fullscreen/clear path starts on the last line (no LF).
          // Its cursor suffix normally assumes an extra trailing newline.
          if (target && (height >= rows || instance.lastOutputHeight >= rows)) target = { ...target, y: target.y + 1 };
          instance.setCursorPosition(target);
        }
        for (const listener of listeners) listener();
        options.onRender?.(metrics);
      },
    });
  } catch (error) {
    restore();
    throw error;
  }
  return {
    ...app,
    rerender: (child: React.ReactNode) => app.rerender(wrap(child)),
    unmount: () => { try { app.unmount(); } finally { restore(); } },
    waitUntilExit: async () => { try { return await app.waitUntilExit(); } finally { restore(); } },
  };
}
