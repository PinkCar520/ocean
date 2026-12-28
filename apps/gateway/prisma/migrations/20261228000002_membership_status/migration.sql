-- Membership 撤销持久化：status active|revoked + revokedAt。
-- 撤销保留行，登录/SSO 自动授予不再复活已撤销成员（OpenAI 口径）；
-- 恢复须管理员显式翻回 active。开发阶段无兼容迁移，存量行默认 active。

ALTER TABLE "memberships"
  ADD COLUMN "status" TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN "revokedAt" TIMESTAMP(3);
