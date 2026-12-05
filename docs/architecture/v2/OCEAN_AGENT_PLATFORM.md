# 01 · Ocean Agent Platform

**One Agent Core. Multiple Hosts. Persistent Sessions. Composable Capabilities.**

Core v2、Claude Code Capability Migration 和 Composable Agent Architecture 合并为同一条研发主线。不重做三遍：每个选中的模块一次完成架构统一、参考行为对齐、可组合化及独立验收。既有 #149 和 [Core v2 交接证据](./CORE_V2_DEVELOPMENT.md)继续有效，但不是整个平台验收。

## Phase 0 · Architecture Design

[总体架构设计（待独立评审）](./AGENT_PLATFORM_DESIGN.md) 定义 Core/Harness/Host/Product 的职责、依赖方向、状态所有权、安全不变量与渐进装配切片。先复核现有实现与参考行为，再按模块交付；#167 已在研发的内容和 P0 安全修复可继续。

## 目标层级与产品

- **产品**：Ocean Code（研发）、Ocean（通用）、OLO（环境式智能体）。
- **Host**：CLI、Desktop、Gateway、Embedded。目标是复用底层，不要求所有端展示相同交互或启用相同能力。
- **平台**：共享 Agent Core（Loop、Runtime、Session、Recovery）＋可组合 Harness（Context、Memory、Planning、Tools、Permissions、Skills、Subagents、MCP、Hooks、Checkpoints、Plugins、Prompt、Guardrails），由 Provider、Execution、Persistence、Events、Storage、Transport 支持。

Ocean Code 装配代码上下文、工程权限与终端执行；Ocean 装配通用上下文、服务与语音；OLO 装配个人/环境上下文、分级自主权限和语音。OLO 的日常产品入口只保留语音与交互动画，原设想界面保留作内部审计，不是最终产品的日常导航。

## 32 个模块：首轮源码覆盖映射

Ocean 快照：`6d8a895`。参考能力基线：`restored-src/src`（Claude Code 2.1.88）。下表核实了代表源码或测试入口，不是逐模块全量行为审计，不是能力账本，也不代表功能未实现或已交付。**账本已有相邻证据**不等于完整覆盖；**有现有实现**表示找到相关路径；**仅局部入口**表示现有路径不足以证明平台级装配。每行还需跟踪实际生产调用链和自动化、独立验收的证据。

### Phase A · Agent Foundation（智能体基础）

| 编号 | 模块 | 现有锚点 | 首轮判断 | 下一项核对 |
| --- | --- | --- | --- | --- |
| A01 | Agent Loop | [agent-execution-engine.ts](../../../packages/shared/core/src/agent-execution-engine.ts), [run-runner.ts](../../../apps/gateway/src/worker/run-runner.ts) | 账本已有相邻证据 | 先证实默认及兼容入口的模型、工具和终止规则；用同一有界循环用例比较两端。 |
| A02 | Runtime | [agent-runtime.ts](../../../packages/shared/core/src/agent-runtime.ts), [core-lifecycle.ts](../../../apps/gateway/src/worker/core-lifecycle.ts) | 账本已有相邻证据 | 核对控制与持久生命周期、事件边界和 Host 责任。 |
| A03 | Session | [session-store.ts](../../../apps/cli/src/utils/session-store.ts), [session.service.ts](../../../apps/gateway/src/session/session.service.ts) | 账本已有相邻证据 | 分开验证持久、临时、恢复、分叉和会话隔离。 |
| A04 | Recovery | [core-runtime-recovery.ts](../../../apps/cli/src/utils/core-runtime-recovery.ts), [worker.service.ts](../../../apps/gateway/src/worker/worker.service.ts) | 账本已有相邻证据 | 已有进程崩溃验证；补真实回执、文件锁与硬断电各自边界。 |
| A05 | Host Architecture | [core-local-runtime.ts](../../../apps/cli/src/llm/core-local-runtime.ts), [workspace-host.ts](../../../apps/desktop/src/main/workspace-host.ts), [worker.module.ts](../../../apps/gateway/src/worker/worker.module.ts) | 有现有实现 | 区分 CLI/Gateway 已有执行入口、Desktop 客户端入口及 Embedded 适配；不假定四端同等。 |
| A06 | Contracts | [run.ts](../../../packages/contracts/src/run.ts), [runtime-contract.ts](../../../packages/shared/core/src/runtime-contract.ts) | 有现有实现 | 建立事件版本、兼容投影、公开与内部协议的跨 Host 矩阵。 |

### Phase B · Agent Harness（智能体能力）

| 编号 | 模块 | 现有锚点 | 首轮判断 | 下一项核对 |
| --- | --- | --- | --- | --- |
| B01 | Context | [context-engine.ts](../../../packages/shared/core/src/context-engine.ts), [compaction.ts](../../../apps/cli/src/llm/compaction.ts), [run-runner.ts](../../../apps/gateway/src/worker/run-runner.ts) | 账本已有相邻证据 | 账本已有当轮压缩与 Token 项；补不同产品上下文预算和摘要边界。 |
| B02 | Memory | [memory.ts](../../../apps/cli/src/tools/memory.ts), [project-context.ts](../../../apps/cli/src/utils/project-context.ts), [MemoryStore.swift](../../../products/olo/OLO/Core/Memory/MemoryStore.swift) | 有现有实现 | 已有项目备忘回归；区分检索、用户与项目隔离、自动记忆及 OLO 本地存储。 |
| B03 | Planning | [task-plan.ts](../../../apps/cli/src/tools/task-plan.ts), [task-manager.ts](../../../apps/cli/src/utils/task-manager.ts) | 有现有实现 | 证明会话计划装配、跟踪、调整及 Gateway 是否走同一契约。 |
| B04 | Tools | [index.ts](../../../apps/cli/src/tools/index.ts), [tool.registry.ts](../../../apps/gateway/src/tool/tool.registry.ts), [tool-runtime.ts](../../../packages/shared/core/src/tool-runtime.ts) | 账本已有相邻证据 | 账本幂等不等于工具全集；核对发现、批次、调度和各产品工具选择。 |
| B05 | Permissions | [permission-policy.ts](../../../packages/shared/core/src/permission-policy.ts), [permission.service.ts](../../../apps/gateway/src/skill/permission.service.ts) | 账本已有相邻证据 | 账本独立处理权限决策与审批；验证产品级策略能收窄且不能授权越界。 |
| B06 | Skills | [loader.ts](../../../apps/cli/src/skills/loader.ts), [selected-run-skills.ts](../../../apps/gateway/src/run/selected-run-skills.ts), [skill-sync.service.ts](../../../apps/gateway/src/skill-registry/skill-sync.service.ts) | 有现有实现 | 先复用导入及选中 Run 证据，补磁盘同步、激活、作用域和装配契约。 |
| B07 | Subagents | [delegate.ts](../../../apps/cli/src/subagents/delegate.ts), [subagent-runs.service.ts](../../../apps/gateway/src/run/subagent-runs.service.ts) | 账本已有相邻证据 | 验证配额、并发与回填；已有持久化及取消的部分证据。 |
| B08 | MCP | [client.ts](../../../apps/cli/src/mcp/client.ts), [mcp-client.pool.ts](../../../apps/gateway/src/mcp/mcp-client.pool.ts) | 账本已有相邻证据 | 按租户隔离已有账本项；补生命周期、资源、连线和鉴权端到端。 |
| B09 | Hooks | [lifecycle-hooks.ts](../../../apps/cli/src/utils/lifecycle-hooks.ts), [gateway-hooks.ts](../../../apps/gateway/src/worker/gateway-hooks.ts) | 账本已有相邻证据 | 现有 Gateway Hooks 项不能覆盖复用与两端完整事件矩阵。 |
| B10 | Checkpoints | [checkpoints.ts](../../../packages/shared/core/src/filesystem/checkpoints.ts), [checkpoint.service.ts](../../../apps/gateway/src/tool/checkpoint.service.ts) | 账本已有相邻证据 | 补冲突、异步退出和多文件恢复的真实回归。 |
| B11 | Plugins | [plugins.ts](../../../apps/cli/src/commands/plugins.ts), [registry.ts](../../../apps/cli/src/plugins/registry.ts) | 有现有实现 | 本地 Skill 贡献生命周期已验证；不能推定市场、依赖、更新和其他扩展。 |
| B12 | Prompt System | [system-prompt.ts](../../../apps/cli/src/llm/system-prompt.ts), [prompt.composer.ts](../../../apps/gateway/src/runtime/prompt.composer.ts) | 有现有实现 | 比较默认 CLI/Gateway 的提示词投影、信任语义与能力注入，区分兼容入口。 |
| B13 | Guardrails | [workspace-policy.ts](../../../apps/gateway/src/skill/workspace-policy.ts), [egress-policy.ts](../../../apps/gateway/src/sandbox/egress-policy.ts), [permission-policy.ts](../../../packages/shared/core/src/permission-policy.ts) | 有现有实现 | 有分散的限制入口；尚未核实独立的统一输入/输出/运行约束与产品配置。 |

### Phase C · Platform Infrastructure（平台基础设施）

| 编号 | 模块 | 现有锚点 | 首轮判断 | 下一项核对 |
| --- | --- | --- | --- | --- |
| C01 | Model Providers | [model.factory.ts](../../../apps/gateway/src/ai/model.factory.ts), [model-router.ts](../../../apps/cli/src/llm/model-router.ts) | 有现有实现 | 核对模型选择、流式错误、工具调用适配及公共 Provider 合同。 |
| C02 | Speech Providers | [VoiceService.swift](../../../products/olo/OLO/Core/Voice/VoiceService.swift) | 仅局部入口 | OLO 已有语音服务入口，尚未证明通用 STT/TTS 适配及跨产品复用。 |
| C03 | Embedding Providers | [embedding.py](../../../services/inference/routers/embedding.py), [rag.service.ts](../../../apps/gateway/src/rag/rag.service.ts) | 仅局部入口 | 核对服务端向量调用与平台级 Provider 约定，不把接口存在算共享完成。 |
| C04 | Execution | [device-rpc.broker.ts](../../../apps/gateway/src/tool/device-rpc.broker.ts), [device-rpc.dispatcher.ts](../../../apps/gateway/src/chat/device-rpc.dispatcher.ts), [core-tools.ts](../../../apps/cli/src/tools/core-tools.ts) | 有现有实现 | 对照本地、远程与沙箱的调度边界、取消和结果追踪。 |
| C05 | Persistence | [runtime-event-store.ts](../../../apps/cli/src/utils/runtime-event-store.ts), [runtime-event-store.ts](../../../apps/gateway/src/run/runtime-event-store.ts) | 有现有实现 | 已有文件/PG 适配，核对统一契约、兼容性和失败恢复。 |
| C06 | Event System | [run.ts](../../../packages/contracts/src/run.ts), [outbox.service.ts](../../../apps/gateway/src/run/outbox.service.ts), [gateway-run-events.ts](../../../apps/cli/src/llm/gateway-run-events.ts) | 有现有实现 | 区分内部事件、HTTP 投影、重连与可靠投递。 |
| C07 | Configuration | [managed-permission-settings.ts](../../../packages/shared/core/src/managed-permission-settings.ts), [mcp-config.loader.ts](../../../apps/gateway/src/mcp/mcp-config.loader.ts) | 仅局部入口 | 现有配置入口分散，待审产品、Host、用户、项目的边界和层级。 |

### Phase D · Product Composition（产品能力组合）

| 编号 | 模块 | 现有锚点 | 首轮判断 | 下一项核对 |
| --- | --- | --- | --- | --- |
| D01 | Capability Contract | [domain.ts](../../../packages/contracts/src/domain.ts), [capability.registry.ts](../../../apps/gateway/src/tool/capability.registry.ts) | 仅局部入口 | 已有工具能力字段，不等于 Context/Memory/Skills 等统一能力契约。 |
| D02 | Capability Lifecycle | [registry.ts](../../../apps/cli/src/plugins/registry.ts), [worker.module.ts](../../../apps/gateway/src/worker/worker.module.ts) | 仅局部入口 | 已有局部启停/初始化路径；查通用注册、初始化及销毁。 |
| D03 | Dependency Management | [worker.module.ts](../../../apps/gateway/src/worker/worker.module.ts), [skill.module.ts](../../../apps/gateway/src/skill/skill.module.ts) | 仅局部入口 | 已有 DI 装配，未证实通用能力依赖图、顺序与可替换性。 |
| D04 | Product Profile | [ToolRegistry.swift](../../../products/olo/OLO/Core/Tools/ToolRegistry.swift), [index.ts](../../../apps/cli/src/tools/index.ts) | 仅局部入口 | 已有各产品/Host 的工具选择入口，未证实共享的产品级 Profile。 |
| D05 | Host Adapter | [core-local-runtime.ts](../../../apps/cli/src/llm/core-local-runtime.ts), [core-lifecycle.ts](../../../apps/gateway/src/worker/core-lifecycle.ts), [workspace-host.ts](../../../apps/desktop/src/main/workspace-host.ts) | 有现有实现 | 复用现有适配，核验 Desktop 和 Embedded 的生产装配。 |
| D06 | Cross-product Acceptance | [worker.postgres.e2e-spec.ts](../../../apps/gateway/test/worker.postgres.e2e-spec.ts), [AgentRuntime.swift](../../../products/olo/OLO/Core/Agent/AgentRuntime.swift) | 仅局部入口 | 已有 CLI/Gateway 集成测试；没有据此证明 Ocean Code、Ocean、OLO 都共享同一平台实例。 |

## 研发与验收顺序

1. **既有证据优先**。先复核模块的参考行为、Ocean 实现、默认与兼容入口、真实测试；同一证据复用，不从头重做。
2. **三维在同一模块交付**。记录架构归属、可观察行为以及能力声明/生命周期/依赖与产品装配。若 Claude Code 没有对应的多 Host 或 OLO 行为，保留 Ocean 自身设计并记录有意差异，不照搬。
3. **先处理 #168 的 P0 验收缺口**：审批、取消、所有权、重试、同 Run 恢复和工具幂等优先；不以较容易的覆盖项替代它们。没有竞争时先用 A01/A05 与 B06 做模块切片。A01/A05 用真实 CLI/Gateway 比较模型回合边界，并区分旧临时入口与默认入口。B06 从 #167 的选中 Skill 和导入证据出发，补磁盘发现/同步/激活并定义最小装配契约。D01 不空造通用框架，先让 B06 带动契约，再检验 B02 是否可复用。未验证的缺口不直接拆成 Issue。
4. **核销规则**。自动化必须走真实入口，注明环境、精确提交、场景、未覆盖条件。独立验收前，只补可证实的证据，不升状态。源码覆盖、局部通过、CI 全绿、独立验收是不同层次。
5. **整体完成条件**。CLI/Gateway 真实生产入口共享 Core，旧路径退出或有明确例外；范围内行为都有实现、跨端证据和装配边界；重复路径清理后，权限、恢复、持久化及安全边界独立通过；三个产品真实装配同一平台，同时账本和验证一致。

## 治理与后续路线

- 能力迁移状态以[唯一账本](../../../migration/capabilities/manifest.json)为准。参考源码与审计覆盖见[能力覆盖盘点](../../../migration/capabilities/coverage-audit.md)、[独立审计](../../audit/core-v2/00-AUDIT-SUMMARY.md)。设计在 `docs/architecture/`，研发唯一入口为 [Issue #168](https://github.com/PinkCar520/ocean/issues/168)，当前交付为 [PR #167](https://github.com/PinkCar520/ocean/pull/167)，分支为 `codex/merge-local-main`。旧 #146 和 #111 已作为重复关闭，既有证据和决策仍有效，不视为验收完成。GitHub Actions 负责自动验收。
- **02 · Personal Context**：个人上下文和长期记忆。**03 · Proactive Agent**：主动式智能体。**04 · Ambient AI**：环境式智能体。三者依赖 01 的通用能力，不在此处重复建设。
- Engineering Harness 与 UI Architecture Governance 保持独立治理专项，不算 01 下的新功能模块。
