import { afterEach, describe, expect, it, vi } from 'vitest';
import { messageSpeechText, splitSpeechText, readMessageAloud, playSpeechBlob } from './messageSpeech';

describe('message read aloud', () => {
  it('reads visible assistant text only and keeps Unicode boundaries', () => {
    expect(messageSpeechText({ role: 'assistant', content: 'private fallback', parts: [
      { type: 'reasoning', text: 'hidden' }, { type: 'text', text: 'hello' },
      { type: 'tool-output', text: 'secret' }, { type: 'text', text: 'world' },
    ] })).toBe('hello\nworld');
    expect(messageSpeechText({ role: 'user', content: 'private' })).toBe('');
    const text = 'x'.repeat(1999) + '🙂' + '你好'.repeat(100);
    const parts = splitSpeechText(text);
    expect(parts.join('')).toBe(text);
    expect(parts[0]).toBe('x'.repeat(1999));
    expect(parts.every(part => part.length <= 2000)).toBe(true);
  });
  it('uses the authenticated transport and plays each complete response in order', async () => {
    const fetcher = vi.fn(async () => new Response(new Uint8Array([1,2,3]), { headers: { 'Content-Type': 'audio/mpeg' } }));
    const play = vi.fn(async () => {});
    const owner = new AbortController();
    await readMessageAloud('x'.repeat(2001), fetcher, owner.signal, play);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenNthCalledWith(1, '/api/chat/audio/synthesize', expect.objectContaining({ body: JSON.stringify({ text: 'x'.repeat(2000) }) }));
    expect(fetcher).toHaveBeenNthCalledWith(2, '/api/chat/audio/synthesize', expect.objectContaining({ body: JSON.stringify({ text: 'x' }) }));
    expect(play).toHaveBeenCalledTimes(2);
    expect(play).toHaveBeenCalledWith(expect.any(Blob), owner.signal);
  });
  it('does not play an error response or retry the paid request', async () => {
    const fetcher = vi.fn(async () => new Response('error', { status: 502 }));
    const play = vi.fn(async () => {});
    await expect(readMessageAloud('hello', fetcher, new AbortController().signal, play)).rejects.toThrow('Speech synthesis failed');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(play).not.toHaveBeenCalled();
  });
  it('cancellation stops the following clip, even when the previous player resolves late', async () => {
    const owner = new AbortController();
    const fetcher = vi.fn(async () => new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'audio/mpeg' } }));
    const play = vi.fn(async () => { owner.abort(); });
    await expect(readMessageAloud('x'.repeat(2001), fetcher, owner.signal, play)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledTimes(1);
  });
});


describe('speech player resource ownership', () => {
  class FakeAudio extends EventTarget {
    src = '';
    pause = vi.fn();
    removeAttribute = vi.fn();
    load = vi.fn();
    play = vi.fn(async () => {});
  }
  function fixture() {
    vi.useFakeTimers();
    const audio = new FakeAudio();
    vi.stubGlobal('Audio', class { constructor() { return audio; } });
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:ocean-speech');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    return { audio, create, revoke, owner: new AbortController() };
  }
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });
  it('times out stalled playback and releases audio and URL exactly once', async () => {
    const f = fixture();
    const result = playSpeechBlob(new Blob([new Uint8Array([1])]), f.owner.signal);
    const assertion = expect(result).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(180000);
    await assertion;
    f.audio.dispatchEvent(new Event('ended'));
    f.owner.abort();
    expect(f.audio.pause).toHaveBeenCalledTimes(1);
    expect(f.revoke).toHaveBeenCalledTimes(1);
    expect(f.revoke).toHaveBeenCalledWith('blob:ocean-speech');
    expect(vi.getTimerCount()).toBe(0);
  });
  it('settles cancellation even when browser audio teardown throws', async () => {
    const f = fixture();
    f.audio.pause.mockImplementation(() => { throw new Error('host teardown failure'); });
    const result = playSpeechBlob(new Blob([new Uint8Array([1])]), f.owner.signal);
    const assertion = expect(result).rejects.toThrow('cancelled');
    f.owner.abort();
    await assertion;
    expect(f.revoke).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('clears the watchdog on successful playback completion', async () => {
    const f = fixture();
    const result = playSpeechBlob(new Blob([new Uint8Array([1])]), f.owner.signal);
    f.audio.dispatchEvent(new Event('ended'));
    await result;
    expect(f.revoke).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
