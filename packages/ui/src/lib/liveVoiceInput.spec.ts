import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLiveTranscriptSession, encodePcm16 } from './liveVoiceInput';
class FakeSocket extends EventTarget {
  readyState = 1; bufferedAmount = 0;
  sent: Array<{ audio_base_64: string; commit: boolean }> = [];
  close = vi.fn(() => { this.readyState = 3; this.dispatchEvent(new Event('close')); });
  send(value: string) { this.sent.push(JSON.parse(value)); }
  message(value: unknown) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) })); }
  ready() { this.message({ message_type: 'session_started', config: { model_id: 'scribe_v3_live', audio_format: 'pcm_16000' } }); }
}
function fixture() {
  const socket = new FakeSocket(), owner = new AbortController();
  const callbacks = { onReady: vi.fn(), onPartial: vi.fn(), onFinalizing: vi.fn(), onFinal: vi.fn(), onError: vi.fn(), onLevel: vi.fn() };
  const session = createLiveTranscriptSession(socket as unknown as WebSocket, owner.signal, callbacks);
  return { socket, owner, callbacks, session };
}
describe('live microphone transcript ownership', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  it('serializes signed samples little-endian', () => {
    expect(Array.from(atob(encodePcm16(new Int16Array([-32768, 32767, 1]))), ch => ch.charCodeAt(0))).toEqual([0,128,255,127,1,0]);
  });
  it('waits for readiness, keeps interim separate and commits the final buffered frame once', () => {
    const { socket, callbacks, session } = fixture();
    session.push(new Int16Array(1600));
    expect(socket.sent).toHaveLength(0);
    socket.ready(); session.push(new Int16Array(1600).fill(1)); session.push(new Int16Array(1600).fill(2));
    socket.message({ message_type: 'partial_transcript', text: 'draft' });
    expect(callbacks.onPartial).toHaveBeenCalledWith('draft');
    expect(callbacks.onFinal).not.toHaveBeenCalled();
    session.finish(); session.finish();
    expect(socket.sent.map(chunk => chunk.commit)).toEqual([false,true]);
    socket.message({ message_type: 'committed_transcript', text: ' confirmed ' });
    socket.message({ message_type: 'committed_transcript', text: 'late' });
    expect(callbacks.onFinal).toHaveBeenCalledTimes(1);
    expect(callbacks.onFinal).toHaveBeenCalledWith('confirmed');
    expect(socket.close).toHaveBeenCalledTimes(1);
  });
  it('does not publish unconfirmed text after timeout or cancellation', () => {
    const f = fixture(); f.socket.ready(); f.session.push(new Int16Array(1600));
    f.socket.message({ message_type: 'partial_transcript', text: 'partial' });
    f.session.finish(); vi.advanceTimersByTime(5000);
    expect(f.callbacks.onError).toHaveBeenCalledTimes(1);
    expect(f.callbacks.onFinal).not.toHaveBeenCalled();
    const g = fixture(); g.owner.abort(); g.socket.ready();
    expect(g.callbacks.onReady).not.toHaveBeenCalled();
    expect(g.socket.sent).toEqual([]);
  });
});
