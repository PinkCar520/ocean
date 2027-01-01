import { modelToolDefinitions, projectModelToolNames, hostModelToolInput } from './model-tool-names.js';
import { captureModelResponse, captureProviderContent } from '../observability/contentCapture.js';
import { observeApiResponse, observeFirstToken } from '../observability/logging.js';
import { streamText, type ModelMessage } from 'ai';
import { isNativeDeepSeek, isNativeAnthropic, anthropicMetadata, anthropicContinuation, providerMessages, modelStreamError, providerMessageIdentity } from './provider-continuation.js';
import { canRetryInitialRequest, withProviderRetry } from './providerRetry.js';
import { observeContentStream, type ContentStreamEvent, type ContentBlockKind } from './contentStream.js';
import { recordAgentUsage, assertModelResponseComplete, skillScopesAllowTool, type AgentModelPort, type AgentModelDecision } from '@ocean/core';

/** Streaming AI SDK adapter. No tool execute callbacks are exposed to the model. */
export function createAiSdkStreamingModelPort(options: {
  model: Parameters<typeof streamText>[0]['model'];
  systemPrompt: string;
  tools: Record<string, any>;
  /** Actual successful response usage and the normalized messages it saw. */
  onUsage?: (usage: unknown, messages: readonly ModelMessage[]) => void;
  onText?: (delta: string) => void;
  /** Reasoning deltas, kept off ContentStreamEvent so reasoning text never
   *  reaches general stream observers or their logs. */
  onReasoning?: (delta: string) => void;
  onStreamEvent?: (event: ContentStreamEvent) => void;
}): AgentModelPort<ModelMessage> {
  const { definitions, hostName, validateModelCall } = modelToolDefinitions(options.tools);
  return {
    async next(messages, signal, policy): Promise<AgentModelDecision> {
      const requestMessages = projectModelToolNames(providerMessages(options.model, messages));
      return withProviderRetry(async markContentStarted => {
      let responseId: string | undefined;
      let reportedUsage: Parameters<typeof observeApiResponse>[0]['usage'];
      let finishReason: Awaited<ReturnType<typeof streamText>['finishReason']> | undefined;
      const blocks = new Map<string, { kind: ContentBlockKind; text: string; ended: boolean; metadata?: { signature?: string; redactedData?: string } }>();
      const anthropic = isNativeAnthropic(options.model);
      const rememberMetadata = (id: string, metadata: unknown) => {
        if (!anthropic) return;
        const block = blocks.get('thinking:' + id);
        if (block) block.metadata = { ...block.metadata, ...anthropicMetadata(metadata) };
      };
      const emit = (event: ContentStreamEvent) => observeContentStream(options.onStreamEvent, event);
      const key = (kind: ContentBlockKind, id: string) => kind + ':' + id;
      const start = (kind: ContentBlockKind, id: string, toolName?: string) => {
        markContentStarted();
        const k = key(kind, id);
        if (blocks.has(k)) throw new Error('Duplicate provider content block');
        blocks.set(k, { kind, text: '', ended: false });
        emit({ type: 'block-start', id: k, kind, ...(toolName && { toolName }) });
      };
      const delta = (kind: ContentBlockKind, id: string, value: string) => {
        const k = key(kind, id);
        const block = blocks.get(k);
        if (!block || block.ended) throw new Error('Provider content delta outside an open block');
        // Tool arguments are parsed by the SDK, not independently reconstructed here.
        if (value.length > 0) observeFirstToken();
        // Capture the decoded response once at settlement rather than every token.
        if (kind !== 'tool-input') block.text += value;
        emit({ type: 'block-delta', id: k, kind, length: value.length, ...(kind === 'text' && { text: value }) });
        if (kind === 'text') { try { options.onText?.(value); } catch { /* observer only */ } }
        if (kind === 'thinking') { try { options.onReasoning?.(value); } catch { /* observer only */ } }
      };
      const stop = (kind: ContentBlockKind, id: string) => {
        const k = key(kind, id);
        const block = blocks.get(k);
        if (!block || block.ended) throw new Error('Provider content block ended without an open block');
        block.ended = true;
        emit({ type: 'block-stop', id: k, kind });
      };
      emit({ type: 'request-start' });
      let failure: unknown;
      const deepseek = isNativeDeepSeek(options.model);
      const captureError = (error: unknown) => { failure ??= error; };
      const result = streamText({
        model: options.model,
        system: options.systemPrompt,
        messages: requestMessages,
        tools: definitions,
        // Keep definitions for historical tool results and response validation;
        // activeTools narrows only the current provider request. [] means none.
        activeTools: policy?.skillToolScopes.some(scope => scope !== null)
          ? Object.keys(definitions).filter(name => skillScopesAllowTool(hostName(name), policy.skillToolScopes))
          : undefined,
        abortSignal: signal,
        maxRetries: 0,
        onError: ({ error }) => captureError(error),

      });
      // Drain the provider stream before reading its final tool calls.
      let calls: Awaited<typeof result.toolCalls>;
      let capturedResponse = false;
      const visibleText = () => [...blocks.values()].filter(block => block.kind === 'text').map(block => block.text).join('');
      try {
        for await (const part of result.fullStream) {
          signal?.throwIfAborted();
          switch (part.type) {
            case 'text-start': start('text', part.id); break;
            case 'text-delta': delta('text', part.id, part.text); break;
            case 'text-end': stop('text', part.id); break;
            case 'reasoning-start': start('thinking', part.id); rememberMetadata(part.id, part.providerMetadata); break;
            case 'reasoning-delta': delta('thinking', part.id, part.text); rememberMetadata(part.id, part.providerMetadata); break;
            case 'reasoning-end': rememberMetadata(part.id, part.providerMetadata); stop('thinking', part.id); break;
            case 'tool-input-start': start('tool-input', part.id, part.toolName); break;
            case 'tool-input-delta': delta('tool-input', part.id, part.delta); break;
            case 'tool-input-end': stop('tool-input', part.id); break;
            case 'finish-step': responseId = part.response.id; reportedUsage = part.usage; break;
            case 'tool-call': markContentStarted(); break;
            case 'error': captureError(part.error); break;
            case 'abort': throw new Error('Model stream aborted');
          }
          if (failure !== undefined) throw modelStreamError(failure);
        }
        signal?.throwIfAborted();
        if (failure !== undefined) throw modelStreamError(failure);
        calls = await result.toolCalls;
        finishReason = await result.finishReason;
        captureModelResponse(visibleText(), calls);
        capturedResponse = true;
        observeApiResponse({ modelId: (options.model as { modelId?: string })?.modelId, usage: reportedUsage, finishReason, toolCount: calls.length });
        assertModelResponseComplete(finishReason, calls.length);
        if ([...blocks.values()].some(block => !block.ended)) throw new Error('Model response incomplete: unfinished content block');
      } catch (error) {
        // An interrupted stream must not masquerade as a complete response.
        // Do not serialize the provider error or hidden reasoning.
        captureProviderContent('response.incomplete', { text: capturedResponse ? undefined : visibleText(), aggregatedResponseCaptured: capturedResponse });
        signal?.throwIfAborted();
        if (failure !== undefined) throw modelStreamError(failure);
        throw error;
      }
      const text = visibleText();
      const reasoning = [...blocks.values()].filter(block => block.kind === 'thinking').map(block => block.text).join('');
      recordAgentUsage(reportedUsage);
      if (!policy?.skillToolScopes.some(scope => scope !== null))
        options.onUsage?.(reportedUsage, requestMessages);
      observeApiResponse({ modelId: (options.model as { modelId?: string })?.modelId, usage: reportedUsage, finishReason, textLength: text.length, thinkingLength: reasoning.length, toolCount: calls.length });
      emit({ type: 'request-end', ...(typeof reportedUsage?.outputTokens === 'number' && { outputTokens: reportedUsage.outputTokens }) });
      const continuation = {
        ...providerMessageIdentity(responseId),
        ...(deepseek && reasoning ? { deepseekReasoning: reasoning } : {}),
        ...anthropicContinuation(options.model, [...blocks.values()].filter(block => block.kind !== 'tool-input').map(block => ({
          type: block.kind === 'thinking' ? 'reasoning' : 'text', text: block.text,
          providerMetadata: { anthropic: block.metadata },
        }))),
      };
      if (calls.length) {
        for (const call of calls) validateModelCall(call.toolName, call.input);
        return {
          kind: 'tools',
          ...continuation,
          text,
          calls: calls.map(call => ({ id: call.toolCallId, name: hostName(call.toolName), input: hostName(call.toolName) === 'file_read' ? hostModelToolInput(call.toolName, call.input) : call.input })),
        };
      }
      return { kind: 'complete', text, ...continuation };
      }, canRetryInitialRequest(messages), signal, { messageCount: requestMessages.length, streaming: true });
    },
  };
}
