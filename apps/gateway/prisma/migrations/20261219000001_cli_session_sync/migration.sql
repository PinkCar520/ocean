-- CLI 会话同步（2.7）：Session 新增 cliSessionId/cliSyncEnabled/cliSyncedAt。
-- 本地 CLI 会话默认不上报；显式开启同步的会话以 channel='cli' 落行并进入
-- 统一列表，关同步后 cliSyncEnabled=false 且已同步消息副本被删除，行保留
-- 为不可见墓碑。唯一键 (userId, cliSessionId) 保证同一本地会话只对应一行
-- （cliSessionId 为空的既有会话不受约束）。不考虑历史数据，不做回填。

ALTER TABLE "sessions"
  ADD COLUMN "cliSessionId" TEXT,
  ADD COLUMN "cliSyncEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "cliSyncedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "sessions_userId_cliSessionId_key"
  ON "sessions"("userId", "cliSessionId");
