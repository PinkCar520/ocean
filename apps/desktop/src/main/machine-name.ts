import { execFile } from 'node:child_process'
import { hostname } from 'node:os'

type Platform = 'darwin' | 'win32' | 'linux'
type Runner = (command: string, args: string[]) => Promise<string>

const run: Runner = (command, args) =>
  new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 2_000 }, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout)
    })
  })

/**
 * The machine's own friendly name, shown exactly as the system reports
 * it: macOS ComputerName ("John's MacBook Air"), not the DNS hostname
 * ("Johns-MacBook-Air.local"). No guessing or cleanup is applied to
 * whatever the system returns; hostname() is only the fallback when
 * the friendly-name source is unavailable, also verbatim. Windows
 * hostname() already is the computer name.
 */
export async function machineDisplayName(
  platform: Platform,
  runner: Runner = run,
  fallback: () => string = hostname,
): Promise<string> {
  const source =
    platform === 'darwin'
      ? (['/usr/sbin/scutil', ['--get', 'ComputerName']] as const)
      : platform === 'linux'
        ? (['hostnamectl', ['--pretty']] as const)
        : null
  if (source) {
    try {
      const name = (await runner(source[0], [...source[1]])).trim()
      if (name) return name.slice(0, 128)
    } catch {
      // Friendly name unavailable; fall through to the hostname.
    }
  }
  return fallback().slice(0, 128)
}
