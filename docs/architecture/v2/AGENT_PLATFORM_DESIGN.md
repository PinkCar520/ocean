# 01 · Ocean Agent Platform — Phase 0 架构设计

状态：设计草案，待独立评审（#168）。源码观测基线：`9c68bc45fe633dc3807ed5ff6ded9164b1b078ed`，已合并基线 `1b07a41637e45ad7a33bb8b8194c5a75bbe5df65`。本设计不是能力验收或生产上线声明。

**One Agent Core. Multiple Hosts. Persistent Sessions. Composable Capabilities.**

## 1. 设计范围与证据

本页只定义总体技术边界与迁移约束。[主线及32模块映射](./OCEAN_AGENT_PLATFORM.md)、[Core v2 交接](./CORE_V2_DEVELOPMENT.md)、[参考能力盘点](../../../migration/capabilities/coverage-audit.md)与[唯一能力账本](../../../migration/capabilities/manifest.json)继续有效，不在此重复维护状态。参考盘点已有文件清点与15领域静态映射，尚非逐行为验收。

| 当前源码观察 | 设计影响 |
| --- | --- |
| [AgentExecutionEngine](../../../packages/shared/core/src/agent-execution-engine.ts) 接受 AgentExecutionPorts，也提供 durable 模式；[runtime-contract](../../../packages/shared/core/src/runtime-contract.ts) 定义 Run 状态、工具事件、revision、replayRuntime | 扩展现有协议而非另建 Runtime；区分纯决策与 IO |
| [CLI Core](../../../apps/cli/src/llm/core-local-runtime.ts) 组装模型、文件事件、会话 transcript、权限、Skill 与本地工具 journal | CLI 是真实的 inline Host；journal 是副作用证据，不应以 UI 消息替代 |
| [GatewayCoreLifecycle](../../../apps/gateway/src/worker/core-lifecycle.ts) 在 fenced Prisma 事务中调用 durable Engine；[RunRunner](../../../apps/gateway/src/worker/run-runner.ts) 仍含 context、model、续投递等编排；[ToolExecutor](../../../apps/gateway/src/worker/tool-executor.ts) 负责审批与外部工具 | 不将队列/事务搬进 Core；逐项识别尚未共享的语义决策，不认定两端已完全统一 |
| [WorkerModule](../../../apps/gateway/src/worker/worker.module.ts) 真正注册 GatewayCoreLifecycle，但 ToolOutcomeReconciler 的 provider adapter map 为空 | 真实生产回执能力仍缺证据；不得用注入 fixture 替代 |
| [Desktop WorkspaceHost](../../../apps/desktop/src/main/workspace-host.ts) 连接 Gateway 并运行 utility process；[OLO AgentRuntime](../../../products/olo/OLO/Core/Agent/AgentRuntime.swift) 为 Swift 原生实现 | 不宣称两者已直接运行共享 TS Core；先明确客户端/执行节点角色 |
| 参考 `restored-src/src/utils/conversationRecovery.ts` 的 deserializeMessagesWithInterruptDetection 处理不完整工具历史和中断 | Ocean 保留更严格的持久工具回执边界；不直接复制参考历史过滤为副作用重试规则 |

## 2. 目标层级与依赖规则

```mermaid
flowchart TD
  P[Product Profile: Code / Ocean / OLO] --> H[Host composition root]
  H --> A[Harness capabilities and adapters]
  H --> C[Shared Agent Core]
  A --> K[Core ports / contracts]
  C --> K
  H --> I[Provider / execution / persistence adapters]
  I --> K
  K --> D[Shared data contracts]
```

箭头是源码依赖方向（调用时可通过注入的 port 反向发起 IO），不是服务部署关系。Core 不 import Nest、Prisma、Ink、Electron 或产品模块；Host root 负责把具体实现注入 Core/能力。Harness 不是另一套 Agent Loop。能力使用窄接口，不可依赖其他能力的内部实现。现有 @ocean/core 依赖 Node crypto 与 Node 文件系统等，不能仅凭 package 名视为浏览器或 Swift 可直接运行；先隔离真正需要跨语言复用的协议，不在 Phase 0 强制移动包。

| 层 | 权威职责 | 禁止 |
| --- | --- | --- |
| Product Profile | 声明启用能力、产品默认行为、交互/数据边界 | 越过 Host 权限授予工具 |
| Host root | 装配 ports、启动/释放资源、请求身份、取消、存储与调度适配 | 重写核心决策或自行放行未知副作用 |
| Core / Runtime | Run 状态机、模型决策校验、执行指令、完成/重试判定、事件重放 | 直接访问外部 DB/网络/UI |
| Harness | context、memory、planning、tools、permissions、skills、MCP、hooks 等策略和行为模块 | 竞争 Run 状态所有权、隐式授予权限 |
| Adapters | 模型/语音/向量、真实工具、持久化及传输 | 通过适配层改变公共语义 |
| Contracts | 跨进程/语言的数据与事件版本 | 依赖产品/Host 或存储实现 |

## 3. Core 运行协议与 Host

保留已有 inline 和 durable 两种执行方式。共享状态和决策必须一致，不要求相同调度实现。

- Inline：CLI 默认真实入口调用 Engine.run/resume；本地工具 journal、文件存储、模型流、终端审批由 ports 实现。临时/兼容模式应通过同样的决策与安全边界；保留不落盘语义，验证后退役旧 loop。
- Durable：HTTP Run 创建 → Worker/Outbox → RunRunner → Core plan/start/queue → ToolExecutor 审批/准备/派发/settle → 下一模型步骤/终态。Host 保留租约、事务、可靠投递和 HTTP/SSE；迁移重复决策而非将所有 Worker 代码塞入 Core。
- Desktop：优先作为 Gateway 客户端 + 可授权本地执行节点；无必要增加独立 loop。
- Embedded/OLO：先经版本化 API/event 协议使用平台，Swift 保留音频、动画、生命周期与本地设备适配。离线 Core 的跨语言/嵌入方案需单独证明必要性与安全，不在此预选 FFI/WASM 或重写 Swift。

每轮：准备受预算约束的 context → Core 决策是否允许模型 → 模型返回 validated decision → 持久化完整工具意图 → 每个调用独立校验/授权/claim → 外部效果 → 持久化回执 → 重放推进下一轮或完成。拒绝不执行；普通拒绝与显式中断不同。取消和 retry 不能使未知或已成功调用重放。宿主调度可并发但必须遵守核心依赖、预算与权限。

## 4. 能力装配（目标接口，不是当前代码）

先复用 AgentExecutionPorts、RuntimeEventStore、RuntimeHost、ToolAuthorization 等已存在的窄契约。以下仅是描述装配所需的最小元数据；B06 首个真实双端切片证实后再决定是否抽成公共类型。

```ts
type CapabilitySpec = {
  id: string;
  version: string;
  requires: readonly string[];
};
type ProductProfile = {
  id: 'ocean-code' | 'ocean' | 'olo';
  capabilities: readonly string[];
};
// Host composition root resolves concrete ports, validates dependency
// graph and policy, then initializes actual consumers; no generic
// service locator in Core and no automatic execution on discovery.
```

装配语义：启动时验证依赖缺失、重复、循环、版本与 Host 支持；按依赖顺序初始化，失败逆序释放，停机取消活跃 IO。Run 固定与行为相关的能力/来源版本和配置引用，恢复不隐式更换行为；实时权限变更仍须重新授权，不能用旧快照绕过。秘密不进入 profile 或事件。用户设置/Skill/插件只能收窄允许范围，不能扩大管理员、租户、工作区或产品约束。Profile 必选能力缺失时拒绝启动/执行；可选能力降级必须显式且可观察。热更新、市场、通用插件加载器不是 Phase 0 的先决条件。

B06 切片：CLI loader/core-session-skills 与 Gateway selected-run-skills/import/sync 来源 → 统一最小 Skill metadata/规则/来源摘要 → 实际模型可见工具集与调用时再次授权。保留未声明 allowlist 与显式空 allowlist 的区别；多项约束取交集。先在现有 #167 的 Skill 导入证据上补发现、激活和作用域，再验证共同契约，避免重复重构。下一真实消费者（例如 Memory）只有证实共享生命周期需求才复用通用装配。

## 5. 状态与数据所有权

| 对象 | 权威与约束 |
| --- | --- |
| Principal / tenant / workspace | Host 鉴权与持久边界；绝不能相信模型或客户端提供的主体 |
| Session | 对话历史与配置归属；多个 Run 可属于一个 Session，分叉另有身份 |
| Run | 固定 runId/sessionId；一个活动 owner，revision/lease fencing；Core 事件决定合法状态 |
| RunStep / ToolInvocation | 稳定调用 ID、输入摘要、工具名与执行目标；先持久化 claim 再效果 |
| Receipt / Outbox | Host 事务内同步可提交事实；外部副作用不是数据库事务的一部分，未知结果查询协调而非盲重试 |
| Transcript / Summary | 原始对话与持久回执保留；摘要是派生投影、有来源与预算，不作为授权事实 |
| Capability binding / Memory | 能力配置版本、数据来源、作用域及删除策略明确；个人上下文图在后续主线 |

继续使用本地文件与 Gateway PostgreSQL 两种适配，不新增持久化框架或复制第二份状态账本。现有 Core RuntimeEvent 与外部 RunEvent/RunStep 投影需要逐条校验一致性；不能要求所有 UI 使用内部事件。兼容事件 schema 变更采用扩展 → 读取兼容 → 回填/切换 → 验证 → 退役，保留升级与回滚测试。

## 6. 安全与恢复不变量

1. 调用的 principal、tenant、workspace、Run/调用 ID、输入摘要、policy version/expiry 与审批匹配；执行时重验，默认拒绝不可证明的路径、权限、结果。
2. 工具声明、Skill、MCP、外部文档和模型输出均不构成授权；路径及 symlink 检查发生在实际执行边界；终止/撤销后的任务不得派发新效果。
3. 共享工具结果不等于全局共享数据：Memory、MCP token、文件、子任务必须遵循身份及作用域；子任务不扩张父任务权限。
4. 崩溃后读取 durable events + journal + transcript + outbox；已成功复用、明确未开始按既有协议决策、未知挂起/拒绝原任务继续，只有可信 query-only 适配可协调。无工具继续对话使用显式独立 fork。实际外部 provider、断电、文件锁与非合作写入竞争单列验收。
5. 保持现有 fail-closed CI、隔离测试、凭证最小权限，不将生产服务当故障注入环境。

## 7. 产品配置边界

| Product | 共用 | 差异化装配目标 |
| --- | --- | --- |
| Ocean Code | Core / Session / Context / Permissions / Tools / Provider ports | 代码上下文、项目记忆、研发工具、终端执行 |
| Ocean | 同上 | 通用服务、工作生活上下文、按需语音 |
| OLO | 同上（真实接口接入待验收） | 语音/动画入口、个人/环境上下文适配、设备执行、分级自主；旧 UI 仅内部审计 |

02 Personal Context、03 Proactive Agent、04 Ambient AI 不提前实现于本阶段。01 只提供可复用的通用能力及装配接点。

## 8. 迁移切片与设计验收

保持当前 monorepo、@ocean/core 与 contracts；逻辑边界先于物理包拆分。复用 docs/architecture/v2 索引，历史 ADR 继续有效；本页为候选决策，待独立评审后登记正式 ADR。无需为32个模块创建32个 Issue。

| 顺序 | 切片 | 接受证据 |
| --- | --- | --- |
| 0 | 核实参考清单、实际入口/兼容路径、依赖与账本映射 | 精确 SHA、源路径、可重现差异；未审不误标 |
| 1 | A01/A02/A04/A05 + B04/B05 P0 | 同一真实 CLI-local/Gateway Worker fixture 验证拒绝/审批、取消、恢复、幂等、终止轨迹；外部真实回执另测 |
| 2 | B06 + 最小 D01/D04 | 复用 #167，真实 CLI/Gateway 的 Skill 来源/激活/约束与模型/执行边界，保留历史行为 |
| 3 | 按核实缺口推进 B01–B13/C01–C07 | 每模块三维验收；无实际消费者不抽象；兼容退役有测试 |
| 4 | D02/D03/D05/D06 | 多产品/Host 真实装配、依赖负例、资源释放、策略隔离及持久恢复 |
| 5 | 独立验收 | 精确 SHA 的 Quality Gate/相关产品 CI、独立 review，逐项与唯一 manifest 对齐；不虚报 equivalent |

Phase 0 设计门禁：确认上述职责、依赖、状态所有权和安全不变量；评审真实源码证据与 legacy 路径；明确每个模块的参考适用性、真实消费者及迁移删除条件。当前仅完成代表入口核对与设计草案；尚未独立评审、全量逐行为对照或证明所有依赖方向。不要把设计草案或 CI 通过视为平台完成。
