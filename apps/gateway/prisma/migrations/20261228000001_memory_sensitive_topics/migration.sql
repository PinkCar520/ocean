-- 敏感主题记忆开关（默认关）：主模型判断并标记 sensitiveTopic，
-- 仅用户在记忆设置开启后才落库；证件/密钥类硬拦不受影响。
-- 开发阶段无兼容迁移。

ALTER TABLE "user_preferences"
  ADD COLUMN "memorySensitiveTopicsEnabled" BOOLEAN NOT NULL DEFAULT false;
