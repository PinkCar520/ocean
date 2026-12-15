import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CLI_PACKAGE = '@elevenlabs/cli@1.16.1';
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const GENERATED = resolve(ROOT, 'reports/engineering/elevenlabs-cli');

// Do not automatically run commands suggested by onboarding JSON. No arbitrary
// subcommands or argument forwarding; no paid operations in this helper.
export function invocation(mode, env = process.env) {
  const commands = { check: ['onboard', 'check'], skills: ['generate-skills'], help: ['--help'] };
  if (!Object.hasOwn(commands, mode)) throw new Error('Expected check, skills or help');
  const diagnostic = mode === 'check';
  // Only the explicitly requested local check can receive provider credentials.
  // Reference generation takes place outside the project dotenv search directory.
  const childEnv = diagnostic ? { ...env } : Object.fromEntries(
    ['PATH','HOME','USER','LOGNAME','TMPDIR','TMP','TEMP','LANG','LC_ALL','SystemRoot','USERPROFILE','APPDATA','LOCALAPPDATA']
      .filter(key => typeof env[key] === 'string').map(key => [key, env[key]]));
  childEnv.ELEVENLABS_TELEMETRY = 'off';
  return {
    command: 'npx', args: ['-y', CLI_PACKAGE, ...commands[mode]],
    options: { cwd: diagnostic ? ROOT : GENERATED, env: childEnv, stdio: 'inherit', shell: false },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: elevenlabs.mjs check|skills|help');
    if (process.platform === 'win32') throw new Error('Use the documented direct npx commands on Windows; helper supports macOS/Linux.');
    const call = invocation(process.argv[2]);
    if (call.options.cwd === GENERATED) mkdirSync(GENERATED, { recursive: true });
    const result = spawnSync(call.command, call.args, call.options);
    if (result.error) throw new Error('Unable to launch the pinned ElevenLabs CLI');
    process.exitCode = result.status ?? 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
