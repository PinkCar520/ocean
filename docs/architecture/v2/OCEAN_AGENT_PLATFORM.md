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

## 模块交付契约（2026-12-05）

保留 A01–D06 共 32 个稳定编号和架构职责，不合并、重编号或按参考函数拆任务。每个模块是一个有明确终点的产品能力交付；参考源码用于识别适用行为，不是必须复制全部内部实现的需求清单。下表为目标和关闭口径，不是新的状态账本，不表示所列能力均未实现。复用上面的真实源码锚点和既有验证；先确认缺口，再修改实现。

| 模块 | 产品能力与最小完整交付 | 关闭证据与范围边界 |
| --- | --- | --- |
| A01 Agent Loop | 统一模型回合、工具提议、结果回填、继续及终止决策 | 默认 CLI 与 Gateway 同场景执行决策一致，预算、Stop 反馈和异常终止正确；状态持久化由 A02/A03/A04 提供 |
| A02 Runtime | 统一 Run 状态、生命周期、所有权、取消与控制 | 状态转换、单 owner、终态不可逆及取消围栏通过真实路径验证；不另造 Loop |
| A03 Session | 持久、临时、续跑、分叉与会话隔离 | 历史、身份、分叉及跨进程读写可验证；存储实现归 C05，恢复算法归 A04 |
| A04 Recovery | 可证明的同 Run 恢复和未知副作用拒绝重放 | 故障注入覆盖提交前后、回执、预算及二次恢复；外部未知结果保持封闭，不承诺未验证的掉电耐久 |
| A05 Host Architecture | 所有受支持 Agent Host 使用同一核心语义 | 默认及兼容入口归属明确，无竞争主循环；客户端传输不等于本地执行 |
| A06 Contracts | 稳定的跨 Host 运行协议、事件与数据契约 | 版本、验证、兼容投影和旧记录处理有生产消费者及契约测试；不重建事件存储 |
| B01 Context | 上下文预算、裁剪、压缩及工具结果上下文管理 | 每轮预算与摘要边界可验证，保留恢复所需语义；不负责结果文件存储 |
| B02 Memory | 通用记忆读写、检索、持久及隔离 | 真实消费者证明记忆生命周期和隔离；Personal Context 专属建模留给主线 02 |
| B03 Planning | 计划制定、调整、执行跟踪与完成 | 持久计划和实际任务行为联动；不另造 Agent Loop |
| B04 Tools | 发现、注册、调度、并发、参数验证及结果处理 | 真实工具端到端及结果幂等、失败边界；授权决策归 B05，执行适配归 C04 |
| B05 Permissions | 规则、模式、审批、信任与资源访问的统一决策 | Deny/Ask/Allow、撤销、权限版本和实际调用链验收；运行时、资源存储、解析器由对应模块交付 |
| B06 Skills | 发现、加载、激活、作用域与版本化使用 | CLI/Gateway 模型投影、执行校验、恢复和历史版本安全；不为无消费者的 Skill 类别建框架 |
| B07 Subagents | 委派、隔离上下文、并发与结果回传 | 真实父子身份、资源额度、取消、恢复及权限收窄 |
| B08 MCP | Server 连接、认证、工具及资源调用 | 生命周期和租户/会话凭据隔离，连接与断开可验证；不实现所有外部服务 |
| B09 Hooks | 生命周期事件与受控外部扩展 | 支持事件矩阵、授权、失败、取消和真实派发；不绕过 B05 |
| B10 Checkpoints | 变更追踪、检查点及安全回滚 | 真实多文件、冲突、并发及故障恢复；权限规则归 B05 |
| B11 Plugins | 扩展安装、注册、启停及卸载 | 至少真实扩展生命周期和隔离；未经需求确认不扩展市场或复杂分发系统 |
| B12 Prompt System | 系统提示词、项目指令与能力动态注入 | 默认执行入口一致、来源可信度明确、低信任内容不扩权 |
| B13 Guardrails | 产品及运行约束、资源限制与防护 | 限制在真实入口生效、不能被低权配置扩大；不复制 B05 权限引擎 |
| C01 Model Providers | 统一模型请求、流式输出、工具调用及错误适配 | 现有供应商通过统一契约及真实可用路径；外部服务需独立授权环境 |
| C02 Speech Providers | 统一 STT/TTS 适配 | 实际语音消费者及取消/错误行为；不强制迁移未使用的供应商 |
| C03 Embedding Providers | 统一向量生成及调用契约 | 真实向量服务消费者、维度、错误及配置验证 |
| C04 Execution | 本地、远程、设备与 Sandbox 执行 | 实际执行、隔离、取消、结果和授权边界；Sandbox runtime 与 OS 验证归此 |
| C05 Persistence | 统一存储契约及适配 | 文件/数据库实际并发、原子性、兼容及失败边界；不另造会话语义 |
| C06 Event System | 发布、订阅、可靠投递及重连 | 实际 Outbox/事件流、重复投递及恢复验证；事件格式归 A06 |
| C07 Configuration | 产品、Host、用户及项目配置 | 层级、验证、来源、秘密隔离与真实装配；权限来源语义归 B05 |
| D01 Capability Contract | 真实能力的组合与替换契约 | 以 B06 等真实消费者证实最小共享契约，禁止先造通用框架 |
| D02 Capability Lifecycle | 能力注册、初始化、运行与销毁 | 至少两个实际能力验证初始化、失败回收与停机，不复制 Host 生命周期 |
| D03 Dependency Management | 能力依赖、装配顺序及冲突处理 | 缺失、重复、循环及失败装配有真实验证；不为未来需求造插件市场 |
| D04 Product Profile | 产品级能力选择与约束 | 产品配置在真实 Host 装配中生效，不扩大管理员/租户权限 |
| D05 Host Adapter | 支持 CLI、Web、Desktop、Mobile、Embedded 接入 | 复用 A05 的核心边界，验证各支持入口的适配；不将所有客户端改成执行 Host |
| D06 Cross-product Acceptance | Ocean Code、Ocean、OLO 的平台复用 | 实际产品装配、行为及隔离证据；产品专属 Personal Context/Proactive/Ambient 留后续主线 |

### 模块研发闭环

Audit → Implement → Integrate → Accept & Close。首先以实际 main、活跃 PR、参考源码及唯一迁移账本为依据，列出已有证据、确切缺口和非目标。一次连贯交付解决模块必要行为，而非逐函数拆分任务；Commit 可保持原子化。已有实现只验收不重复研发。跨模块依赖登记到所属模块，保持接口及安全验收责任；缺失 P0 或未批准的安全差异不能靠改名、移交或跳过测试关闭。范围冻结后只修复交付缺陷；扩展范围必须有真实消费者、缺口或经过确认的需求。四阶段是同一研发任务的内部过程，不创建额外 Issues 或能力账本。独立评审、精确 SHA CI 及 Phase 0 设计门禁仍有效。

### A01 下一完整交付（当前候选范围）

#169 已合并，准备分支已同步 main a79afe0；R02 安全复核的 Gateway 普通工具末端授权 P0 候选已对照参考源码纠正：不存在参考统一二次检查要求，不将其作为优化任务；Ocean 自身持久审批及实时权限契约保留，实际违约需证据。Phase 0 及已确认 P0 门禁仍有效。A01 负责共享回合与停止决策，不重写 Runtime、审批引擎、持久化或工具执行器。

基线 `c2f4975385d1973f0f070ef140a58cf615723cc8` 静态核对：CLI `core-local-runtime.ts` 已构造 AgentExecutionEngine，并读取最终回复与非最终 Stop feedback 回执；Gateway `run-runner.ts` 使用 executionDriver.planTurn、事务内 startModel/finishModel，`core-lifecycle.ts` 使用 AgentExecutionEngine.durable。既有 `core-text-completion-recovery.integration.spec.ts`、`core-stop-feedback-recovery.integration.spec.ts` 和 `worker.postgres.e2e-spec.ts` 是复用的验证入口。原 §11.33 未退出 Phase 0；§11.34、11.36 已补实现/测试，不能直接视为独立通过。现有 legacy CLI fallback 与 Gateway 旧直驱入口需按 §11.30–11.32 的兼容契约复核；WorkerModule 的 ToolOutcomeReconciler 仍使用空 adapter Map，真实外部回执不应算 A01 已验收。

A01 只在正常回复、工具多回合、轮次预算、Stop 反馈、拒绝、取消、异常终止和同 Run 续跑的默认 CLI/Gateway 实际执行证据成立，且兼容入口不形成未受控竞争循环后关闭。优先复用现有集成测试，缺失的对称行为才补测试及必要实现。外部回执、真正的 OS 隔离和多产品接入继续由相应模块承担；其 P0 约束不得规避。本次是范围定义与静态审阅，不代表运行验证或状态提升。

## 研发与验收顺序

1. **既有证据优先**。先复核模块的参考行为、Ocean 实现、默认与兼容入口、真实测试；同一证据复用，不从头重做。
2. **三维在同一模块交付**。记录架构归属、可观察行为以及能力声明/生命周期/依赖与产品装配。若 Claude Code 没有对应的多 Host 或 OLO 行为，保留 Ocean 自身设计并记录有意差异，不照搬。
3. **先处理 #168 的 P0 验收缺口**：审批、取消、所有权、重试、同 Run 恢复和工具幂等优先；不以较容易的覆盖项替代它们。没有竞争时先用 A01/A05 与 B06 做模块切片。A01/A05 用真实 CLI/Gateway 比较模型回合边界，并区分旧临时入口与默认入口。B06 从 #167 的选中 Skill 和导入证据出发，补磁盘发现/同步/激活并定义最小装配契约。D01 不空造通用框架，先让 B06 带动契约，再检验 B02 是否可复用。未验证的缺口不直接拆成 Issue。
4. **核销规则**。自动化必须走真实入口，注明环境、精确提交、场景、未覆盖条件。独立验收前，只补可证实的证据，不升状态。源码覆盖、局部通过、CI 全绿、独立验收是不同层次。
5. **整体完成条件**。CLI/Gateway 真实生产入口共享 Core，旧路径退出或有明确例外；范围内行为都有实现、跨端证据和装配边界；重复路径清理后，权限、恢复、持久化及安全边界独立通过；三个产品真实装配同一平台，同时账本和验证一致。

## 治理与后续路线

- 能力迁移状态以[唯一账本](../../../migration/capabilities/manifest.json)为准。参考源码与审计覆盖见[能力覆盖盘点](../../../migration/capabilities/coverage-audit.md)、[独立审计](../../audit/core-v2/00-AUDIT-SUMMARY.md)。设计在 `docs/architecture/`，研发唯一入口为 [Issue #168](https://github.com/PinkCar520/ocean/issues/168)，[PR #167](https://github.com/PinkCar520/ocean/pull/167) 已合并；[PR #169](https://github.com/PinkCar520/ocean/pull/169) 已合并，R02 本轮限定范围交付经所有者接受并关闭，完整安全认证仍未完成，下一交付为 A01，保持 Issue #168 唯一入口。旧 #146 和 #111 已作为重复关闭，既有证据和决策仍有效，不视为验收完成。GitHub Actions 负责自动验收。
- **02 · Personal Context**：个人上下文和长期记忆。**03 · Proactive Agent**：主动式智能体。**04 · Ambient AI**：环境式智能体。三者依赖 01 的通用能力，不在此处重复建设。
- Engineering Harness 与 UI Architecture Governance 保持独立治理专项，不算 01 下的新功能模块。

### R02 交付关闭（2026-12-05）

所有者确认 R02 本轮限定范围验收成果成功，研发交付状态 Accepted / Closed。PR #169 已合并，精确树 CI 与参考授权派发语义已复核。不再扩张权限迁移。此关闭不等于 CAP-PERMISSION-DECISION equivalent，不代表独立完整动态安全认证；真实 OS Sandbox、跨 Host 验收及已记录差异仍由现有账本跟踪。下一完整交付为 A01，保留 Phase 0/P0 安全门禁。

### A01 · Model cancellation boundary (candidate, 2026-12-05)

Reference `restored-src/src/query.ts:1011–1051` checks streaming abort before processing Stop hooks or continuing tool execution. Ocean Gateway `run-runner.ts:364–381` already checks cancellation after provider return; inline `agent-execution-engine.ts:650–665` previously accepted a late model result if its provider resolved despite abort. Reuse the existing Core cancellation state and error path: check the signal before model dispatch after context preparation, and after provider return before decision validation/dispatch. No new loop, event schema, authorization mechanism or retry protocol. Add shared-engine and file-backed CLI adapter regressions for late text/tool responses and cancelled context preparation (mock model boundary, real runtime state and transcript). Candidate tests authored, not locally executed; exact-head CI and independent acceptance required. Reference's streaming synthetic tool results and provider-specific recovery are separate behaviors; no equivalence or whole-A01 closure claimed.

### A01 · 有界交付范围复核（2026-12-05）

参考 query.ts:553–558（实际工具块决定续轮）、1011–1051（取消）、1065–1182（上下文溢出与媒体恢复）、1185–1265（输出截断恢复及不将模型错误交给 Stop）、1267–1357（Stop/终止）、1382–1520（工具结果与取消）、1705–1728（轮次限制）。共享 Core 与默认 CLI/Gateway 已具备正常模型/工具/结果循环、序列化多工具、预算、Stop 反馈、终态、同 Run 恢复；复用既有集成及 PostgreSQL 证据。不同 Host 的持久化/调度不要求照抄本地 while loop。剩余 A01 交付聚焦模型终止状态和有界截断恢复，以及精确候选验收；不扩张到 B01 压缩、B04 并行工具、C01 provider 特有 fallback、A05 兼容退役。引用源码中的实验开关和内部产品能力不作为必做清单。

本候选接入共享 assertModelResponseComplete，CLI 单轮/流式及 Gateway 拒绝非成功结束状态及无工具的 tool-calls，允许 stop 带实际工具调用（符合参考的工具块信号）；Gateway 明确不把该错误当网络重试。拒绝截断是第一道正确性边界，不等于参考有界续写已实现。新增 adapter 回归未运行；还需真实入口验证拒绝不产生成功终态及受控续写（使用既有持久化边界，避免重放工具）。不宣称完整 A01 已验收。

### A02 Runtime · 交付范围与首个生命周期修复（2026-12-05）

基线 main `5b3ffbf2c330ec2094fec51a39364342cd572758`，A01 与 R02 已由所有者关闭。A02 的交付是共享 Run 状态机、控制、单 owner、终态和取消围栏；复用 AgentRuntime、runtime-contract、GatewayCoreLifecycle、run-ownership、run-cancellation 与 CLI 现有文件事件和会话锁。参考 QueryEngine.ts:180–203,1158–1159 的每会话引擎与 interrupt，以及 query.ts:1011–1051,1485–1515 的取消退出；Ocean 的持久化 Run 和分布式租约属于自身架构，非参考直接等价。现有 Core 终态、CAS、未知效果 fence 与并发 PG 用例继续复用，不重写 Loop、权限、Hook 规则、Session 或 Recovery。对照生产调用链发现 Gateway continuation 被 UserPromptSubmit 拒绝时，仅将外部 Run 标为 failed，已有 Core 停留在非终态；利用同一 owner-fenced transaction 中既有 GatewayCoreLifecycle.modelFailed 同步 Core 终态，不改 Hook 触发策略。新增真实 PostgreSQL Worker 夹具：首轮 Stop 反馈后下一投递被拒，模型仅一轮，Core/Host 同时失败，终态重试拒绝。候选尚待 CI；不宣称 A02 完整验收。

A02 源码复审修复：参考 `restored-src/src/query/stopHooks.ts:282–293` 的 abort → preventContinuation，CLI 在 Stop verifier / feedback 异步边界判断取消并在提交回执前终止，已提交回执仍沿用原有恢复契约。Gateway ToolExecutor 终态错误在同一 owner-fenced transaction 中仅结算对应已准备 claim（不确定效果为 unknown），并通过既有生命周期接口结束 Core；未执行 proposal 不伪造回执，RunStep 按调用 ID 匹配而非误写其他 sibling。沿用已有 unknown 结果查询和禁止重放机制。真实文件与 PostgreSQL 回归覆盖取消、预派发拒绝、未知效果、查询回执及禁止终态重试。参考工具异常返回 is_error tool_result（toolExecution.ts:1695–1738），Ocean 的持久化终态一致性为自身契约；保留现有 Gateway 取消后显式 Retry 语义，不新增状态机。候选待精确 SHA CI；不宣称独立验收通过。

### A03 Session · 身份与隔离（2026-12-05）

基线 `9eac64962ea56ce6d3a706cd56f6893cf44d106f`，A01/A02/R02 已关闭。复用 CLI SessionStore、Gateway SessionService、既有消息父链、Session/Run 回执和跨进程锁。参考 `restored-src/src/main.tsx:1276–1305` 的创建前 session ID 唯一检查、`utils/sessionStorage.ts:401–412` 的现有记录检测、`utils/sessionRestore.ts:409–474` 的 fork 新身份/不继承 worktree。Ocean 不改 ID 格式、存储结构、续跑算法或 fork 策略。发现本地新草稿遇到既有无 revision 的旧记录时可覆盖，且首次 append 绕过已存在文件检查；在创建和既有跨进程锁下首次持久化拒绝 ID 冲突，普通旧记录读取/更新保持兼容。Gateway 按 SpaceService 已有成员契约补齐单会话元数据、历史、变更、删除、分叉入口的当前成员资格校验，不改用户全量删除或 Worker 所有权。新增旧格式/竞争草稿真实文件及 PostgreSQL HTTP 撤销/恢复成员资格回归。候选待精确 SHA CI 与完整模块验收；不扩大 A04/C05 或能力账本状态。

A03 分叉完整性复审：参考 `restored-src/src/utils/sessionStorage.ts:2069–2094` 的父链重建。参考读取损坏历史时允许返回部分 transcript；Ocean Gateway 显式创建持久 fork 不应将损坏历史无声当作完整分支，沿用已有 cycle 拒绝策略，对不存在或属于其他 Session 的父消息同样返回 409，并在创建新 Session 前失败。新增真实 PostgreSQL HTTP 缺失父节点、跨 Session 父节点、自环及修复后成功分叉用例。此为明确的产品安全差异，不复制参考 JSONL 的恢复算法；仍待精确 SHA CI。

A03 生产入口复审：Ink 已处理 `--resume/--continue`，readline fallback 却无条件创建草稿；非 print 位置参数查询入口也未转发两项选项。沿用 SessionStore 的现有加载/最近会话逻辑补齐两个入口，并让显式选择续跑的非 print Gateway 单轮查询使用既有 gatewayPrintSession（默认无会话的单轮 Gateway 行为不变）。参考 `restored-src/src/utils/sessionRestore.ts:432–451` 的恢复原身份。扩展真实 CLI 子进程与 loopback provider 夹具，检查非 TTY 启动恢复、continue、无额外会话文件，以及位置参数续跑的模型历史和同一持久 Session；Gateway 非 print 分支仍需独立执行证据。未重写会话或恢复机制，候选待 CI。

A03 参考身份契约：`restored-src/src/main.tsx:1275–1305` 与 `utils/uuid.ts:4–15` 支持新 Session 显式 UUID、普通 resume/continue 不允许替换身份、fork 可指定新 UUID。Ocean 原 SessionStore 已支持显式创建 ID 与冲突防护，但 CLI 无入口；新增本地 `--session-id`，复用新建、草稿和 fork 路径，在结构化多轮首次获得 Session 后清除新 ID 选项，避免后续轮误创建。Gateway 仍由服务端分配 ID；临时模式仍不接受显式持久身份，旧格式 ID 仍可读取。实际 CLI 子进程覆盖指定 ID、格式及冲突拒绝、指定 ID 分叉、原文件不变及历史传递。未宣称参考全部元数据/跨项目 picker/后台 Session 注册已等价；待精确 SHA CI。

A03 完整交付阻塞修复：参考 `restored-src/src/utils/sessionRestore.ts:409–474` 的交互 fork 新身份；本地 Ink/readline 共用 SessionStore.openInteractive，允许本地非 print fork，显式选择身份的 legacy 位置参数调用不再绕过 SessionStore。Gateway `ChatController` 会话绑定失败在流头前拒绝（兼容 Skill 和 Run 两条路径），分享新快照与接收者查找要求当前 Space 成员资格；保留已签发快照的既有读取契约及 owner 撤销能力，不自动改变既有公开分享。新增真实 CLI fork、PostgreSQL 撤销成员后禁止发布与聊天、两种 chat 模式以及分享服务回归。此为 Ocean Space 契约而非参考产品的服务端复制。候选待精确 SHA CI，尚未完成元数据与跨 Host 验收。

A03 Workspace fork 对齐：参考 `restored-src/src/utils/sessionRestore.ts:432–474` 的新 fork 身份及不继承原 Worktree 所有权，Ocean 保留源会话的项目绑定（Workspace ID、路径、配置快照），复用新建会话的校验，在 fork 写入事务内检查当前用户、active Workspace、精确 revision、配置和路径；拒绝过期、归属不符或不一致绑定，不能静默退回无绑定会话或升级快照。Workspace 配置里的 worktree.enabled 是配置意图，不是原会话的执行所有权；不复制原 Run、权限、技能、pin、project、任务等。真实 PostgreSQL HTTP 用例覆盖绑定保留、列表可发现、历史、过期/归档拒绝及源记录不变；尚待精确 SHA CI。未扩大 A03 到完整 Worktree 生命周期。

### 联合执行组织 · Phase C + D（2026-12-07）

保留 32 个模块及既有关闭口径。Phase A/B 已在 main 合并，C/D 由同一分支与 PR 联合推进，#168 为主线，#176 为独立产品验收入口。CD 分组不替代模块编号，不增加阶段或重复架构。

| 联合阶段 | 模块 | 交付边界 |
|---|---|---|
| CD01 Provider Architecture | C01–C03, D01 | 从实际模型、语音、向量消费者提取最小共享能力契约 |
| CD02 Runtime Infrastructure | C04–C06, D02–D03 | 复用真实执行、持久化、事件与生命周期依赖 |
| CD03 Product Assembly | C07, D04–D05 | 配置、产品 Profile 与真实 Host 装配 |
| CD04 Platform Acceptance | D06 | Ocean Code / Ocean / OLO 实际共享平台、产品级行为和隔离 |

先审现有实现，确认缺口后修改；不以未使用的供应商、框架或抽象作为交付目标。每组独立验收，所有模块按原关闭标准记录实际证据。参考 [GitHub REST references](https://docs.github.com/en/rest/git/refs#create-a-reference)、[Pull requests](https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request)，仅在统一分支提交，不绕过必需检查。
