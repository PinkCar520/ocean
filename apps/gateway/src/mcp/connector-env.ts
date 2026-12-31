/**
 * ${VAR} placeholders in connector configuration may only read
 * gateway environment variables with the connector-dedicated
 * prefix (settings-configuration spec §2). A connector definition
 * must never be able to exfiltrate unrelated gateway secrets
 * (provider keys, OAuth keys, database URLs) into a header, a
 * child-process environment, or a URL by naming them.
 */
export const CONNECTOR_ENV_PREFIX = 'OCEAN_CONNECTOR_';

export function isConnectorEnvName(name: string): boolean {
  return (
    name.startsWith(CONNECTOR_ENV_PREFIX) &&
    /^[A-Z][A-Z0-9_]*$/.test(name.slice(CONNECTOR_ENV_PREFIX.length))
  );
}

/** Names of ${VAR} / ${VAR:-default} placeholders in a value. */
export function connectorEnvPlaceholders(value: string): string[] {
  return [...value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g)].map(
    (match) => match[1],
  );
}

/** First placeholder that violates the whitelist, if any. */
export function disallowedConnectorEnvName(
  values: Iterable<string>,
): string | null {
  for (const value of values) {
    for (const name of connectorEnvPlaceholders(value)) {
      if (!isConnectorEnvName(name)) return name;
    }
  }
  return null;
}

/**
 * Expand placeholders from the gateway environment. Non-whitelisted
 * names expand to their inline default or empty — never to the
 * environment value — so stored legacy definitions cannot leak.
 */
export function expandConnectorEnv(
  value: string,
  lookup: (name: string) => string | undefined = (name) =>
    process.env[name],
): string {
  return value.replace(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g,
    (_match, name: string, fallback?: string) =>
      isConnectorEnvName(name)
        ? (lookup(name) ?? fallback ?? '')
        : (fallback ?? ''),
  );
}

export function expandConnectorEnvMap(
  map: Record<string, string> | null | undefined,
  lookup?: (name: string) => string | undefined,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(map ?? {}).map(([key, value]) => [
      key,
      expandConnectorEnv(value, lookup),
    ]),
  );
}

/**
 * Minimal environment for a stdio connector child process: enough
 * to run, without inheriting gateway secrets. Explicit connector
 * env entries are merged over this by the caller.
 */
export function connectorChildEnv(
  explicit: Record<string, string> = {},
): Record<string, string> {
  const base: Record<string, string> = {};
  for (const key of [
    'PATH',
    'HOME',
    'USERPROFILE',
    'SystemRoot',
    'SYSTEMROOT',
    'TEMP',
    'TMP',
    'TMPDIR',
    'LANG',
    'LC_ALL',
    'TZ',
    'NODE_ENV',
  ]) {
    if (process.env[key]) base[key] = process.env[key] as string;
  }
  return { ...base, ...explicit };
}
