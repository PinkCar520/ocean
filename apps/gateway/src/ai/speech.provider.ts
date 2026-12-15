import type { SpeechProviderPort } from '@ocean/core';
import { transcribeSpeech, synthesizeSpeech } from './elevenlabsSpeech';
import { transcribeRealtimeSpeech } from './elevenlabsRealtimeSpeech';
import { synthesizeRealtimeSpeech } from './elevenlabsDialogue';

/** Gateway composition root for the existing cloud speech adapter.
 * Direct provider token issuance stays outside this port: it is authorization,
 * not a speech operation, and remains guarded by the existing controller. */
export const speechProvider: SpeechProviderPort = {
  transcribe: transcribeSpeech,
  transcribePcm: transcribeRealtimeSpeech,
  synthesize: synthesizeSpeech,
  synthesizeRealtime: synthesizeRealtimeSpeech,
};
