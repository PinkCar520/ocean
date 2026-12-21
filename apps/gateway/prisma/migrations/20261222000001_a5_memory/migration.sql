-- A5 记忆批：生活记忆全局开关（user_preferences.memoryEnabled，
-- 默认开，关 = 不读不写保留存量）与单会话开关
-- （sessions.memoryEnabled，null = 跟随全局，false = 本会话不读不写）。
-- incognito 不落会话行，无需列。开发阶段无兼容迁移。

ALTER TABLE "user_preferences"
  ADD COLUMN "memoryEnabled" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "sessions"
  ADD COLUMN "memoryEnabled" BOOLEAN;
