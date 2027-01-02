import { Injectable, Inject, Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { embed, embedMany, generateText } from 'ai';
import { createOpenAI } from '@ai-sdk/openai';
import { PIIService } from './pii.service';
import { PERSISTED_EMBEDDING_DIMENSIONS, bindPersistedEmbeddingBatch, type BatchEmbeddingProviderPort } from '@ocean/core';
import * as fs from 'fs';
import { randomUUID } from 'crypto';
import {
  memoryCitation,
  memoryContentHash,
  memoryGloballyEnabled,
  searchMemories,
  type MemoryDomain,
} from '../life/memory-store';
import { visibleVisibilities } from '../life/memory-policy';
import { SpaceService } from '../space/space.service';
import { effectiveChatModelConfigs } from '../ai/provider-config.effective';

/** Cosine-distance ceiling for a memory vector hit (similarity
 * >= 0.35). Without a threshold the nearest memory always returns,
 * however unrelated, and pollutes retrieval with false recall. */
export const MEMORY_VECTOR_MAX_DISTANCE = 0.65;

@Injectable()
export class RAGService {
  private readonly logger = new Logger(RAGService.name);
  constructor(
    @Inject('PRISMA_CLIENT') private readonly prisma: PrismaClient,
    private readonly configService: ConfigService,
    private readonly piiService: PIIService,
  ) {}

  private getEmbeddingPort(): BatchEmbeddingProviderPort {
    const defaultBase = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
    // Interface-managed DashScope configuration counts here too,
    // not just the environment (settings-configuration spec §1).
    const dashscope = effectiveChatModelConfigs(this.configService).dashscope;
    const baseURL = (
      this.configService.get<string>('RAG_EMBEDDING_API_BASE')?.trim() ||
      dashscope.baseURL ||
      defaultBase
    ).replace(/\/+$/, '');
    // Only the canonical DashScope endpoint, or the endpoint the
    // DashScope configuration itself names, may reuse its key. A
    // different endpoint must have a separately configured key.
    const apiKey = this.configService.get<string>('RAG_EMBEDDING_API_KEY')?.trim() ||
      (baseURL === defaultBase || baseURL === dashscope.baseURL?.replace(/\/+$/, '')
        ? dashscope.apiKey?.trim()
        : undefined);
    // Do not silently change vector spaces for existing indexed data.
    const model = this.configService.get<string>('RAG_EMBEDDING_MODEL')?.trim();
    if (!model) throw new Error('RAG_EMBEDDING_MODEL must explicitly identify the index embedding model.');
    if (model === 'text-embedding-v3') throw new Error('text-embedding-v3 does not support the persisted 1536-dimensional index. Configure a compatible model and reindex before switching.');
    if (!apiKey) throw new Error('RAG embedding credentials are missing.');
    const sdkModel = createOpenAI({
      baseURL, apiKey,
      fetch: (input, init) => globalThis.fetch(input, { ...init, redirect: 'error' }),
    }).embedding(model);
    const options = {
      model: sdkModel,
      providerOptions: { openai: { dimensions: PERSISTED_EMBEDDING_DIMENSIONS } },
      maxRetries: 0,
    };
    return bindPersistedEmbeddingBatch(
      async (value, abortSignal) => (await embed({ ...options, value, abortSignal })).embedding,
      async (values, abortSignal) => (await embedMany({ ...options, values: [...values], abortSignal })).embeddings,
    );
  }

  // Missing credentials or an explicitly incompatible model disable only the
  // optional semantic enhancement. Never substitute an unknown vector space.
  private optionalEmbeddingPort(): BatchEmbeddingProviderPort | undefined {
    if (!this.configService.get<string>('RAG_EMBEDDING_MODEL')?.trim()) return undefined;
    try { return this.getEmbeddingPort(); }
    catch {
      this.logger.warn('RAG embedding configuration unavailable; using text retrieval.');
      return undefined;
    }
  }

  private dashscopeConfig() {
    return effectiveChatModelConfigs(this.configService).dashscope;
  }

  private getChatModel() {
    const dashscope = this.dashscopeConfig();
    return createOpenAI({
      baseURL: dashscope.baseURL,
      apiKey: dashscope.apiKey,
    }).chat(dashscope.model?.split(',')[0]?.trim() || 'qwen-plus');
  }

  /**
   * Create initial document record with processing status
   */
  async createDocumentRecord(data: {
    title: string;
    sourceUrl: string;
    projectId?: string;
    userId?: string;
  }) {
    return this.prisma.document.create({
      data: {
        ...data,
        status: 'processing',
        spaceId: 'work',
      },
    });
  }

  /**
   * Main entry point for background indexing
   */
  async startAsyncIndexing(documentId: string, filePath: string) {
    console.log(
      `[RAG Worker] Starting background task for document ${documentId}`,
    );

    try {
      if (!fs.existsSync(filePath)) {
        throw new Error(`File not found at path: ${filePath}`);
      }
      const rawContent = await fs.promises.readFile(filePath, 'utf-8');
      await this.indexDocumentInternal(documentId, rawContent);
      console.log(
        `[RAG Worker] Successfully finished background task for ${documentId}`,
      );
    } catch (err) {
      console.error(
        `[RAG Worker] Critical failure in background task for ${documentId}:`,
        err,
      );
      await this.prisma.document
        .update({
          where: { id: documentId },
          data: { status: 'failed' },
        })
        .catch((dbErr) =>
          console.error(
            '[RAG Worker] Double failure: could not update status',
            dbErr,
          ),
        );
    }
  }

  /**
   * Internal indexing logic using Prisma ORM
   */
  private async indexDocumentInternal(documentId: string, rawContent: string) {
    const doc = await this.prisma.document.findUnique({
      where: { id: documentId },
    });
    if (!doc) throw new Error('Document record not found');

    const title = doc.title;
    const embeddingPort = this.optionalEmbeddingPort();

    const content = this.piiService.mask(rawContent);
    const chunkSize = 800;
    const chunks: string[] = [];
    for (let i = 0; i < content.length; i += chunkSize) {
      chunks.push(content.slice(i, i + chunkSize));
    }

    const contextualChunks: string[] = [];
    const llmBatchSize = 5;
    // Plain indexing never invokes any cloud model. Contextual descriptions
    // remain an enhancement only when both providers are configured.
    if (!embeddingPort || !this.dashscopeConfig().apiKey?.trim()) {
      contextualChunks.push(...chunks);
    } else for (let i = 0; i < chunks.length; i += llmBatchSize) {
      const batch = chunks.slice(i, i + llmBatchSize);
      const batchResults = await Promise.all(
        batch.map(async (chunk) => {
          try {
            const { text: contextDescription } = await generateText({
              model: this.getChatModel(),
              abortSignal: AbortSignal.timeout(15_000),
              maxRetries: 0,
              system: `你是一个文档解析助手。请用 100 字以内的中文，为提供的文档片段写一个简短的“背景描述”。`,
              prompt: `整篇文档标题: ${title}\n\n当前分块内容:\n${chunk}\n\n请为这个分块提供背景描述：`,
            });
            return `[背景: ${contextDescription.trim()}]\n\n[原文: ${chunk}]`;
          } catch (err) {
            return chunk;
          }
        }),
      );
      contextualChunks.push(...batchResults);
    }

    const embeddingBatchSize = 10;
    let allEmbeddings: number[][] | undefined;
    if (embeddingPort) {
      try {
        const vectors: number[][] = [];
        for (let i = 0; i < contextualChunks.length; i += embeddingBatchSize) {
          const batch = contextualChunks.slice(i, i + embeddingBatchSize);
          vectors.push(...await embeddingPort.embedMany(batch, AbortSignal.timeout(30_000)));
        }
        allEmbeddings = vectors;
      } catch {
        // Never persist a partly valid batch or fabricate a vector. Keep the
        // source text searchable even when the optional provider is down.
        this.logger.warn('RAG embedding unavailable; indexing source text only.');
        contextualChunks.splice(0, contextualChunks.length, ...chunks);
      }
    }

    // Because 'embedding' is Unsupported("vector(1536)") in Prisma, it cannot be written using createMany.
    // We must use raw SQL to insert the native pgvector data.
    for (let i = 0; i < contextualChunks.length; i++) {
      const content = contextualChunks[i];
      const embeddingArray = allEmbeddings?.[i];
      const vectorStr = embeddingArray ? `[${embeddingArray.join(',')}]` : null;

      await this.prisma.$executeRawUnsafe(
        `INSERT INTO document_chunks (id, "documentId", content, index, embedding) VALUES ($1, $2, $3, $4, $5::vector)`,
        randomUUID(),
        documentId,
        content,
        i,
        vectorStr,
      );
    }

    await this.prisma.document.update({
      where: { id: documentId },
      data: { status: 'indexed' },
    });
  }

  async indexDocument(
    title: string,
    rawContent: string,
    projectId?: string,
    userId?: string,
  ) {
    const doc = await this.prisma.document.create({
      data: { title, userId, projectId, status: 'processing', spaceId: 'work' },
    });
    await this.indexDocumentInternal(doc.id, rawContent);
    return doc.id;
  }

  async searchSimilarity(
    query: string,
    limit: number = 5,
    userId?: string,
    options: { memoryDomain?: MemoryDomain; memoryEnabled?: boolean } = {},
  ) {
    const text = query.trim();
    // Retrieval must not discover another user's documents simply because an
    // embedding credential is missing. Match the upload/list owner identifier.
    if (!text || !userId?.trim() || userId === 'system') return [];
    const count = Number.isFinite(limit) ? Math.max(1, Math.min(50, Math.trunc(limit))) : 5;
    const port = this.optionalEmbeddingPort();
    let vectorStr: string | undefined;
    if (port) {
      try {
        const embedding = await port.embed(text, AbortSignal.timeout(30_000));
        vectorStr = `[${embedding.join(',')}]`;
      } catch {
        this.logger.warn('RAG embedding unavailable; using text retrieval.');
      }
    }
    let documentResults: any[];
    if (!vectorStr) {
      // Older chunks can have NULL tsv. Compute a simple tsvector without
      // rewriting existing rows; literal matching also supports CJK substrings.
      documentResults = await this.prisma.$queryRawUnsafe<any[]>(
        `
        SELECT dc.id, dc."documentId", dc.content, d.title,
          ts_rank_cd(COALESCE(dc.tsv, to_tsvector('simple', dc.content)), websearch_to_tsquery('simple', $1))
          + CASE WHEN strpos(lower(dc.content), lower($1)) > 0 THEN 1 ELSE 0 END AS rrf_score
        FROM document_chunks dc JOIN documents d ON dc."documentId" = d.id
        WHERE d."userId" = $3 AND d."spaceId" = 'work' AND d.status = 'indexed'
          AND (COALESCE(dc.tsv, to_tsvector('simple', dc.content)) @@ websearch_to_tsquery('simple', $1)
               OR strpos(lower(dc.content), lower($1)) > 0)
        ORDER BY rrf_score DESC, dc.id LIMIT $2
        `, text, count, userId,
      );
    } else {
      documentResults = await this.prisma.$queryRawUnsafe<any[]>(
      `
      WITH eligible AS (
        SELECT dc.id, dc."documentId", dc.content, dc.embedding, dc.tsv, d.title
        FROM document_chunks dc JOIN documents d ON dc."documentId" = d.id
        WHERE d."userId" = $4 AND d."spaceId" = 'work' AND d.status = 'indexed'
      ), vector_search AS (
        SELECT id, ROW_NUMBER() OVER (ORDER BY embedding <=> $1::vector, id) AS rank
        FROM eligible WHERE embedding IS NOT NULL
        ORDER BY embedding <=> $1::vector, id LIMIT 50
      ), text_search AS (
        SELECT id, ROW_NUMBER() OVER (ORDER BY
          ts_rank_cd(COALESCE(tsv, to_tsvector('simple', content)), websearch_to_tsquery('simple', $2))
          + CASE WHEN strpos(lower(content), lower($2)) > 0 THEN 1 ELSE 0 END DESC, id) AS rank
        FROM eligible
        WHERE COALESCE(tsv, to_tsvector('simple', content)) @@ websearch_to_tsquery('simple', $2)
          OR strpos(lower(content), lower($2)) > 0
        ORDER BY rank LIMIT 50
      )
      SELECT dc.id, dc."documentId", dc.content, dc.title,
        COALESCE(1.0 / (60 + vs.rank), 0.0) + COALESCE(1.0 / (60 + ts.rank), 0.0) AS rrf_score
      FROM eligible dc
      LEFT JOIN vector_search vs ON dc.id = vs.id
      LEFT JOIN text_search ts ON dc.id = ts.id
      WHERE vs.id IS NOT NULL OR ts.id IS NOT NULL
      ORDER BY rrf_score DESC, dc.id LIMIT $3
        `, vectorStr, text, count, userId,
      );
    }
    // Unified memory (docs/specs/memory.md): retrieval also searches the
    // memory table, filtered to the turn's visibility domain.
    // Pending and cross-domain memories never appear; hits carry a
    // citation handle so answers can cite the memory they used.
    // The domain must be stamped by the calling turn surface —
    // there is no default domain, and a turn with memory off
    // (global pause re-checked in the branch, session off,
    // incognito, side chat via memoryEnabled) never reads memory
    // through retrieval either.
    const memoryResults =
      options.memoryDomain && options.memoryEnabled !== false
        ? await this.searchMemoriesForRetrieval(
            text, count, userId, options.memoryDomain, vectorStr,
          ).catch(() => [])
        : [];
    if (memoryResults.length === 0) return documentResults;
    return [...documentResults, ...memoryResults]
      .sort((a, b) => (b.rrf_score ?? 0) - (a.rrf_score ?? 0))
      .slice(0, count);
  }

  /**
   * Index active memories into the retrieval vector space. The
   * embedding and content hash live on the memory row itself, so a
   * content edit invalidates the vector by hash mismatch and a
   * delete removes the hit with the row — no stale chunk can
   * outlive its memory. Bounded by the per-user memory cap; a
   * provider failure leaves text retrieval intact.
   */
  async syncMemoryIndex(dbUserId: string): Promise<number> {
    const port = this.optionalEmbeddingPort();
    if (!port || !this.prisma.lifeMemory?.findMany) return 0;
    const spaceId = SpaceService.lifeSpaceIdFor(dbUserId);
    const rows = await this.prisma.$queryRawUnsafe<any[]>(
      `SELECT id, content, "contentHash", (embedding IS NOT NULL) AS has_embedding
       FROM life_memories WHERE "spaceId" = $1 AND status = 'active' LIMIT 200`,
      spaceId,
    );
    const stale = rows.filter(
      (row) => !row.has_embedding || row.contentHash !== memoryContentHash(row.content),
    );
    if (stale.length === 0) return 0;
    let vectors: number[][];
    try {
      vectors = await port.embedMany(
        stale.map((row) => row.content),
        AbortSignal.timeout(30_000),
      );
    } catch {
      this.logger.warn('RAG memory embedding unavailable; memories stay text-searchable.');
      return 0;
    }
    for (let i = 0; i < stale.length; i++) {
      await this.prisma.$executeRawUnsafe(
        `UPDATE life_memories SET embedding = $1::vector, "contentHash" = $2 WHERE id = $3 AND "spaceId" = $4`,
        `[${vectors[i].join(',')}]`,
        memoryContentHash(stale[i].content),
        stale[i].id,
        spaceId,
      );
    }
    return stale.length;
  }

  private async searchMemoriesForRetrieval(
    text: string,
    count: number,
    workId: string,
    domain: MemoryDomain,
    vectorStr: string | undefined,
  ): Promise<any[]> {
    if (!this.prisma.user?.findUnique || !this.prisma.lifeMemory?.findMany) {
      return [];
    }
    const owner = await this.prisma.user.findUnique({
      where: { workId },
      select: { id: true },
    });
    if (!owner) return [];
    // Global pause is re-checked at retrieval time: turning memory
    // off mid-run closes the retrieval branch too, not only recall
    // injection and the memory tool.
    if (!(await memoryGloballyEnabled(this.prisma, owner.id).catch(() => false))) {
      return [];
    }
    await this.syncMemoryIndex(owner.id).catch(() => 0);
    const hits = new Map<string, any>();
    for (const hit of await searchMemories(this.prisma, owner.id, text, domain, count)) {
      hits.set(hit.id, {
        id: hit.id,
        documentId: null,
        content: hit.content,
        title: '长期记忆',
        source: 'memory',
        memoryId: hit.id,
        citation: hit.citation,
        rrf_score: Math.min(1, hit.score / 10),
      });
    }
    if (vectorStr) {
      const spaceId = SpaceService.lifeSpaceIdFor(owner.id);
      const visibilities = visibleVisibilities(domain);
      const rows = await this.prisma.$queryRawUnsafe<any[]>(
        `SELECT id, content, source, visibility, "contentHash",
           1.0 - (embedding <=> $1::vector) AS rrf_score
         FROM life_memories
         WHERE "spaceId" = $2 AND status = 'active'
           AND visibility IN ($3, $4) AND embedding IS NOT NULL
           AND (embedding <=> $1::vector) <= $6
         ORDER BY embedding <=> $1::vector, id LIMIT $5`,
        vectorStr, spaceId, visibilities[0], visibilities[1] ?? visibilities[0], count,
        MEMORY_VECTOR_MAX_DISTANCE,
      );
      for (const row of rows) {
        // A vector whose content hash no longer matches describes
        // superseded content (edit raced the index sync): never
        // serve it as a hit for the current text.
        if (row.contentHash !== memoryContentHash(row.content)) continue;
        const existing = hits.get(row.id);
        const score = Math.max(existing?.rrf_score ?? 0, Number(row.rrf_score) || 0);
        hits.set(row.id, {
          id: row.id,
          documentId: null,
          content: row.content,
          title: '长期记忆',
          source: 'memory',
          memoryId: row.id,
          citation: memoryCitation(row),
          rrf_score: score,
        });
      }
    }
    return [...hits.values()]
      .sort((a, b) => b.rrf_score - a.rrf_score)
      .slice(0, count);
  }

  async getDocuments(projectId?: string, userId?: string) {
    const where: any = { spaceId: 'work' };
    if (projectId) where.projectId = projectId;
    if (userId) where.userId = userId;

    return this.prisma.document.findMany({
      where,
      include: { _count: { select: { chunks: true } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  async deleteDocument(id: string, userId?: string) {
    const result = await this.prisma.document.deleteMany({
      where: {
        id, spaceId: 'work',
        ...(userId ? { OR: [{ userId }, { userId: null }] } : {}),
      },
    });
    if (result.count === 0) throw new Error('Document not found');
    return { success: true };
  }

  async getStats() {
    const [docCount, chunkCount, orphanedCount, projects] = await Promise.all([
      this.prisma.document.count({ where: { spaceId: 'work' } }),
      this.prisma.documentChunk.count({
        where: { document: { spaceId: 'work' } },
      }),
      this.prisma.document.count({
        where: { projectId: null, spaceId: 'work' },
      }),
      this.prisma.knowledgeProject.findMany({
        where: { spaceId: 'work' },
        select: { category: true },
      }),
    ]);
    const categories = Array.from(
      new Set(projects.map((p) => p.category).filter(Boolean)),
    );
    const estimatedSizeMb = (chunkCount * 2) / 1024;

    return {
      activeSources: docCount,
      totalChunks: chunkCount,
      orphanedCount,
      categories: categories.slice(0, 5),
      dataIndexedMb: estimatedSizeMb.toFixed(2),
    };
  }
}
