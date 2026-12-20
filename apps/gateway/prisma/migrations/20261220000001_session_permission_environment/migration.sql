-- 审计 #2/#3：Session 新增 permissionMode / executionEnvironment 可空列。
-- permissionMode：设置页 mode 为新会话默认值，建会话盖章、会话内切换回写；
-- executionEnvironment：Desktop 草稿环境落列，服务端为本地标记权威
-- （Web 只读、Gateway chat 对 'local' 硬门控，侧边栏不渲染徽标）。
-- 不考虑历史数据，不做回填；旧行为 null，读取时回落默认/未标记。

ALTER TABLE "sessions"
  ADD COLUMN "permissionMode" TEXT,
  ADD COLUMN "executionEnvironment" TEXT;
