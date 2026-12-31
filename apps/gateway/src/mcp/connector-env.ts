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

interface Placeholder {
  name: string;
  fallback?: string;
  start: number;
  end: number;
}

/**
 * Linear scan for ${VAR} / ${VAR:-default} placeholders. A regex
 * over connector-supplied values backtracks polynomially on
 * inputs like "${A:-" repeated; this scan is O(n) and treats a
 * malformed opener as literal text.
 */
function scanPlaceholders(value: string): Placeholder[] {
  const found: Placeholder[] = [];
  let cursor = 0;
  while (cursor < value.length) {
    const start = value.indexOf('${', cursor);
    if (start === -1) break;
    let index = start + 2;
    const nameStart = index;
    const isNameStart = (ch: string) =>
      (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_';
    const isNameChar = (ch: string) =>
      isNameStart(ch) || (ch >= '0' && ch <= '9');
    if (index >= value.length || !isNameStart(value[index])) {
      cursor = start + 2;
      continue;
    }
    while (index < value.length && isNameChar(value[index])) index += 1;
    const name = value.slice(nameStart, index);
    if (value[index] === '}') {
      found.push({ name, start, end: index + 1 });
      cursor = index + 1;
      continue;
    }
    if (value[index] === ':' && value[index + 1] === '-') {
      const close = value.indexOf('}', index + 2);
      if (close === -1) break;
      found.push({
        name, fallback: value.slice(index + 2, close),
        start, end: close + 1,
      });
      cursor = close + 1;
      continue;
    }
    cursor = start + 2;
  }
  return found;
}

/** Names of ${VAR} / ${VAR:-default} placeholders in a value. */
export function connectorEnvPlaceholders(value: string): string[] {
  return scanPlaceholders(value).map((placeholder) => placeholder.name);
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
  const placeholders = scanPlaceholders(value);
  if (placeholders.length === 0) return value;
  let result = '';
  let cursor = 0;
  for (const placeholder of placeholders) {
    result += value.slice(cursor, placeholder.start);
    result += isConnectorEnvName(placeholder.name)
      ? (lookup(placeholder.name) ?? placeholder.fallback ?? '')
      : (placeholder.fallback ?? '');
    cursor = placeholder.end;
  }
  return result + value.slice(cursor);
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
