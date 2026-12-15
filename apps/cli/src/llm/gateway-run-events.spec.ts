import { afterEach, describe, expect, it, vi } from 'vitest';
import { streamOceanRunEvents } from './gateway-run-events.js';

const options = { gatewayUrl: 'https://gateway.example', apiKey: 'test', runId: 'run_1' };

afterEach(() => vi.unstubAllGlobals());

describe('Gateway Run event stream resource boundaries', () => {
  it('rejects an oversized complete frame before parsing or ignoring it', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('event: ignored\ndata: ' + 'x'.repeat(8 * 1024 * 1024) + '\n\nevent: done\n\n'));
      },
      cancel,
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body)));
    await expect(streamOceanRunEvents(options).next()).rejects.toThrow('Gateway event exceeded the stream limit.');
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
  });

  it('releases a rejected HTTP response without hiding its status', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { status: 403 })));
    await expect(streamOceanRunEvents(options).next()).rejects.toThrow('HTTP 403');
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('still accepts an ordinary done frame', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('event: done\n\n')));
    await expect(streamOceanRunEvents(options).next()).resolves.toEqual({ done: true, value: undefined });
  });
});
