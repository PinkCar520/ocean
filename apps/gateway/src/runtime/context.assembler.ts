import { Injectable } from '@nestjs/common';
import { convertToModelMessages } from 'ai';

export type AssembledMessage = {
  role: string;
  content: string;
  parts?: any[];
  experimental_attachments?: any[];
} & Record<string, any>;

/**
 * ContextAssembler —— 消息上下文装配器（Agent Runtime 第 3/6 模块）。
 * 从原 SkillOrchestrator 拆分：把客户端消息归一化为 AI SDK 兼容形态、
 * 并转换为模型消息。知识检索是 rag_search 工具（18A），不在此注入。
 * 只做上下文处理，不涉及模型执行。
 */
@Injectable()
export class ContextAssembler {

  /** 归一化消息：确保每条消息都有 parts（AI SDK 要求）。 */
  sanitizeMessages(messages: any[]): AssembledMessage[] {
    return (messages || []).map((m) => {
      if (!m) return { role: 'user', content: '', parts: [] };
      let parts = m.parts;
      if (!parts && typeof m.content === 'string') {
        parts = [{ type: 'text', text: m.content }];
      }
      return { ...m, parts: parts || [] };
    });
  }

  /** 转换为 AI SDK 模型消息（convertToModelMessages 为 async）。 */
  toModelMessages(messages: AssembledMessage[]) {
    return convertToModelMessages(messages as any);
  }
}
