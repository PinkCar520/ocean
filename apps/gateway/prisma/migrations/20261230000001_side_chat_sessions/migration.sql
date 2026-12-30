-- 侧边聊天落盘会话（DESIGN.md §5.2）：kind 区分主会话与侧聊，
-- parentSessionId 把侧聊挂到主会话，删主会话级联删侧聊。
-- 开发阶段无兼容迁移，存量行默认 main 且无父会话。

ALTER TABLE "sessions"
  ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'main',
  ADD COLUMN "parentSessionId" TEXT;

ALTER TABLE "sessions"
  ADD CONSTRAINT "sessions_parentSessionId_fkey"
  FOREIGN KEY ("parentSessionId") REFERENCES "sessions"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "sessions_parentSessionId_kind_createdAt_idx"
  ON "sessions"("parentSessionId", "kind", "createdAt");
CREATE INDEX "sessions_userId_kind_updatedAt_idx"
  ON "sessions"("userId", "kind", "updatedAt");
