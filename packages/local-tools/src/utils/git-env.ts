/**
 * Environment for git child processes, built from an allowlist.
 *
 * Git runs repository-controlled code on the host's behalf — hooks,
 * fsmonitor, credential helpers, textconv/filter drivers — so the
 * child must not inherit the host process environment wholesale:
 * Ocean's own process holds provider/API keys that a hook could
 * otherwise read straight out of `process.env`. Only variables git
 * itself needs to locate itself, the user's configuration and
 * credentials-by-reference (ssh agent socket, askpass program,
 * proxy/TLS settings) are copied; secret values and git's
 * operation-redirecting variables (GIT_DIR, GIT_INDEX_FILE,
 * GIT_CONFIG_* injection, ...) never pass through.
 *
 * Consequence, by design: token-in-environment credential helpers
 * (e.g. `gh` reading GH_TOKEN) do not see the token. Helpers that
 * read the user's git config / keychain / ssh agent keep working,
 * because HOME and SSH_AUTH_SOCK are allowlisted.
 */
const GIT_ENV_ALLOWLIST = [
  // Locating git and its helpers; platform basics.
  'PATH', 'PATHEXT', 'ComSpec', 'SystemRoot', 'windir', 'SystemDrive',
  'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
  'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME',
  'TMPDIR', 'TEMP', 'TMP',
  'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'TZ',
  'USER', 'LOGNAME',
  // Commit identity fallback git reads from the environment.
  'EMAIL',
  'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_AUTHOR_DATE',
  'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'GIT_COMMITTER_DATE',
  // Auth by reference for explicit push/pull: agent socket and the
  // user's own askpass/ssh programs, never a secret value.
  'SSH_AUTH_SOCK', 'SSH_AGENT_PID', 'SSH_ASKPASS', 'GIT_ASKPASS',
  'GIT_SSH', 'GIT_SSH_COMMAND', 'GNUPGHOME',
  // Network reachability for explicit push/pull.
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'GIT_SSL_CAINFO', 'GIT_SSL_CAPATH',
] as const;

/** Build a git child environment from empty. `extra` carries the
 * caller's own fixed git flags (e.g. GIT_LITERAL_PATHSPECS) and is
 * applied last; it must never be derived from repository content. */
export function gitChildEnv(
  hostEnv: Readonly<Record<string, string | undefined>> = process.env,
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of GIT_ENV_ALLOWLIST) {
    const value = hostEnv[name];
    if (value !== undefined) env[name] = value;
  }
  // Never block on a credential prompt in a host-driven git call.
  env.GIT_TERMINAL_PROMPT = '0';
  for (const [name, value] of Object.entries(extra)) env[name] = value;
  return env;
}
