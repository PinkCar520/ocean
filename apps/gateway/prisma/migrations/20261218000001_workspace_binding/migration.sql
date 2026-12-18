-- 2.1 workspace 绑定：绑定落在 Session 上（local 复用 workspaceId FK，
-- cloud 新增 bindingRepositoryId FK）；workspacePath/workspaceSnapshot
-- 两列删除（device RPC 快照改为按 workspaceId 读 Workspace 记录现构造）。
-- AuditLog 加 sessionId 列（无 FK，审计不随会话删除）供 scene 派生与
-- binding 审计查询。不考虑历史数据，不做回填。

ALTER TABLE "sessions"
  DROP COLUMN "workspacePath",
  DROP COLUMN "workspaceSnapshot",
  ADD COLUMN "bindingRepositoryId" TEXT,
  ADD COLUMN "bindingEnvironment" TEXT,
  ADD COLUMN "bindingBranch" TEXT,
  ADD COLUMN "boundAt" TIMESTAMP(3);

CREATE INDEX "sessions_bindingRepositoryId_idx" ON "sessions"("bindingRepositoryId");

ALTER TABLE "sessions" ADD CONSTRAINT "sessions_bindingRepositoryId_fkey"
    FOREIGN KEY ("bindingRepositoryId") REFERENCES "code_repositories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "audit_logs" ADD COLUMN "sessionId" TEXT;

CREATE INDEX "audit_logs_sessionId_action_createdAt_idx" ON "audit_logs"("sessionId", "action", "createdAt");
