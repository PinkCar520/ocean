# 迁移账本反向比对 · 待执行

独立源码、调用链及测试证据尚未收齐。账本、历史报告和能力声明的结论比对留待该阶段完成。比对时应将声明落实到具体 commit、生产调用链及可重现测试，分别记录完成误标、重复研发、漏记、证据缺口及回退。

## CV2-045 · 工具图片协议转换

在 `11ea3970` 上的工作区变更将 CLI 和 Gateway 的两份转换收敛到
`packages/shared/core/src/chat-image-middleware.ts`。用 Git 中的两个旧版本逐字节比对，
共享实现与两者均一致。CLI ModelRouter 和 Gateway 模型工厂的回归测试检查共享实现的装配。
CLI 的 OpenAI-compatible 请求夹具验证混合工具消息的序列化和角色顺序，
Gateway 工厂夹具验证工具结果和图片消息的转换。CLI 定向测试 15 项通过，
Gateway 定向测试 3 项通过。验证范围为当前 Ocean 协议行为与本地夹具。

## CV2-011 / CV2-001 · 同 Run 恢复与模型调用前门禁

基线为本地 `11ea3970`。CV2-011 的基线证据是同一 Session 的
`--resume` 创建新 Run，旧 Run 留在 `calling_model`。CV2-001 的基线
证据是 Gateway 在 provider 返回后才把固定 readiness 输入交给 planner。
参考行为从 `restored-src/src/utils/conversationRecovery.ts:154–207` 推导。
参考 CLI 识别中断并重建可继续的会话。Ocean 继续使用已持久的 Run 和工具
journal，有未证明的副作用时挂起，等待可信回执。此条参考证据属于源码推导。

Ocean 的默认 Print、Readline 和 Ink 提交路径会原子保存 Run 预约和用户输入。
Print 支持 `ocean -p --resume <session-id>` 恢复已保存的输入。Gateway 在同一
fenced transaction 按 RunStep 和待投递消息判定模型就绪，检查 Core 状态后
才开始模型步骤。该门禁也先于模型生成历史摘要。

已加入真实 SIGKILL 的 CLI 工具用例与模拟持久化失败的可信回执用例。
隔离 PostgreSQL 质量门构建真实 CLI，并用同一本地 Provider 夹具比较恢复前后
与 Gateway 的请求。生产影子观测、真实外部 Provider、异常退出时的旧存储锁
回收、全 CLI 能力签收仍需独立验证。

本地隔离 PostgreSQL 全量质量门退出 0，应用 37 个迁移，Gateway 421 项
单元及集成、40 项 HTTP/Worker 端到端通过，独立浏览器用例跳过。
真实 Print 子进程恢复后仍使用原 Run，与 Gateway 的模型请求投影一致，
持久工具投递未结时未调用 provider。Core、CLI、Gateway 类型检查和
`git diff --check` 通过。源码编译文件清单未包含参考目录。
Gateway 可按内部会话启用模型前门禁影子计数，本地覆盖了启用和关闭状态。
