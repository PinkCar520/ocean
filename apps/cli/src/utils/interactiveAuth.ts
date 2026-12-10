import chalk from 'chalk';
import * as os from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolveApiKey, saveCredentials } from './auth.js';
import { runAuthMenu, type AuthCredentials } from '../ui/auth/AuthUI.js';
import { renderOAuthCallback } from '../ui/auth/oauthCallbackPage.js';

export async function ensureAuth(gatewayUrl: string, force = false, onCancel?: () => void): Promise<boolean> {
  const existing = await resolveApiKey();
  if (existing && !force) return true;
  const result = await runAuthMenu({
    authorize: (action, signal, status) => requestOAuthCredentials(gatewayUrl, action === 'browser', signal, status),
    save: saveCredentials,
  });
  if (result.action === 'cancel') { onCancel?.(); return false; }
  if (result.action === 'exit') return false;
  if (result.action === 'apiKey') console.log(chalk.green('✓ API Key saved.'));
  else console.log(chalk.green(result.userId ? 'Authentication successful. Logged in as ' + result.userId + '.' : 'Authentication successful.'));
  return true;
}

function authorizationUrl(gatewayUrl: string, redirectUri: string, state: string, verifier: string): string {
  const gateway = new URL(gatewayUrl);
  const isDefaultLocalGateway = gateway.protocol === 'http:' && gateway.port === '3000' &&
    ['localhost', '127.0.0.1'].includes(gateway.hostname);
  const webUrl = process.env.OCEAN_WEB_URL || (isDefaultLocalGateway ? 'http://127.0.0.1:8081' : gatewayUrl);
  const url = new URL('/api/auth/oauth/authorize', webUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('OCEAN_WEB_URL must be an HTTP or HTTPS address.');
  }
  url.search = new URLSearchParams({
    response_type: 'code',
    redirect_uri: redirectUri,
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();
  return url.href;
}

/** Obtain credentials without persisting them. Cancellation owns both the
 * callback listener and token exchange; the UI commits only a live attempt. */
export async function requestOAuthCredentials(
  gatewayUrl: string,
  openBrowser: boolean,
  signal: AbortSignal,
  status: (message: string, url?: string) => void,
): Promise<AuthCredentials> {
  signal.throwIfAborted();
  const callbackPath = '/callback';
  const state = randomBytes(16).toString('hex');
  const verifier = randomBytes(32).toString('base64url');
  let redirectUri = '';
  const code = await new Promise<string>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error, value?: string, destroy = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      server.close();
      if (destroy) server.closeAllConnections();
      if (error) reject(error);
      else resolve(value!);
    };
    const abort = () => finish(new Error('Login interrupted'), undefined, true);
    const server = createServer((req, res) => {
      const url = new URL(req.url!, redirectUri);
      if (url.pathname !== callbackPath || req.method !== 'GET') {
        res.writeHead(404).end(); return;
      }
      if (settled || signal.aborted || url.searchParams.get('state') !== state) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
        res.end(renderOAuthCallback(false, req.headers['accept-language'])); return;
      }
      const value = url.searchParams.get('code');
      res.writeHead(value ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
      res.end(renderOAuthCallback(!!value, req.headers['accept-language']));
      finish(value ? undefined : new Error('Authorization failed: missing code'), value ?? undefined);
    });
    const timer = setTimeout(() => finish(new Error('Login timed out after 5 minutes.'), undefined, true), 5 * 60 * 1000);
    signal.addEventListener('abort', abort, { once: true });
    server.on('error', error => finish(error, undefined, true));
    if (signal.aborted) { abort(); return; }
    server.listen({ port: 0, host: '127.0.0.1', signal }, () => {
      if (settled || signal.aborted) return;
      const { port } = server.address() as AddressInfo;
      redirectUri = 'http://127.0.0.1:' + port + callbackPath;
      void (async () => {
        const url = authorizationUrl(gatewayUrl, redirectUri, state, verifier);
        if (openBrowser) {
          status('Opening browser for authorization...');
          const open = await import('open');
          signal.throwIfAborted();
          await open.default(url);
          if (!settled && !signal.aborted) status('Waiting for authorization in browser...');
        } else if (!settled && !signal.aborted) status('Waiting for authorization in browser...', url);
      })().catch(error => finish(error instanceof Error ? error : new Error('Unable to open authorization page'), undefined, true));
    });
  });
  signal.throwIfAborted();
  status('Authorization code received. Exchanging for API Key...');
  const res = await fetch(gatewayUrl + '/api/auth/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, redirect_uri: redirectUri, code_verifier: verifier, name: 'CLI Login @ ' + os.hostname() }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  });
  const data = await res.json();
  signal.throwIfAborted();
  if (!res.ok || typeof data.key !== 'string' || !data.key) throw new Error('Failed to obtain API Key.');
  return { apiKey: data.key, userId: typeof data.workId === 'string' ? data.workId : undefined };
}
