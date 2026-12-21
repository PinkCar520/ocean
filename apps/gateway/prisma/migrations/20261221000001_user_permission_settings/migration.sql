-- A4 云端权限 per-user 存储：user 层设置落 DB（每用户一行），替代
-- Gateway 全局 ~/.ocean/settings.json（gateway/worker 分容器无共享卷，
-- 全局文件实际不生效不持久且跨用户共享）。旧全局文件废弃不迁移
-- （开发阶段）。settings 存原始 user 层 JSON 不拍平 managed 层；
-- version 为乐观并发计数（设置页保存/始终允许追加规则时 +1）。

CREATE TABLE "user_permission_settings" (
  "userId" TEXT NOT NULL,
  "settings" JSONB NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "user_permission_settings_pkey" PRIMARY KEY ("userId")
);

ALTER TABLE "user_permission_settings"
  ADD CONSTRAINT "user_permission_settings_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
