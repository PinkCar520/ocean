import { z } from 'zod';
import type { PrismaClient } from '@prisma/client';
import type { RAGService } from '../rag/rag.service';
import { TerminalToolError, Tool } from './tool.types';

export const ragSearchSchema = z.object({
  query: z.string().trim().min(1).max(2000).describe('搜索关键词或语义查询'),
  limit: z.number().int().min(1).max(20).default(5).describe('返回结果条数'),
});

/**
 * rag_search（18A）：知识库检索做成工具，云端 Worker 与本地回合
 * 同一形态。知识开关门控它进不进
 * 工具面（tool-groups），搜索开关只管 web 工具，语义分离。
 * 文档 owner 标识是 workId（上传口径），run ctx 是 dbId，先解析。
 */
export function createRagSearchTool(
  rag: Pick<RAGService, 'searchSimilarity'>,
  prisma: Pick<PrismaClient, 'user'>,
): Tool {
  return {
    name: 'rag_search',
    description:
      '在 Ocean 知识库中搜索相关文档与长期记忆。适用于回答业务规则、系统使用说明、内部规范等问题；结果带标题与原文片段，记忆结果带引用标识，引用时注明来源。',
    effect: 'read',
    inputSchema: ragSearchSchema,
    async execute(input, ctx) {
      if (!ctx?.userId) throw new TerminalToolError('rag_search requires run context');
      const args = ragSearchSchema.parse(input);
      const user = await prisma.user.findUnique({
        where: { id: ctx.userId },
        select: { workId: true },
      });
      if (!user?.workId) throw new TerminalToolError('rag_search: unknown run owner');
      // No stamped domain / memory off => documents only. The
      // memory branch never defaults a domain and never bypasses
      // the turn's memory switches.
      const results = await rag.searchSimilarity(args.query, args.limit, user.workId, {
        memoryDomain: ctx.memoryDomain,
        memoryEnabled: ctx.memoryEnabled,
      });
      return {
        status: 'Success',
        results: results.map((r: any) => ({
          title: r.title,
          content: r.content,
          score: r.rrf_score ?? r.distance,
          ...(r.source === 'memory'
            ? { source: 'memory', memoryId: r.memoryId, citation: r.citation }
            : {}),
        })),
      };
    },
  };
}
