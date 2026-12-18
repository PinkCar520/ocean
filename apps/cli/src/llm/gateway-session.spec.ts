import { afterEach, describe, expect, it, vi } from 'vitest';
import { gatewayPrintSession } from './gateway-session.js';

const base = { gatewayUrl: 'http://gateway.test/', apiKey: 'key' };

function mockFetch(handler: (url: string, init?: RequestInit) => unknown) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => ({
    ok: true,
    status: 200,
    json: async () => handler(url, init),
  }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe('gatewayPrintSession workspace binding', () => {
  it('creates a session with workspaceId and no snapshot', async () => {
    const fetchMock = mockFetch(() => ({ data: { id: 's-new' } }));
    await expect(gatewayPrintSession({ ...base, workspaceId: 'ws-1' })).resolves.toBe('s-new');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body).toEqual({ channel: 'cli', workspaceId: 'ws-1' });
  });

  it('reuses the latest CLI session matched by workspaceId', async () => {
    const fetchMock = mockFetch(() => ({
      data: [
        { id: 's-other', channel: 'cli', workspaceId: 'ws-2' },
        { id: 's-web', channel: 'web', workspaceId: 'ws-1' },
        { id: 's-match', channel: 'cli', workspaceId: 'ws-1' },
      ],
    }));
    await expect(
      gatewayPrintSession({ ...base, continueSession: true, workspaceId: 'ws-1' }),
    ).resolves.toBe('s-match');
    // Unsynced CLI sessions are hidden from the unified list; the CLI
    // lookup explicitly opts in.
    expect(String(fetchMock.mock.calls[0][0])).toContain('includeCli=1');
  });

  it('matches unbound CLI sessions only when no workspace is requested', async () => {
    const fetchMock = mockFetch((_url, init) =>
      init?.method === 'POST'
        ? { data: { id: 's-created' } }
        : { data: [{ id: 's-bound', channel: 'cli', workspaceId: 'ws-1' }] },
    );
    await expect(gatewayPrintSession({ ...base, continueSession: true })).resolves.toBe('s-created');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
