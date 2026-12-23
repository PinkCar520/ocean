/** Sandbox environment construction (G1): the sandboxed command's
 * environment is built from empty, never inherited from the host
 * process. Ocean's worker is a server-side process whose environment
 * holds platform/provider keys, so the threat model follows the
 * multi-tenant cloud principle (credentials stay outside the sandbox),
 * not a single-user local shell inheriting its owner's environment.
 *
 * Layers, in order:
 * 1. Base allowlist: a fixed set of non-secret variables copied from
 *    the host (PATH, LANG, TERM, ...), with HOME/TMPDIR/XDG dirs
 *    pointed at the sandbox's own writable tmp directory.
 * 2. Explicit passthrough: variables the user named one by one in
 *    user/managed settings (`sandbox.env.passthrough`). Naming a
 *    variable there is the explicit rule that authorizes that one
 *    user credential (e.g. GH_TOKEN) to enter in plaintext; anything
 *    not named stays out. Project/repository settings cannot add
 *    names (enforced where settings are projected, not here).
 * 3. Hard deny, no configuration surface can open it: platform and
 *    provider keys (model providers, Gateway internals, database and
 *    infra credentials), loader/interpreter injection variables, and
 *    the reserved names the sandbox itself owns (HOME, TMPDIR, proxy
 *    variables — the proxy is injected by the system, last).
 * 4. Heuristic scrub as a second layer only: a passthrough candidate
 *    whose value is shaped like a credential the user did not name
 *    (password-bearing URL, known provider key prefix) is dropped
 *    even if its name was listed, so an innocuous name cannot smuggle
 *    a host secret in. Name-shape heuristics alone never decide:
 *    unlisted variables are already out by construction. */

/** Non-secret host variables copied verbatim when present. */
export const SANDBOX_BASE_ENV_ALLOWLIST = [
  'PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'COLORTERM',
  'SHELL', 'TZ', 'USER', 'LOGNAME',
] as const;

const DEFAULT_PATH = '/usr/local/bin:/usr/bin:/bin';

/** Names the sandbox owns; passthrough can never override them. */
const RESERVED = new Set([
  'HOME', 'TMPDIR', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME',
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
]);

/** Platform/provider/infra credentials: never enter, even if named in
 * user/managed passthrough. Prefixes cover each provider's key family;
 * OCEAN_* is Ocean-internal configuration as a whole. */
const HOST_KEY_PREFIXES = [
  'OCEAN_', 'ANTHROPIC_', 'OPENAI_', 'DEEPSEEK_', 'GEMINI_',
  'GOOGLE_API', 'AZURE_', 'ELEVENLABS_', 'JWT_',
];
const HOST_KEY_NAMES = new Set([
  'DATABASE_URL', 'REDIS_URL', 'MONGODB_URI', 'AMQP_URL',
  'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN',
  'GCP_SERVICE_ACCOUNT_KEY', 'GOOGLE_APPLICATION_CREDENTIALS',
  'PRIVATE_KEY', 'SSH_AUTH_SOCK', 'GPG_AGENT_INFO',
]);

/** Loader/interpreter injection: a sandboxed command must not be able
 * to preload code into anything, and the host must not hand it the
 * means through a listed variable either. */
const INJECTION_PREFIXES = ['LD_', 'DYLD_'];
const INJECTION_NAMES = new Set([
  'NODE_OPTIONS', 'PYTHONPATH', 'PYTHONSTARTUP', 'RUBYOPT', 'PERL5OPT',
  'BASH_ENV', 'ENV', 'ZDOTDIR', 'GIT_SSH', 'GIT_SSH_COMMAND',
  'GIT_CONFIG_COUNT', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM',
]);

export function isSandboxEnvHardDenied(name: string): boolean {
  return RESERVED.has(name) || HOST_KEY_NAMES.has(name) ||
    INJECTION_NAMES.has(name) ||
    HOST_KEY_PREFIXES.some(prefix => name.startsWith(prefix)) ||
    INJECTION_PREFIXES.some(prefix => name.startsWith(prefix)) ||
    name.endsWith('_PRIVATE_KEY');
}

/** Second-layer value scrub: credential-shaped values are dropped
 * unless the variable's own name is the credential the user named
 * (GH_TOKEN=ghp_... is the authorized case; FOO=sk-ant-... or a
 * password-bearing URL under any name is not). */
const PROVIDER_VALUE_PREFIXES = [
  'sk-ant-', 'sk-proj-', 'sk-', 'AIza', 'xoxb-', 'xoxp-',
  '-----BEGIN', 'AKIA',
];
const USER_CREDENTIAL_NAME = /(^|_)(GH|GITHUB|GITLAB)?_?TOKEN$|(^|_)TOKEN$|(^|_)API_?KEY$|(^|_)SECRET(_KEY)?$|(^|_)PASSWORD$/i;

export function isSandboxEnvValueScrubbed(name: string, value: string): boolean {
  // Password-bearing URL (scheme://user:password@host) under any name.
  // Parsed by index, not regex: no backtracking on hostile values.
  const schemeEnd = value.indexOf('://');
  if (schemeEnd > 0) {
    const authority = value.slice(schemeEnd + 3).split('/', 1)[0];
    const at = authority.lastIndexOf('@');
    if (at > 0 && authority.slice(0, at).includes(':')) return true;
  }
  if (USER_CREDENTIAL_NAME.test(name)) return false;
  return PROVIDER_VALUE_PREFIXES.some(prefix => value.startsWith(prefix));
}

export interface SandboxEnvOptions {
  /** Sandbox-owned writable directory; becomes HOME and TMPDIR. */
  sandboxHome: string;
  /** Variable names explicitly authorized by user/managed settings. */
  passthrough?: readonly string[];
}

/** Build the sandboxed command's environment from empty. `hostEnv` is
 * only ever read for the base allowlist and the named passthrough
 * variables; it is never spread into the result. */
export function buildSandboxEnv(
  hostEnv: Readonly<Record<string, string | undefined>>,
  options: SandboxEnvOptions,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of SANDBOX_BASE_ENV_ALLOWLIST) {
    const value = hostEnv[name];
    if (value !== undefined && value !== '' &&
        !isSandboxEnvValueScrubbed(name, value))
      env[name] = value;
  }
  env.PATH = env.PATH ?? DEFAULT_PATH;
  env.SHELL = env.SHELL ?? '/bin/sh';
  env.HOME = options.sandboxHome;
  env.TMPDIR = options.sandboxHome;
  env.XDG_CACHE_HOME = options.sandboxHome + '/.cache';
  env.XDG_CONFIG_HOME = options.sandboxHome + '/.config';
  env.XDG_DATA_HOME = options.sandboxHome + '/.local/share';
  for (const name of options.passthrough ?? []) {
    if (isSandboxEnvHardDenied(name)) continue;
    const value = hostEnv[name];
    if (value === undefined) continue;
    if (isSandboxEnvValueScrubbed(name, value)) continue;
    env[name] = value;
  }
  return env;
}
