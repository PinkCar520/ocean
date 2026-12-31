import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * Guard for administrator-configured outbound endpoints (provider
 * Base URLs, remote connector URLs). Local and LAN endpoints are
 * legitimate configuration (a local model server, an intranet
 * connector), so private ranges are not blocked; cloud instance
 * metadata endpoints are never a legitimate provider or
 * connector, and reaching one with stored credentials attached
 * would exfiltrate instance credentials, so they are refused at
 * validation time and again at fetch time (stored rows and
 * environment defaults bypass validation).
 */

const METADATA_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  'fd00:ec2::254',
  'metadata.google.internal',
  'metadata.goog',
]);

export function isMetadataHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return METADATA_HOSTS.has(host);
}

/** Throws when the URL is not a fetchable configured endpoint. */
export function assertOutboundUrlAllowed(raw: string): URL {
  const url = new URL(raw);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Endpoint URL must use http or https.');
  }
  if (url.username || url.password) {
    throw new Error('Endpoint URL must not embed credentials.');
  }
  if (isMetadataHost(url.hostname)) {
    throw new Error('Endpoint URL must not target a metadata service.');
  }
  return url;
}

/** IPv4 ranges that are never a configured endpoint target. */
function ipv4Class(address: string): 'blocked' | 'private' | 'public' {
  const parts = address.split('.').map(Number);
  const [a, b] = parts;
  if (a === 169 && b === 254) return 'blocked'; // link-local, metadata
  if (a === 0 || a >= 224) return 'blocked'; // unspecified, multicast, reserved
  if (a === 100 && b >= 64 && b <= 127) return 'blocked'; // CGNAT metadata range
  if (
    a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
  ) return 'private';
  return 'public';
}

function ipClass(address: string): 'blocked' | 'private' | 'public' {
  if (isIP(address) === 4) return ipv4Class(address);
  const lower = address.toLowerCase();
  if (lower.startsWith('fe8') || lower.startsWith('fe9')
    || lower.startsWith('fea') || lower.startsWith('feb')
    || lower === '::' || lower.startsWith('ff')) return 'blocked';
  if (lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd')) {
    return 'private';
  }
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped) return ipv4Class(mapped[1]);
  return 'public';
}

/** Literal loopback/private endpoint an administrator pointed at
 *  explicitly (local or LAN model server). */
export function isLiteralLocalEndpoint(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host.endsWith('.localhost')
    || (isIP(host) !== 0 && ipClass(host) === 'private');
}

/**
 * Fetch-time guard with DNS resolution. A literal loopback or
 * private address (or `localhost`) is an administrator explicitly
 * pointing at a local/LAN endpoint and stays allowed; a public
 * hostname that resolves into private or blocked space is DNS
 * rebinding and is refused. Metadata and link-local targets are
 * refused in every form.
 */
export async function assertOutboundUrlResolvesAllowed(
  raw: string,
): Promise<URL> {
  const url = assertOutboundUrlAllowed(raw);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return url;
  if (isIP(host)) {
    if (ipClass(host) === 'blocked') {
      throw new Error('Endpoint URL must not target a metadata service.');
    }
    return url;
  }
  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    // Unresolvable names fail at fetch with the transport's own
    // verdict; the guard only refuses names that do resolve into
    // non-public space.
    return url;
  }
  if (addresses.length === 0
    || addresses.some(({ address }) => ipClass(address) !== 'public')) {
    throw new Error(
      'Endpoint hostname resolves to a non-public address.');
  }
  return url;
}
