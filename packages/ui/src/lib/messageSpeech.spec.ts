import { describe, expect, it, vi } from 'vitest';
import { messageSpeechText, splitSpeechText, readMessageAloud } from './messageSpeech';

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
