-- Unified long-term memory (DESIGN.md 4.6): one table for chat,
-- device-perception and code-task memories. Source marks where a
-- memory came from; visibility separates life/work domains so a
-- unified identity never means unified visibility. Pending rows are
-- adjudication candidates awaiting owner confirmation: they never
-- participate in recall, retrieval or indexing. The embedding and
-- content hash live on the row so retrieval indexes the memory
-- table itself and stale vectors are detected by hash mismatch.
ALTER TABLE "life_memories" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'chat';
ALTER TABLE "life_memories" ADD COLUMN "visibility" TEXT NOT NULL DEFAULT 'life';
ALTER TABLE "life_memories" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'active';
ALTER TABLE "life_memories" ADD COLUMN "sensitivity" TEXT NOT NULL DEFAULT 'personal';
ALTER TABLE "life_memories" ADD COLUMN "confidence" DOUBLE PRECISION NOT NULL DEFAULT 1;
ALTER TABLE "life_memories" ADD COLUMN "sourceRef" TEXT;
ALTER TABLE "life_memories" ADD COLUMN "sessionId" TEXT;
ALTER TABLE "life_memories" ADD COLUMN "runId" TEXT;
ALTER TABLE "life_memories" ADD COLUMN "contentHash" TEXT;
ALTER TABLE "life_memories" ADD COLUMN "embedding" vector(1536);

CREATE INDEX "life_memories_spaceId_visibility_status_idx" ON "life_memories"("spaceId", "visibility", "status");
CREATE INDEX "life_memories_spaceId_source_idx" ON "life_memories"("spaceId", "source");
