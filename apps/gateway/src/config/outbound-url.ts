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
