import { accessSync, chmodSync, constants, existsSync } from 'node:fs'
import { join } from 'node:path'
import type { PtyFactory, PtyProcess } from './terminal-file'

/**
 * Native PTY backend. `node-pty` is a native module (N-API, so its
 * prebuilt binaries load in Electron without a rebuild; ConPTY on
 * Windows, forkpty on macOS/Linux). It is loaded lazily on first
 * terminal open — never at app start — and kept out of the bundle:
 * electron-builder unpacks it from the asar (see asarUnpack in
 * electron-builder.yml) so the `.node` binary and the macOS
 * `spawn-helper` executable are real files the OS can exec.
 *
 * A load failure (missing/corrupt native binary for this platform)
 * rejects with a plain message the terminal pane shows as its error
 * state; the rest of the app is unaffected.
 */

interface NodePtyModule {
  spawn(
    shell: string,
    args: string[],
    options: {
      name: string
      cols: number
      rows: number
      cwd: string
      env: NodeJS.ProcessEnv
    }
  ): {
    pid: number
    write(data: string): void
    resize(cols: number, rows: number): void
    kill(signal?: string): void
    onData(listener: (data: string) => void): { dispose(): void }
    onExit(
      listener: (event: { exitCode: number; signal?: number }) => void
    ): { dispose(): void }
  }
}

let cached: Promise<PtyFactory> | null = null

export function loadNodePtyFactory(): Promise<PtyFactory> {
  cached ??= (async () => {
    let mod: NodePtyModule
    try {
      // @vite-ignore: resolved from node_modules at runtime, in dev
      // and inside the packaged app alike.
      mod = (await import(/* @vite-ignore */ 'node-pty')) as NodePtyModule
    } catch (error) {
      cached = null
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(
        `native PTY module failed to load (${detail}). `
        + 'Reinstall Ocean; if this persists, this platform build '
        + 'is missing its terminal component.')
    }
    if (typeof mod?.spawn !== 'function') {
      cached = null
      throw new Error('native PTY module failed to load (no spawn export).')
    }
    ensureSpawnHelperExecutable()
    const factory: PtyFactory = (options) => {
      const pty = mod.spawn(options.shell, options.args, {
        name: 'xterm-256color',
        cols: options.cols,
        rows: options.rows,
        cwd: options.cwd,
        env: options.env
      })
      const process_: PtyProcess = {
        pid: pty.pid,
        write: (data) => pty.write(data),
        resize: (cols, rows) => pty.resize(cols, rows),
        kill: (signal) => pty.kill(signal),
        onData: (listener) => pty.onData(listener),
        onExit: (listener) => pty.onExit(listener)
      }
      return process_
    }
    return factory
  })()
  return cached
}

/** macOS forkpty execs a `spawn-helper` binary shipped in the
 *  package; packaging can drop its executable bit, which makes every
 *  spawn fail. Restore it best-effort before first use. */
export function ensureSpawnHelperExecutable(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  roots: string[] = defaultNodePtyRoots()
): void {
  if (platform !== 'darwin') return
  for (const root of roots) {
    for (const candidate of [
      join(root, 'prebuilds', `darwin-${arch}`, 'spawn-helper'),
      join(root, 'build', 'Release', 'spawn-helper')
    ]) {
      try {
        if (!existsSync(candidate)) continue
        accessSync(candidate, constants.X_OK)
      } catch {
        try { chmodSync(candidate, 0o755) } catch { /* read-only install */ }
      }
    }
  }
}

function defaultNodePtyRoots(): string[] {
  // Dev: out/main -> apps/desktop/node_modules. Packaged:
  // app.asar/out/main -> app.asar/node_modules, whose native files
  // electron-builder unpacks to app.asar.unpacked.
  const roots = [
    join(__dirname, '../../node_modules/node-pty'),
    join(__dirname, '../node_modules/node-pty')
  ]
  return roots.flatMap((root) => [
    root,
    root.replace('app.asar', 'app.asar.unpacked')
  ])
}
