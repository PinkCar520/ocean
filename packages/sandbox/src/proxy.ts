import * as http from 'node:http';
import * as net from 'node:net';
import { lookup } from 'node:dns/promises';

/** Domain matching for the sandbox network allowlist: exact hosts and
 * strict subdomain wildcards (`*.example.com` matches subdomains, not
 * the apex). Denied patterns always win. */
export function isDomainAllowed(host: string, allowed: readonly string[], denied: readonly string[]): boolean {
  const normalized = host.toLowerCase().replace(/\.$/, '');
  const matches = (pattern: string) => pattern.startsWith('*.')
    ? normalized.endsWith(pattern.slice(1)) && normalized !== pattern.slice(2)
    : normalized === pattern;
  if (denied.some(matches)) return false;
  return allowed.some(matches);
}

function isPrivateAddress(address: string): boolean {
  if (net.isIPv4(address)) {
    const [a, b] = address.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const lower = address.toLowerCase();
  return lower === '::1' || lower === '::' || lower.startsWith('fe8') ||
    lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb') ||
    lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('ff') ||
    lower.startsWith('::ffff:127.') || lower.startsWith('::ffff:10.') ||
    lower.startsWith('::ffff:192.168.');
}

/** Resolve a host and return a public address to connect to. Connecting
 * to the checked address (not re-resolving by name) avoids DNS rebinding
 * between the policy check and the connection. */
async function resolvePublic(host: string): Promise<{ address: string; family: number }> {
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) throw new Error('private address');
    return { address: host, family: net.isIP(host) };
  }
  const results = await lookup(host, { all: true, verbatim: true });
  const publicResult = results.find(result => !isPrivateAddress(result.address));
  if (!publicResult) throw new Error('no public address');
  return publicResult;
}

export interface SandboxProxy {
  port: number;
  close(): Promise<void>;
}

/** Host-side forward proxy enforcing the domain allowlist. The sandboxed
 * payload can only reach this proxy (Landlock TCP port restriction on
 * Linux, Seatbelt network rules on macOS) and receives it via the
 * conventional *_PROXY environment variables. Unknown or denied hosts
 * are refused; there is no interactive approval port. */
export async function startSandboxProxy(
  allowedDomains: readonly string[], deniedDomains: readonly string[],
): Promise<SandboxProxy> {
  const server = http.createServer((request, response) => {
    void (async () => {
      try {
        const url = new URL(request.url ?? '');
        if (url.protocol !== 'http:') throw new Error('only http proxying');
        const host = url.hostname;
        const port = url.port ? Number(url.port) : 80;
        if (!isDomainAllowed(host, allowedDomains, deniedDomains)) {
          response.writeHead(403).end('sandbox: domain not allowed');
          return;
        }
        const target = await resolvePublic(host);
        const upstream = http.request({
          host: target.address, family: target.family, port,
          path: url.pathname + url.search, method: request.method,
          headers: { ...request.headers, host: url.host },
        }, upstreamResponse => {
          response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
          upstreamResponse.pipe(response);
        });
        upstream.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end(); });
        request.pipe(upstream);
      } catch {
        if (!response.headersSent) response.writeHead(502);
        response.end();
      }
    })();
  });
  server.on('connect', (request, clientSocket, head) => {
    void (async () => {
      try {
        const [host, portText] = (request.url ?? '').split(':');
        const port = Number(portText);
        if (!host || !Number.isInteger(port) || port <= 0 || port > 65535 ||
            !isDomainAllowed(host, allowedDomains, deniedDomains)) {
          clientSocket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
          return;
        }
        const target = await resolvePublic(host);
        const upstream = net.connect({ host: target.address, family: target.family, port }, () => {
          clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (head.length) upstream.write(head);
          upstream.pipe(clientSocket);
          clientSocket.pipe(upstream);
        });
        upstream.on('error', () => clientSocket.destroy());
        clientSocket.on('error', () => upstream.destroy());
      } catch {
        clientSocket.destroy();
      }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Sandbox proxy failed to start');
  return {
    port: address.port,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}
