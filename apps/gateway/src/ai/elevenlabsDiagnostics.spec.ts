import { speechErrorCode, speechHttpFailure } from './elevenlabsDiagnostics';

describe('redacted speech failure diagnostics', () => {
  it('uses modern and legacy known codes without exposing provider body', async () => {
    const error = await speechHttpFailure(new Response(JSON.stringify({
      detail: { code: 'voice_access_denied', message: 'private provider data' },
    }), { status: 403 }));
    expect(error.message).toBe('Speech provider failed.');
    expect(error.diagnostic).toBe('http_status_403:voice_access_denied');
    expect(JSON.stringify(error)).not.toContain('private provider data');
    expect(speechErrorCode({ detail: { status: 'quota_exceeded' } })).toBe('quota_exceeded');
  });
  it('discards unknown values and caps error body reads', async () => {
    expect(speechErrorCode({ error: 'secret-key' })).toBe('unknown');
    const error = await speechHttpFailure(new Response(JSON.stringify({ detail: { code: 'secret-key' } }), { status: 401 }));
    expect(error.diagnostic).toBe('http_status_401:unknown');
    const cancel = jest.fn();
    const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(8193)); }, cancel });
    expect((await speechHttpFailure(new Response(body, { status: 502 }))).diagnostic).toBe('http_status_502:unknown');
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
