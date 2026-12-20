# ADR-010 · Ocean 采用 Agent-first，停止独立演进 AGP

**Accepted · 2026-12-12**　决策已采纳，迁移与验收待执行。

[主线 #168](https://github.com/PinkCar520/ocean/issues/168) · [集成 PR #178](https://github.com/PinkCar520/ocean/pull/178) · [平台设计](../v2/AGENT_PLATFORM_DESIGN.md) · [研发范围](../v2/OCEAN_AGENT_PLATFORM.md)

## 决策

Ocean 由 One Agent Core 统一管理任务执行、暂停与恢复。Agent 根据目标和反馈选择下一步，运行时执行授权规则。停止扩展 AGP 独立协议，不再为新功能增加 AGP 专属字段或执行入口。已有使用方通过验收后再退役。

CLI、Web、Desktop 共享同一套语义。Manual 和 Auto 决定操作如何授权。Plan 是两种策略都可使用的任务规划能力，由用户显式要求或 Agent 根据任务复杂度、风险与不确定性选择。用户要求“只做计划”时，生成计划后停止。批准计划不自动授予工具权限，Auto 也必须遵守强制审批与禁止规则。

## 背景与取舍

2026 年 4 月的 [AGP 1.0 草案](https://github.com/PinkCar520/ocean/blob/e6fbbbec1f1a2fe6750010927ef8e729da556836/agents/agp/spec/AGP-1.0.md) 将企业 SOP、工具范围与审批写进技能定义。6 月的 [Interactive 扩展](https://github.com/PinkCar520/ocean/blob/e6fbbbec1f1a2fe6750010927ef8e729da556836/agents/agp/spec/AGP-Interactive-1.0.md) 增加了交互挂起和恢复。

| 方案 | 谁决定下一步 | 适用范围与代价 |
| --- | --- | --- |
| Workflow-first | 流程引擎按节点和条件调度 | 固定业务流程容易复现，例外路径需预先设计 |
| AGP | 模型参考 Markdown SOP，Manifest 声明约束 | 便于分发企业流程，专属交互与权限语义需要额外维护 |
| Agent-first（采纳） | Agent Loop 根据工具结果调整动作 | 适合开放任务，必须在运行时强制执行关键业务约束 |

[修复禅道缺陷示例](https://github.com/PinkCar520/ocean/blob/e6fbbbec1f1a2fe6750010927ef8e729da556836/agents/agp/examples/fix-bug.agp.md) 用文字描述步骤，不能据此认定 Ocean 已实现 DAG 调度器。示例中的 git_add、git_commit 列在审批清单中，却未列在工具白名单中。迁移时应报告冲突，不能因要求审批就扩大可用工具范围。

## 能力归属与边界

| 现有能力 | 目标归属 | 必须保持的约束 |
| --- | --- | --- |
| SOP、业务知识 | Skills 与 Agent Loop | 可调整探索顺序。必须按序执行的业务操作由工具或业务服务校验前置条件 |
| allowed-tools | Tool System 与权限引擎 | 取宿主、会话与技能授权范围的交集，执行时复核 |
| requires-approval | 权限引擎 | 禁止优先，强制审批不可跳过，拒绝后不得执行 |
| inquiries、agp_intent_clarify | 共享交互契约与 AskUserQuestion | 收集参数和授予权限分开处理 |
| 挂起、恢复、审计 | Session、Checkpoint、Recovery | 决策绑定原任务与操作，重复回传不得重复写入 |
| 外部技能目录与清单 | 统一技能加载与配置 | 保留企业技能发现、来源和策略约束 |

允许通过工具或 MCP 调用确定性工作流。例如发布服务可强制执行审批和发布顺序，Core 跟踪调用结果与会话状态。宿主不得另建一套主任务调度、权限裁决或恢复机制。跨端契约沿用 [ADR-006](../v2/ADR.md)。

## 迁移顺序

1. 按基线 e6fbbbe 盘点 Gateway 的 [技能加载](../../../apps/gateway/src/skill/skill.loader.ts)、[提示词](../../../apps/gateway/src/runtime/prompt.composer.ts)、[工具注册](../../../apps/gateway/src/runtime/tool.runtime.ts) 和[交互管理](../../../apps/gateway/src/skill/interactive.manager.ts)。补查数据库 Manifest、文件技能、AGP_SKILLS_PATH、客户端消费者和未完成交互，记录现有行为。
2. 先迁移共享策略与交互契约，再切换三端。保留仍被普通 Skills 使用的字段。旧配置提供迁移说明，无法解析的限制应阻止相关操作并给出原因。
3. 对存量挂起任务完成迁移或安全终止，确认无活跃消费者后移除专属提示词、工具注册和旧配置入口。归档规范、示例、Schema 与验证器，更新旧架构说明，保留历史链接。
4. 如出现权限扩大、重复写入或恢复失败，停止切换，回退受影响的加载或交互入口。保留审计记录，禁止自动重放已执行的写操作。

## 退役验收清单

- [ ] 三端分别验证 Manual、Auto 下的简单任务、复杂规划和“只做计划”。确认规划不改变授权策略。
- [ ] 文件、数据库和外部目录加载同一技能，比较迁移前后的可用工具与审批结果。覆盖空白名单、冲突规则、拒绝和强制审批。
- [ ] 缺参时可澄清、取消、断线恢复。过期或跨会话答复无效，重复答复最多产生一次写入。
- [ ] 以禅道缺陷为例，验证修复、测试、提交与关闭。测试失败或用户拒绝提交时不得自动关闭缺陷。
- [ ] 检查动态注册、部署配置与历史会话，确认无 AGP 专属运行依赖。在主线账本附提交、测试命令、结果及未覆盖项后再关闭迁移。

权限模式与任务规划的详细决策见 [ADR-011](ADR-Manual-Auto-and-Plan.md)。
## 修订注记（2026-12-20，Williams 决定）

只有 todo 步骤声明这一块使用 AGP 协议格式（`protocol: AGP/1.0` + steps 清单 + 每步完成条件，见 `@ocean/contracts` todo 契约与 `parseAgpStepDeclaration`）。其余 AGP 语义（工具白名单、审批声明、交互挂起、独立调度）不复活，本 ADR 其余决策不变。步骤声明只管勾选判定，不授予权限、不拦截执行。
