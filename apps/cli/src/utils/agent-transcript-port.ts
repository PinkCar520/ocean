import type { ModelMessage } from 'ai';
import type { AgentTranscriptPort } from '@ocean/core';
import type { SessionStore } from './session-store.js';

/** Adapts the existing local session transcript to the portable Agent Core. */
export class SessionTranscriptPort implements AgentTranscriptPort<ModelMessage> {
  constructor(private readonly sessions: SessionStore, private readonly workspace: string) {}

  commitStopFeedback = async (sessionId: string, runId: string, previous: readonly ModelMessage[],
    messages: readonly ModelMessage[], runtimeRevision: number): Promise<void> => {
    await this.sessions.appendMessages(sessionId, this.workspace, previous.length, messages, undefined, {
      runId, runtimeRevision, previous,
    });
  };

  /** Used only by production turns that own a durable Session reservation. */
  commitFinal = async (sessionId: string, runId: string, previous: readonly ModelMessage[],
    messages: readonly ModelMessage[], checks: readonly string[], runtimeRevision: number): Promise<void> => {
    await this.sessions.appendMessages(sessionId, this.workspace, previous.length, messages, {
      runId, runtimeRevision, previous, checks,
    });
  };

  async load(sessionId: string): Promise<readonly ModelMessage[]> {
    const session = await this.sessions.loadPersisted(sessionId, this.workspace);
    return structuredClone(session.messages);
  }

  async append(sessionId: string, expectedLength: number, messages: readonly ModelMessage[]): Promise<void> {
    await this.sessions.appendMessages(sessionId, this.workspace, expectedLength, messages);
  }
}
