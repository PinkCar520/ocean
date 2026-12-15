import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestOAuthCredentials } from './interactiveAuth.js';

const servers: Server[] = [];
const controllers: AbortController[] = [];
const controller = () => {
  const c = new AbortController(); controllers.push(c); return c;
};
async function gateway(handler: import('node:http').RequestListener) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject); server.listen(0, '127.0.0.1', resolve);
  });
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
}
function callback(url: string, state?: string) {
  const query = new URL(url).searchParams;
  const target = new URL(query.get('redirect_uri')!);
  target.searchParams.set('state', state ?? query.get('state')!);
  target.searchParams.set('code', 'fixture-code');
  return target.href;
}
afterEach(async () => {
  controllers.splice(0).forEach(c => c.abort());
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    server.close(() => resolve()); server.closeAllConnections();
  })));
  vi.unstubAllEnvs();
});

describe('interactive OAuth cancellation', () => {
  it('closes the callback listener on cancellation and cannot exchange a late code', async () => {
    const exchange = vi.fn();
    const base = await gateway((req, res) => { exchange(); res.writeHead(500).end(); });
    vi.stubEnv('OCEAN_WEB_URL', base);
    const c = controller();
    let authorization = '';
    const request = requestOAuthCredentials(base, false, c.signal, (_, url) => { if (url) authorization = url; });
    const rejected = expect(request).rejects.toThrow('Login interrupted');
    await vi.waitFor(() => expect(authorization).not.toBe(''));
    const target = callback(authorization);
    expect((await fetch(callback(authorization, 'wrong'))).status).toBe(400);
    c.abort();
    await rejected;
    await expect(fetch(target)).rejects.toThrow();
    expect(exchange).not.toHaveBeenCalled();
  });

  it('cancels an in-flight token exchange instead of returning credentials', async () => {
    const exchange = vi.fn();
    const base = await gateway((req, res) => {
      req.resume(); exchange();
      // Deliberately leave the response pending until cancellation.
      req.on('error', () => {});
      res.on('error', () => {});
    });
    vi.stubEnv('OCEAN_WEB_URL', base);
    const c = controller();
    let authorization = '';
    const request = requestOAuthCredentials(base, false, c.signal, (_, url) => { if (url) authorization = url; });
    const rejected = expect(request).rejects.toThrow();
    await vi.waitFor(() => expect(authorization).not.toBe(''));
    expect((await fetch(callback(authorization))).status).toBe(200);
    await vi.waitFor(() => expect(exchange).toHaveBeenCalledTimes(1));
    c.abort();
    await rejected;
  });

  it('preserves the existing PKCE code exchange on successful login', async () => {
    let body: Record<string, unknown> = {};
    const base = await gateway(async (req, res) => {
      let raw = '';
      for await (const chunk of req) raw += chunk.toString();
      body = JSON.parse(raw);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ key: 'fixture-key', workId: 'fixture-user' }));
    });
    vi.stubEnv('OCEAN_WEB_URL', base);
    const c = controller();
    let authorization = '';
    const request = requestOAuthCredentials(base, false, c.signal, (_, url) => { if (url) authorization = url; });
    await vi.waitFor(() => expect(authorization).not.toBe(''));
    const query = new URL(authorization).searchParams;
    expect(query.get('code_challenge_method')).toBe('S256');
    expect((await fetch(callback(authorization))).status).toBe(200);
    await expect(request).resolves.toEqual({ apiKey: 'fixture-key', userId: 'fixture-user' });
    expect(body).toMatchObject({ code: 'fixture-code', redirect_uri: query.get('redirect_uri'), code_verifier: expect.any(String) });
    expect(body.code_verifier).not.toBe(query.get('code_challenge'));
  });
});
