# 01B · Claude Code 能力迁移：覆盖盘点

基线：Claude Code 2.1.88，仓库中的只读 `restored-src/src`。本次对照 Ocean `076cef3`。这是一轮完整文件清点及 15 个领域的静态入口映射，不是 1,902 个文件逐行审查，也未运行参考实现或执行逐项动态验收。

## 两条研发目标

| | 01A · Core v2 | 01B · Capability Migration |
| --- | --- | --- |
| 目标 | 统一智能体内核和跨 Host 执行 | 对齐成熟智能体的能力与外部可观察行为 |
| 依据 | [Ocean 架构](../../docs/architecture/v2/ARCHITECTURE.md) | `restored-src/src` 的实现与生产入口 |
| 验收 | Runtime、Host、Session 架构及真实执行链路 | 一项行为、一份参考源码证据、一条 Ocean 真实入口和可运行用例 |
| 协作 | 同一研发分支；复用实现和测试 | 不另建能力账本；01A 交付不替代 01B 验收 |

后续阶段不变：02 Composable Agent Architecture → 03 Personal Context → 04 Proactive Agent → 05 Ambient AI。区分 01A/01B 的验收，不拆成两套实现。参考实现中有实验开关、扩展、内部服务和终端界面；出现一个文件不代表默认启用，也不等于 Ocean 必须逐一复制。

## 盘点结果

- [参考清单](./reference-inventory.json)的 416 个文件或目录分组，与 Git 中 `restored-src/src` 的 1,902 个文件逐路径核对：无漏归类、重复归类或分组数量差异。清单另列 86 个命令目录和 42 个工具目录，目录不等于能力数。
- [唯一迁移账本](./manifest.json)登记 12 项：3 项 `equivalent`、9 项 `partial`。25% 是**已登记能力**的正式等价验收率，不能作为参考源码能力覆盖率。
- **已看到 Ocean 实现、但尚无专门账本条目**：Memory、Skills、Plugins、Planning、System Prompt。这是覆盖缺口，不是产品缺失结论。通用 Agent Loop、CLI 命令与模式、工具类别也不能仅凭综合 E2E 或幂等条目推定等价。

## 15 个领域：下一步要核对的行为

下表是代表性源码入口，不是领域内逐文件验收。参考列相对于 `restored-src/src`；Ocean 中的 `CLI`、`Gateway`、`Core` 分别指 `apps/cli/src`、`apps/gateway/src`、`packages/shared/core/src`。

| 领域 | 参考源码入口 | Ocean 入口与账本边界 | 下一步复验 |
| --- | --- | --- | --- |
| Agent Loop | `QueryEngine.ts`、`query.ts` | Core `agent-execution-engine.ts` 与 Gateway `worker/run-runner.ts`；已有 Run 所有权、Gateway E2E，非循环全覆盖 | 从默认 CLI、Gateway 录入同一零工具、多工具、达到终止条件的事件轨迹 |
| Context | `services/compact/autoCompact.ts`、`services/compact/compact.ts` | Core `context-engine.ts`；当轮压缩和 Token 计量已有条目 | 分别测历史预算、当前轮配对、摘要重用以及超限退化 |
| Memory | `memdir/memdir.ts`、`services/SessionMemory/sessionMemory.ts` | CLI `tools/memory.ts`、`utils/project-context.ts`；无单独条目 | 区分项目指令、持久记忆、自动提取和相关召回，先核实实际开关及隔离 |
| Tools | `tools.ts`、`services/tools/StreamingToolExecutor.ts` | CLI `tools/index.ts`、Gateway `worker/tool-executor.ts`；已有幂等与持久回执，不等于工具全覆盖 | 清点默认注册、调度/批次/并发、结果格式和中断，再按工具类别抽取契约 |
| Permissions | `utils/permissions/permissions.ts`、`hooks/toolPermission/PermissionContext.ts` | Core `permission-policy.ts`、Gateway `skill/permission.service.ts`；已有决策与审批两项 | 分别验证规则层级、变更、审批范围和实际 Host 拒绝结果 |
| Subagents | `tools/AgentTool/AgentTool.tsx`、`tools/AgentTool/forkSubagent.ts` | CLI `subagents/delegate.ts`、Gateway `run/subagent-runs.service.ts`；已有持久化条目 | 对比注册、授权继承、并发、取消传播、父结果回填 |
| Skills | `skills/loadSkillsDir.ts`、`skills/bundledSkills.ts` | CLI `skills/loader.ts`、Gateway `run/selected-run-skills.ts`；无单独条目 | 分开验收发现、显式选择、自动激活、来源优先级和权限收窄 |
| MCP | `services/mcp/client.ts`、`services/mcp/config.ts`、`services/mcp/auth.ts` | CLI `mcp/client.ts`、Gateway `mcp/mcp-client.pool.ts`；已有按用户隔离条目 | 对照生命周期、资源发现、鉴权刷新、连接作用域及实际模型工具投影 |
| Hooks | `utils/hooks.ts`、`utils/hooks/hookEvents.ts` | CLI `utils/lifecycle-hooks.ts`、Gateway `worker/gateway-hooks.ts`；已有 Gateway Hooks 条目 | 对照事件矩阵及取消、拒绝、错误结果，验证两个 Host 各自边界 |
| Session | `utils/sessionStorage.ts`、`utils/conversationRecovery.ts` | CLI `utils/session-store.ts`、Gateway `session/session.service.ts`；已有工具持久性，不等于全部会话行为 | 区分保留、恢复、分叉、清理、未知回执及不同入口 |
| Checkpoints | `utils/fileHistory.ts` | Core `filesystem/checkpoints.ts`、Gateway `tool/checkpoint.service.ts`；已有跨进程条目 | 验证真实回滚、并发版本、冲突保护及多文件中断 |
| Plugins | `services/plugins/PluginInstallationManager.ts`、`services/plugins/pluginOperations.ts` | CLI `commands/plugins.ts`、`plugins/registry.ts`；无单独条目 | 本地贡献、安装、禁用、更新、来源与依赖逐项区分；仓库中有实现并不代表生态等价 |
| Planning | `commands/plan/plan.tsx`、`tools/TodoWriteTool/TodoWriteTool.ts` | CLI `tools/task-plan.ts`、`utils/task-manager.ts`；无单独条目 | 对照规划模式、执行跟踪、跨轮恢复和 Host 差异 |
| System Prompt | `constants/prompts.ts`、`constants/systemPromptSections.ts` | CLI `llm/system-prompt.ts`、Gateway `runtime/prompt.composer.ts`；无单独条目 | 区分默认生产装配、动态注入、上下文信任层级和预算 |
| CLI | `commands.ts`、`cli/print.ts` | CLI `index.ts`、`repl.ts`；现有 E2E 证据只覆盖部分模式 | 用真实入口拆分命令、非交互输出、配置、恢复和有意差异；不把目录数当成功能数 |

## 第一批可重复验证的子行为

| 子行为 | Ocean 验证入口 | 不包含 |
| --- | --- | --- |
| 同工作区显式保存与遗忘项目备忘 | [实际 CLI 进程回归](../../apps/cli/src/llm/core-cli-project-memory.integration.spec.ts)：新会话的模型请求包含项目备忘，同一用户目录下另一个工作区不带入；遗忘后启动新会话，不再自动带入该条备忘。 | 历史聊天删除、自动记忆写入、参考实现的相关召回、跨 Host 同步。 |
| 按会话持久化规划模式 | [CLI 工具装配回归](../../apps/cli/src/tools/index.spec.ts)：从磁盘重新装配后，原计划和规划模式仍在，其他会话不继承；退出规划模式之前不执行测试中的写入类工具。 | 整个 CLI 子进程的规划恢复、Gateway 规划策略，以及参考实现的全部任务操作。 |
| 导入并显式选择 Skill 后继承工具规则 | [HTTP → PostgreSQL → Worker 回归](../../apps/gateway/test/worker.postgres.e2e-spec.ts)：导入 YAML 后保留工具名单和审批声明，确认声明限制在实际模型请求和执行边界生效。 | 历史导入的回填、自动激活、磁盘发现和同步路径。 |
| 本地插件提供 Skill 的生命周期 | [插件命令集成回归](../../apps/cli/src/plugins/plugin-skill-lifecycle.integration.spec.ts)：真实 CLI 安装、禁用、启用、卸载后，重新发现 Skill 与插件状态一致。 | 远程市场、依赖解析、更新协议以及插件提供的代理或钩子。 |
| CLI 提示词投影与不落盘运行 | [真实 CLI → 本地模型协议回归](../../apps/cli/src/llm/core-cli-prompt-contract.integration.spec.ts)：临时模式以显式提示词替换并且不写会话或 Runtime 事件；默认 Core 模式保留项目上下文标记和用户追加顺序，展示 Skill 元数据但不带未激活的正文。 | 不证明模型一定遵循信任标记，不证明临时兼容入口已迁至 Core，也不覆盖 Gateway 提示词。 |

这些都是可重复的 Ocean 行为证据，尚未完成对应的参考行为验收，不新增或提升账本状态。

## 验收顺序

1. 从上表拆出最小可判定行为：记录参考源码行和默认/条件入口，核实 Ocean 的默认 Host 甚至是否调用该实现。
2. 先补有 Ocean 实现但未单列的五个领域，再补 Loop、Tools、CLI 按入口拆分的覆盖。对每项明确已实现待验收、范围不足、有意差异或还未核实，不能把无账本记录写成未实现。
3. 只在明确了行为、范围及可运行场景后更新唯一账本；只有真实入口的对应缺口关闭并完成独立验收才升为 `equivalent`。没有动态证据的项不算完成；全量逐项审计结束前不估算整体完成率。
