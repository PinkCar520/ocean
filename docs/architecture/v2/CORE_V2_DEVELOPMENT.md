# Ocean Core v2 研发与验收

Core v2 把核心执行语义收敛到共享内核，让 CLI 与 Gateway 用同一套规则推进任务、持久化会话并处理工具结果。目标是 **One Agent Core. Multiple Hosts. Persistent Sessions.** 本页用于研发交接，不代替能力账本，也不把 CI 通过视为独立验收。

## 从哪里看

| 要查什么 | 权威入口 |
| --- | --- |
| 能力状态、证据和缺口 | [唯一迁移账本](../../../migration/capabilities/manifest.json) |
| 当前架构目标和阶段 | [目标架构](./ARCHITECTURE.md)、[迁移计划](./MIGRATION_PLAN.md) |
| 独立源码审计与整改项编号 | [审计摘要](../../audit/core-v2/00-AUDIT-SUMMARY.md)、[整改计划](../../audit/core-v2/08-REMEDIATION-PLAN.md) |
| 已合并基线与当时的门禁 | [PR #149](https://github.com/PinkCar520/ocean/pull/149)、[质量门禁 #1113](https://github.com/PinkCar520/ocean/actions/runs/47308512259)、[Linux/macOS 原生终端验收](https://github.com/PinkCar520/ocean/actions/runs/47308512417) |

审计目录保存当时的源码证据。审计问题是否已修复，要回到当前源码、测试与账本核对，而不是把旧审计结论当作当前状态。Claude Code 的 `restored-src` 只是行为参考，不是 Ocean 的运行依赖或验收替代。

Core v2 是 [01 · Ocean Agent Platform](./OCEAN_AGENT_PLATFORM.md) 的已有基础；统一内核、[参考能力对齐](../../../migration/capabilities/coverage-audit.md)和可组合化按模块合并交付。本文保留已交付基线与证据，不再定义单独研发阶段。

## 已合并基线：#149

#149 合并到 `main` 的提交是 `1b07a416`。同一研发分支 `codex/merge-local-main` 保留；后续批次使用该分支上的一个活动 PR。已合并不表示整个 Core v2 已完成。

- **执行与权限**：默认 CLI 在工具前复核权限，拒绝不派发，明确中断结束本轮；Gateway 停止任务时关闭相关钩子，并处理过期审批。
- **重试与恢复**：取消、断流或进程崩溃后的行为取决于已持久化的结果。成功结果不重跑，未知结果锁住原任务；旧回执仅在能唯一核对时复用。显式开启无工具的会话分支不是原任务重试。
- **会话与上下文**：CLI 与 Gateway 可在当轮压缩工具上下文，保留必要的近期工具对，不改原始持久回执；Gateway 也覆盖跨轮历史、SSE 重连和会话分支。
- **Skills 与子任务**：显式选中的 Skill 指南与工具限制随 Gateway Run 固定；默认 CLI 恢复受限只读委派。双端都覆盖父任务取消时中断活跃子任务。
- **验收**：质量门禁包含实际 CLI 子进程和隔离 PostgreSQL Worker；浏览器和原生终端有独立检查。账本已有旧回执、进程崩溃后不重放、Gateway 当轮压缩三项补充证据。

## 真实执行和验收入口

- CLI：[文件持久化 Core 入口](../../../apps/cli/src/llm/core-local-runtime.ts)及其[集成测试](../../../apps/cli/src/llm/core-local-runtime.integration.spec.ts)。
- Gateway：[HTTP Run 入口](../../../apps/gateway/src/run/run.controller.ts) → [Worker](../../../apps/gateway/src/worker/worker.service.ts) → [RunRunner](../../../apps/gateway/src/worker/run-runner.ts)；[PostgreSQL 端到端测试](../../../apps/gateway/test/worker.postgres.e2e-spec.ts)覆盖队列、模型协议和恢复。
- 共享内核：[AgentExecutionEngine](../../../packages/shared/core/src/agent-execution-engine.ts)定义跨 Host 的执行协议。Host 仍各自负责存储、权限接入和外部效果。
- 复验：[质量工作流](../../../.github/workflows/ci.yml)及 [PostgreSQL 验收脚本](../../../apps/gateway/scripts/verify-postgres.sh)。执行证据需注明提交、CI 链接、实际入口、场景及哪些测试未运行。

## 仍待验收

1. **跨 Host 收敛**：临时会话等 CLI 兼容入口，以及 Gateway 旧直驱路径，还不能视为全部退出。逐一核实实际入口后再清理。
2. **外部回执与硬断电**：隔离夹具和进程强制退出证明了特定条件下不重放，尚未验证真实外部服务回执或物理断电；不要用前者替代后者。
3. **旧文件锁与 Skill 来源**：CLI Runtime 遗留锁的跨进程恢复（CV2-020），以及 Skill 从导入、磁盘、同步各路径到默认 Run 的声明一致性（CV2-006/017），分别按独立场景验收；验证一条路径不代表全部完成。

## 交付约定

每批先说明涉及的能力或审计问题，链接真实执行入口与自动化回归，再记录精确提交的 CI 结果。**可以先补证据；只有对应该项的缺口关闭并通过独立验收后，才把它改为 `equivalent`。** 不另存第二份能力状态，不因某个 PR 已合并而批量调整账本。
