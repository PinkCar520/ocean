/** Provider-neutral speech execution contract. A host owns configuration,
 * authorization, quotas, lifecycle and transport; provider keys never enter this port.
 * Audio and final text are outputs, not Agent tool permission receipts. */
export interface SpeechAudioInput {
  bytes: Uint8Array<ArrayBuffer>;
  filename: string;
  mediaType: string;
}

/** A source is owned by the speech turn; it must stop on abort. */
export type SpeechTextSource = (signal: AbortSignal) => AsyncIterable<string>;

export interface SpeechProviderPort {
  transcribe(audio: SpeechAudioInput, signal: AbortSignal): Promise<string>;
  /** Bounded 16 kHz mono PCM16 LE. Not a microphone session. */
  transcribePcm(pcm: Uint8Array, signal: AbortSignal): Promise<string>;
  synthesize(text: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array>>;
  synthesizeRealtime(text: string | SpeechTextSource, signal: AbortSignal): ReadableStream<Uint8Array>;
}
