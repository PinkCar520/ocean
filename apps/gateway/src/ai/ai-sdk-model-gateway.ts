import { createToolAliases } from './tool-aliases';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APICallError, asSchema, streamText, type FlexibleSchema } from 'ai';
import { assertModelResponseComplete, countTextTokens } from '@ocean/core';
import {
  createChatModel,
  createChatProviderOptions,
} from './model.factory';
import { ModelRequestRejectedError } from './model-gateway';
import type {
  ModelGateway,
  ModelGenerateRequest,
  ModelGenerateResult,
  ModelMessage,
  ModelToolCall,
} from './model-gateway';

/** 把与实现无关的 ModelMessage 转换为 ai-sdk v7 ModelMessage 格式。
 * v7 的 ModelMessage：assistant.content 为字符串或 parts 数组（含
 * tool-call part）；tool 消息 content 必须为 tool-result part 数组，
 * 且带 toolName + output({type,value})。不可用顶层 toolCalls/字符串 content。 */
export function toUiMessage(message: ModelMessage) {
  switch (message.role) {
    case 'user':
      return { role: 'user' as const, content: message.text };
    case 'assistant': {
      const parts: unknown[] = [];
      if (message.reasoning) parts.push({ type: 'reasoning', text: message.reasoning });
      if (message.text) parts.push({ type: 'text', text: message.text });
      for (const tc of message.toolCalls ?? []) {
        parts.push({
          type: 'tool-call',
          toolCallId: tc.id,
          toolName: tc.name,
          input: tc.input,
        });
      }
      return { role: 'assistant' as const, content: parts };
    }
    case 'tool':
      const value = message.result as any;
      const isNotebook = value?.kind === 'notebook' && Array.isArray(value.parts);
      const isImage = value?.kind === 'image' && ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(value.mediaType) && typeof value.base64 === 'string';
      const notebookParts = isNotebook ? value.parts.map((part: any) => {
        if (part?.type === 'text' && typeof part.text === 'string') return { type: 'text', text: part.text };
        if (part?.type === 'image' && ['image/png', 'image/jpeg'].includes(part.mediaType) && typeof part.base64 === 'string') {
          return { type: 'file', mediaType: part.mediaType, data: { type: 'data', data: part.base64 } };
        }
        return { type: 'text', text: '[Unsupported notebook output]' };
      }) : [];
      return {
        role: 'tool' as const,
        content: [
          {
            type: 'tool-result',
            toolCallId: message.toolCallId,
            toolName: message.toolName,
            output: isImage
              ? { type: 'content', value: [{ type: 'text', text: `Image: ${value.path}` }, { type: 'file', mediaType: value.mediaType, data: { type: 'data', data: value.base64 } }] }
              : isNotebook
              ? notebookParts.length ? { type: 'content', value: notebookParts } : { type: 'text', value: 'Notebook contains no cells.' }
              : { type: 'json', value: message.result ?? null },
          },
        ],
      };
  }
}

/** 真实网关：经 ai-sdk 调用已配置的 provider（DeepSeek/Anthropic/Gemini/百炼…）。 */
@Injectable()
export class AiSdkModelGateway implements ModelGateway {
  constructor(private readonly config: ConfigService) {}

  async generate(req: ModelGenerateRequest): Promise<ModelGenerateResult> {
    const { messages, modelId, tools, onDelta } = req;

    const names = (tools ?? []).map(tool => tool.name);
    for (const message of messages) {
      if (message.role === 'assistant') names.push(...(message.toolCalls ?? []).map(call => call.name));
      if (message.role === 'tool') names.push(message.toolName);
    }
    const aliases = createToolAliases(names);
    const mappedMessages = messages.map(message => {
      if (message.role === 'assistant') return { ...message, toolCalls: message.toolCalls?.map(call => ({ ...call, name: aliases.forward.get(call.name)! })) };
      if (message.role === 'tool') return { ...message, toolName: aliases.forward.get(message.toolName)! };
      return message;
    });

    const sdkMessages = mappedMessages.map(toUiMessage);
    let rejection: ModelRequestRejectedError | undefined;
    const options: Record<string, unknown> = {
      onError: ({ error }: { error: unknown }) => {
        // The SDK reports the typed HTTP response here; its text stream may
        // only throw a generic NoOutputGeneratedError to the caller.
        if (APICallError.isInstance(error) && error.statusCode === 400 && error.isRetryable === false) {
          rejection ??= new ModelRequestRejectedError(error);
        } else {
          console.error(error);
        }
      },
      model: createChatModel(this.config, modelId),
      abortSignal: req.signal,
      maxOutputTokens: req.maxOutputTokens,
      messages: sdkMessages,
      ...(req.system !== undefined && { system: req.system }),
    };
    const providerOptions = createChatProviderOptions(this.config, modelId, req.reasoningEffort);
    if (providerOptions) options.providerOptions = providerOptions;
    if (tools && tools.length > 0) {
      const toolSet = Object.fromEntries(
        tools.map((tool) => [
          aliases.forward.get(tool.name)!,
          { description: tool.description, inputSchema: tool.inputSchema },
        ]),
      );
      options.tools = toolSet;
    }

    const result = streamText(options as Parameters<typeof streamText>[0]);

    // textStream 优先（保留流式增量）；thinking 模型（如 qwen3-max 系列）在
    // 工具回喂后可能只产出 reasoning 而无 content，此时 textStream 抛
    // "No output generated"——回退读取 reasoningStream 作为输出。
    let text = '';
    try {
      for await (const delta of result.textStream) {
        text += delta;
        if (onDelta) await onDelta(delta);
      }
    } catch (error) {
      if (rejection) throw rejection;
      if (providerOptions?.deepseek) throw error;
      let reasoning = '';
      try {
        reasoning = (await result.reasoningText) ?? '';
      } catch {
        /* reasoning 同样不可用时放弃 */
      }
      if (reasoning) {
        text = reasoning;
        if (onDelta) await onDelta(reasoning);
      } else {
        throw error;
      }
    }

    if (rejection) throw rejection;

    let toolCalls: ModelToolCall[] = [];
    try {
      toolCalls = (await result.toolCalls).map((tc) => ({
        id: tc.toolCallId,
        name: aliases.reverse.get(tc.toolName) ?? tc.toolName,
        input: (tc.input ?? {}) as Record<string, unknown>,
      }));
    } catch (error) {
      // 若 textStream 已回退到 reasoning，toolCalls 解析失败时视为无工具调用
      if (!text) throw error;
    }

    assertModelResponseComplete(await result.finishReason, toolCalls.length);
    const reasoning = providerOptions?.deepseek ? await result.reasoningText : undefined;
    const reported = await result.totalUsage;
    const usage = reported ? Object.fromEntries(Object.entries({
      inputTokens: reported.inputTokens, outputTokens: reported.outputTokens, totalTokens: reported.totalTokens,
      cacheReadTokens: reported.inputTokenDetails?.cacheReadTokens, cacheWriteTokens: reported.inputTokenDetails?.cacheWriteTokens,
    }).filter(([, value]) => Number.isSafeInteger(value) && Number(value) >= 0)) : undefined;
    let contextBreakdown: ModelGenerateResult['contextBreakdown'];
    if (providerOptions?.deepseek) {
      try {
        const definitions = await Promise.all((tools ?? []).map(async (tool) => ({
          name: aliases.forward.get(tool.name),
          description: tool.description,
          parameters: await asSchema(tool.inputSchema as FlexibleSchema<unknown>).jsonSchema,
        })));
        contextBreakdown = {
          systemTokens: req.system ? countTextTokens(req.system) : 0,
          toolTokens: definitions.length ? countTextTokens(JSON.stringify(definitions)) : 0,
          messageTokens: countTextTokens(JSON.stringify(sdkMessages, function (key, value) {
            return key === 'data' && this?.type === 'data' ? undefined : value;
          })),
        };
      } catch {
        // An unavailable estimate must not affect the completed model call.
      }
    }
    return { text, toolCalls, ...(contextBreakdown && { contextBreakdown }), ...(reasoning ? { reasoning } : {}), ...(usage ? { usage } : {}) };
  }
}
