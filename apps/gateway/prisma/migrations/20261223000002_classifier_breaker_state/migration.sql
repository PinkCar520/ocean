-- 问题 6：Auto 分类器熔断计数收归会话级 DB 单一事实源。
-- Gateway/Worker 共用一行、原子递增，换进程不能绕过连续 3 / 累计 20
-- 暂停；旧的进程内计数不迁移（开发阶段不兼容，重启即新计数）。
-- 排在 20261223000001_attachment_owner_check 之后。

CREATE TABLE "classifier_breaker_states" (
  "userId" TEXT NOT NULL,
  "sessionKey" TEXT NOT NULL,
  "consecutiveBlocks" INTEGER NOT NULL DEFAULT 0,
  "totalBlocks" INTEGER NOT NULL DEFAULT 0,
  "consecutiveNoVerdict" INTEGER NOT NULL DEFAULT 0,
  "paused" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "classifier_breaker_states_pkey" PRIMARY KEY ("userId", "sessionKey")
);

CREATE INDEX "classifier_breaker_states_updatedAt_idx"
  ON "classifier_breaker_states"("updatedAt");

ALTER TABLE "classifier_breaker_states"
  ADD CONSTRAINT "classifier_breaker_states_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
