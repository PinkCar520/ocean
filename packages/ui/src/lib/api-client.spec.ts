import { describe, expect, it, vi } from 'vitest';
import { createApiTransport } from './api-client';

describe('host API transport', () => {
  it('uses the same explicit identity and routing policy for JSON and streaming', async () => {
    const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
    const fetcher: typeof fetch = async (input, init) => {
      calls.push({ input, init });
      return Response.json({ ok: true });
    };
    const transport = createApiTransport({
      getToken: () => 'fixture-token',
      resolveInput: input => typeof input === 'string' ? 'https://gateway.example' + input : input,
      onUnauthorized: vi.fn(),
      fetch: fetcher,
    });
    const signal = new AbortController().signal;
    await expect(transport.api.post('/api/answer', { answer: 'Blue' }, { signal })).resolves.toEqual({ ok: true });
    await transport.fetch('/api/chat', { method: 'POST', headers: { 'X-Test': 'stream' }, signal });
    expect(calls.map(call => call.input)).toEqual(['https://gateway.example/api/answer', 'https://gateway.example/api/chat']);
    for (const call of calls) {
      expect(new Headers(call.init?.headers).get('Authorization')).toBe('Bearer fixture-token');
      expect(call.init?.signal).toBe(signal);
    }
    expect(new Headers(calls[0].init?.headers).get('Content-Type')).toBe('application/json');
    expect(calls[0].init?.body).toBe(JSON.stringify({ answer: 'Blue' }));
    expect(new Headers(calls[1].init?.headers).get('X-Test')).toBe('stream');
  });

  it('keeps web cookie requests same-origin and preserves multipart boundaries', async () => {
    const form = new FormData();
    form.append('name', 'fixture');
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({}));
    const transport = createApiTransport({ getToken: () => null, resolveInput: input => input, onUnauthorized: vi.fn(), fetch: fetcher });
    await transport.api.post('/api/upload', form);
    const [input, init] = fetcher.mock.calls[0];
    expect(input).toBe('/api/upload');
    expect(init?.credentials).toBe('same-origin');
    expect(new Headers(init?.headers).has('Authorization')).toBe(false);
    expect(new Headers(init?.headers).has('Content-Type')).toBe(false);
    expect(init?.body).toBe(form);
  });

  it('delegates unauthorized JSON responses to the injected host policy', async () => {
    const onUnauthorized = vi.fn();
    const transport = createApiTransport({
      getToken: () => null, resolveInput: input => input, onUnauthorized,
      fetch: async () => Response.json({ message: 'expired' }, { status: 401 }),
    });
    await expect(transport.api.get('/api/session')).rejects.toMatchObject({ status: 401, message: 'expired' });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });
  it('rejects a late 401 without expiring a replacement credential', async () => {
    let token = 'old';
    let finish!: (response: Response) => void;
    const onUnauthorized = vi.fn();
    const fetcher = vi.fn<typeof fetch>(() => new Promise<Response>(resolve => { finish = resolve; }));
    const transport = createApiTransport({ getToken: () => token, resolveInput: input => input, onUnauthorized, fetch: fetcher });
    const pending = transport.api.get('/api/session');
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('Authorization')).toBe('Bearer old');
    token = 'new';
    finish(Response.json({ message: 'expired' }, { status: 401 }));
    await expect(pending).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).not.toHaveBeenCalled();
    const current = transport.api.get('/api/session');
    finish(Response.json({ message: 'expired' }, { status: 401 }));
    await expect(current).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });
});
