import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { RAGService } from '../src/rag/rag.service';
import { PIIService } from '../src/rag/pii.service';
import { SkillService } from '../src/skill-registry/skill.service';
import { SkillResolver } from '../src/runtime/skill.resolver';

const enabled = process.env.OCEAN_GATEWAY_E2E_PG_TEST === '1';
const live = process.env.OCEAN_LIVE_EMBEDDING_EVAL === '1';
const suite = enabled ? describe : describe.skip;
const target = 'Ocean engineering reviews TypeScript changes and runs unit tests.';
const other = 'Bake bread with flour, yeast and warm water.';
function vector(text: string) {
  const value = Array(1536).fill(0);
  value[text === target ? 0 : 1] = 1;
  return value;
}
async function providerStep<T>(name: string, run: () => Promise<T>): Promise<T> {
  try { return await run(); } catch { throw new Error(name + ' failed; inspect dedicated provider configuration and acceptance logs'); }
}
suite('actual RAG and Skills persisted embedding chain', () => {
  let db: PrismaClient, pool: Pool, fixture: Server, origin: string;
  const ids: string[] = [], skills: string[] = [], marker = randomUUID();
  const previous = process.env.OCEAN_INFERENCE_URL;
  let invalid = false;
  let fixtureRequests = 0;
  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL!);
    if (!['127.0.0.1','localhost'].includes(url.hostname) || url.password !== 'ocean_verify') {
      throw new Error('Expected disposable verification database');
    }
    if (live && (!process.env.OCEAN_EMBEDDING_EVAL_API_KEY || !previous || new URL(previous).hostname !== '127.0.0.1')) {
      throw new Error('Missing dedicated live embedding configuration');
    }
    pool = new Pool({ connectionString: url.toString() });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    await db.space.upsert({ where: { id: 'work' }, create: { id: 'work', slug: 'work', name: 'Work', type: 'work' }, update: {} });
    fixture = createServer(async (req, res) => {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        res.setHeader('content-type', 'application/json');
        if (req.url === '/v1/embeddings' && !live) {
          if (data.dimensions !== 1536 || data.model !== 'fixture-embedding' || !Array.isArray(data.input)) {
            res.statusCode = 400; res.end('{}'); return;
          }
          fixtureRequests++;
          res.end(JSON.stringify({ object: 'list', model: 'fixture-embedding', data: data.input.map((text: string, index: number) => ({
            object: 'embedding', index, embedding: vector(text),
          })), usage: { prompt_tokens: 1, total_tokens: 1 } }));
        } else if (req.url === '/api/internal/embedding' && (!live || invalid)) {
          fixtureRequests++;
          res.end(JSON.stringify({ embedding: invalid ? [1] : vector(data.text) }));
        } else {
          // Existing RAG context-generation fallback embeds original text; no chat credits.
          res.statusCode = 401;
          res.end(JSON.stringify({ error: { message: 'fixture unavailable', type: 'invalid_request_error' } }));
        }
      } catch { res.statusCode = 400; res.end('{}'); }
    });
    await new Promise<void>(resolve => fixture.listen(0, '127.0.0.1', resolve));
    origin = 'http://127.0.0.1:' + (fixture.address() as { port: number }).port;
    process.env.OCEAN_INFERENCE_URL = live ? previous! : origin;
  }, 20_000);
  afterAll(async () => {
    if (previous === undefined) delete process.env.OCEAN_INFERENCE_URL;
    else process.env.OCEAN_INFERENCE_URL = previous;
    if (fixture) await new Promise<void>(resolve => { fixture.close(() => resolve()); fixture.closeAllConnections(); });
    if (db) {
      await db.skillTriggerLog.deleteMany({ where: { sessionId: marker } });
      await db.skill.deleteMany({ where: { id: { in: skills } } });
      await db.document.deleteMany({ where: { id: { in: ids } } });
      await db.$disconnect();
    }
    await pool?.end();
  });

  it('persists real RAG chunks and retrieves the correct known document', async () => {
    const config = new ConfigService({
      RAG_EMBEDDING_API_BASE: live ? 'https://dashscope.aliyuncs.com/compatible-mode/v1' : origin + '/v1',
      RAG_EMBEDDING_API_KEY: live ? process.env.OCEAN_EMBEDDING_EVAL_API_KEY : 'fixture-key',
      RAG_EMBEDDING_MODEL: live ? 'text-embedding-v4' : 'fixture-embedding',
      DASHSCOPE_BASE_URL: origin + '/v1', DASHSCOPE_API_KEY: 'fixture-chat-key',
    });
    const service = new RAGService(db, config, new PIIService());
    ids.push(await providerStep('Index engineering', () => service.indexDocument('Engineering fixture ' + marker, target)));
    ids.push(await providerStep('Index baking', () => service.indexDocument('Baking fixture ' + marker, other)));
    const rows = await db.$queryRawUnsafe<Array<{ documentId: string; dimensions: number }>>(
      'SELECT "documentId", vector_dims(embedding) AS dimensions FROM document_chunks WHERE "documentId" IN ($1, $2)', ...ids);
    expect(rows).toHaveLength(2);
    expect(rows.every(row => row.dimensions === 1536)).toBe(true);
    expect(await db.document.count({ where: { id: { in: ids }, status: 'indexed' } })).toBe(2);
    const results = await providerStep('RAG search', () => service.searchSimilarity(target, 2));
    expect(results[0]?.documentId).toBe(ids[0]);
    if (!live) expect(fixtureRequests).toBeGreaterThanOrEqual(3);
  }, 100_000);

  it('writes Skills through the actual registry service and resolves the matching public skill', async () => {
    const service = new SkillService(db, {} as never, {} as never);
    for (const [text, isPublic] of [[target, true], [other, true], [target, false]] as const) {
      const id = randomUUID();
      skills.push(id);
      await db.skill.create({ data: { id, slug: id, name: id, content: text, tags: [], triggerKws: [], isPublic } });
      await service.refreshSkillEmbedding(id, text);
    }
    const rows = await db.$queryRawUnsafe<Array<{ id: string; dimensions: number }>>(
      'SELECT id, vector_dims(embedding) AS dimensions FROM skills WHERE id IN ($1, $2, $3)', ...skills);
    expect(rows).toHaveLength(3);
    expect(rows.every(row => row.dimensions === 1536)).toBe(true);
    const resolver = new SkillResolver(db, new ConfigService({ OCEAN_INFERENCE_URL: process.env.OCEAN_INFERENCE_URL }));
    const result = await resolver.resolve({ userId: marker, source: 'web', userMessage: target }, marker);
    expect(result.matchedSkills[0]?.id).toBe(skills[0]);
    expect(result.matchedSkills[0]?.match_type).toMatch(/^embedding/);
    expect(result.matchedSkills.some(row => row.id === skills[2])).toBe(false);
    expect(result.injectedPrompt).toContain(target);
    const before = await db.$queryRawUnsafe<Array<{ value: string }>>(
      'SELECT embedding::text AS value FROM skills WHERE id = $1', skills[0]);
    invalid = true;
    process.env.OCEAN_INFERENCE_URL = origin;
    try {
      await service.refreshSkillEmbedding(skills[0], other);
      const after = await db.$queryRawUnsafe<Array<{ value: string }>>(
        'SELECT embedding::text AS value FROM skills WHERE id = $1', skills[0]);
      expect(after).toEqual(before);
      const degraded = new SkillResolver(db, new ConfigService({ OCEAN_INFERENCE_URL: origin }));
      const fallback = await degraded.resolve({ userId: marker, source: 'web', userMessage: target, skillIds: [skills[0]] }, marker);
      expect(fallback.matchedSkills).toEqual([{ id: skills[0], name: skills[0], match_type: 'explicit' }]);
    } finally { invalid = false; process.env.OCEAN_INFERENCE_URL = live ? previous! : origin; }
  }, 100_000);
});
