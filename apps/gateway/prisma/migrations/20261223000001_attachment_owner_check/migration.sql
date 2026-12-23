-- 问题 2 附件归属校验：上传绑定 owner + space（及来源 session /
-- workspace），附件记录是唯一授权源。存量 /public/uploads 文件无
-- 记录、直接失效（开发阶段不兼容，不回填归属）。

CREATE TABLE "attachments" (
  "id" TEXT NOT NULL,
  "ownerUserId" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  "sessionId" TEXT,
  "workspaceId" TEXT,
  "originalName" TEXT NOT NULL,
  "contentType" TEXT NOT NULL,
  "declaredContentType" TEXT NOT NULL,
  "sizeBytes" INTEGER NOT NULL,
  "storageKey" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "attachments_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "attachments_storageKey_key" ON "attachments"("storageKey");
CREATE INDEX "attachments_ownerUserId_createdAt_idx" ON "attachments"("ownerUserId", "createdAt");
CREATE INDEX "attachments_spaceId_idx" ON "attachments"("spaceId");
CREATE INDEX "attachments_sessionId_idx" ON "attachments"("sessionId");

ALTER TABLE "attachments"
  ADD CONSTRAINT "attachments_ownerUserId_fkey"
  FOREIGN KEY ("ownerUserId") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "attachments"
  ADD CONSTRAINT "attachments_spaceId_fkey"
  FOREIGN KEY ("spaceId") REFERENCES "spaces"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "attachments"
  ADD CONSTRAINT "attachments_sessionId_fkey"
  FOREIGN KEY ("sessionId") REFERENCES "sessions"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "attachments"
  ADD CONSTRAINT "attachments_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
