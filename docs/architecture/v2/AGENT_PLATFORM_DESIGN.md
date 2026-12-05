# 01 · Ocean Agent Platform — Phase 0 架构设计

状态：独立源码复审要求继续修改，Phase 0 未退出（#168，见 §11.33）。初始源码观测基线：`9c68bc45fe633dc3807ed5ff6ded9164b1b078ed`，已合并基线 `1b07a41637e45ad7a33bb8b8194c5a75bbe5df65`。本设计不是能力验收或生产上线声明。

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

Phase 0 设计门禁：确认上述职责、依赖、状态所有权和安全不变量；评审真实源码证据与 legacy 路径；明确每个模块的参考适用性、真实消费者及迁移删除条件。已独立复审代表入口，当前接受范围与剩余阻断见 §11.33；未全量逐行为对照或证明所有依赖方向。不要把独立子项复审或 CI 通过视为平台完成。

## 9. Phase 0 详细设计：Core 决策与 Host 执行边界

观测基线：`1ccae75782ff1b263fddc97766ccb3804b6a0b58`。下述行号固定于该提交；使用源码而非历史报告判定。编号为设计/验证切片，不是第二份迁移账本。

### 9.1 已存在的执行契约和待核对边界

| 决策 | Inline CLI | Durable Gateway | 设计结论 |
| --- | --- | --- | --- |
| 模型调用前门禁 | Engine.execute 529–536：状态推进、prepareContext、model.next | RunRunner.ensureStepStarted 1161–1198：事务内真实 RunStep/Outbox 证据 → planTurn → Core startModel；289 先于摘要/模型请求 | Gateway 已有真实前置门禁，不能把 367–374 的模型返回后固定空列表误认成前置门禁缺失。CLI 与 Gateway 统一 readiness 语义仍须通过真实入口验证。 |
| 模型输出 | Engine.validateAgentModelDecision、完整 proposal | RunRunner 367–385 使用 driver 处理返回值，拒绝混合 inquiry/delegate 批次 | 模型输出与前置 readiness 分为两个决策入口；不以虚构的空 Host 状态充当持久事实。 |
| 普通工具批次 | Engine 592–642：完整意图持久化、顺序 dispatch、ToolRuntime、transcript、activation | RunRunner 1119–1140：普通批次 queueTools 与 outbox/RunStep 同事务；ToolExecutor 执行与结算 | 保留两种调度方式；要求等价 proposal/claim/receipt/terminal 语义，不强制相同 IO。 |
| 异步询问与委派 | CLI activate/delegate 等经工具适配；询问入口需另核实 | RunRunner 381–385、1119–1140：inquiry/delegate_task 专用协议，绕过普通 queueTools；inquiry 写 waiting_for_input | 这是明确的待审分支，不直接判定为安全漏洞。先证明等待、恢复、取消、结果回填的完整事件轨迹，再决定复用何种 Core 指令；不能只改一个 queueTools 条件。 |
| 未知效果 | Engine 483–503 与 CLI core-local-runtime 77–107：持久事件及 transcript/journal 核验 | WorkerModule 的生产 outcome adapter map 为空；Host 负责事务与可信 query-only 查询 | 两端保留 fail-closed；真实外部回执/断电仍是独立证据缺口。 |

源码：[Engine](../../../packages/shared/core/src/agent-execution-engine.ts)、[CLI Core](../../../apps/cli/src/llm/core-local-runtime.ts)、[RunRunner](../../../apps/gateway/src/worker/run-runner.ts)、[ToolExecutor](../../../apps/gateway/src/worker/tool-executor.ts)。

### 9.2 决策—事实—效果协议

拟定职责（优先沿用现有 AgentExecutionDriver 与 RuntimeEventStore，不创建第二个 driver）：

- Host 提供可核验事实：run/session identity、revision/lease、取消、未结工具、待投递、持久 model decision、已结回执。事实与派发意图在同一 owner/fence 下核对，过期事实不得授权新效果。
- Core 计算有界指令：call_model / wait_for_host / dispatch / complete / cancel / fail 或 retry；询问和委派专用协议是否需要新增 wait 指令，由真实轨迹决定。错误或未知输入不得退化为 call_model。
- Host 执行指令：先提交可原子持久化的状态，再发起 IO；结果返回 Core 更新状态。SSE/日志只是派生观察，不能代替工具回执。区分已提交意图与实际调用，不承诺外部效果与数据库事务的原子性。
- 预算/上下文/Hook 是 Harness 行为；Core 决定何时调用这些 ports 与是否可推进。权限拒绝不能被 Hook、Skill 或 Profile 覆盖。模型返回后再次检查取消和 owner，不能把前置检查当永久授权。

### 9.3 A01/A02/A04/A05 验收与退出条件

复用现有真实 CLI 子进程、HTTP→PostgreSQL→Worker、native/browser acceptance；先写能重现差异的测试，再迁移实现。归一化轨迹只忽略时间、Host 特定投递 ID 等非语义字段，不忽略拒绝类型、调用身份、效果数量或终态。

| 场景 | 必须证明 |
| --- | --- |
| 零工具、单工具、两工具 | 同类决策、完整 proposal、各效果次数及终态；不以 stdout 字符串相等代替 |
| 模型前存在未结工具/投递 | 包括摘要 provider 在内的模型调用均不得开始；取消优先 |
| 普通 deny / deny+interrupt | 拒绝零效果；普通拒绝可反馈模型，显式中断取消且新 prompt 按会话规则运行 |
| 进程退出于 proposal/claim/receipt/transcript 边界 | 原 Run 身份稳定；可证实回执只读复用，未知效果不重放；工具禁用分叉具有独立身份 |
| Inquiry / delegate_task | 正常等待、答案或子任务回填、父取消、重复投递、崩溃恢复、混合批次拒绝；专用路径与普通工具协议的差异有记录 |
| 临时/兼容 CLI、Gateway 旧直驱 | 真实入口清点、默认配置与显式启用路径；临时模式不落盘且保持授权/取消语义；兼容退役需行为回归、用户迁移与回滚说明 |

独立审查实际调用链及精确 SHA；对外部真实 Provider、非合作文件竞争和硬断电另列证据。未完成之前不提升 CAP-GATEWAY-E2E 或其他状态。

## 10. Phase 0 详细设计：B06 Skills × D01 最小装配切片

### 10.1 参考行为与 Ocean 当前差异

参考 `restored-src/src/skills/loadSkillsDir.ts` 237–264、317–398：frontmatter 包含 allowed-tools、version、invocation flags、hooks、fork 等；构造 prompt 时非 MCP 来源允许受控 shell 插值，MCP 来源跳过该执行；allowed-tools 可进入 command 级 allow rule。此处仅是源码证据，尚未运行参考实现。Ocean 有意采用更保守的约束：Skill 只能收窄工具集合或追加审批，不因声明自动授权，不照搬 shell 插值或参考产品的授权语义。其他字段按真实需求与参考入口逐项决定适用性。

| 已核查入口 | 事实 | 待验收/设计缺口 |
| --- | --- | --- |
| CLI loader 22–49、162–196 | YAML normalizeTools 去重/trim，保留 undefined 与 []；native 目录优先，同优先级冲突隔离，共享 resolveSkills | 与 Gateway exact-name 校验、历史字符串格式有差异；不能直接替换 parser 导致兼容回归 |
| CLI core-session-skills 1–62 | 目录 catalog 为发现权威，成功 activate_skill 的 name/sourcePath 绑定；从 transcript 配对恢复并读取当前 catalog | activation metadata 无来源版本/内容摘要字段；旧 activation 在新 Run 或未记录 activation 的恢复窗口中可能读取新版本，须用真实编辑/重启测试确认 |
| Engine 468–481、505–516、622–642 | activeSkills/skillToolConstraints 约束执行，policyVersion 含约束；activation 发生在 transcript 持久化之后 | 已记录同一 Run 约束与跨 Run 重新发现需分别验证；现有 activation port 未携带 requiresApproval 或版本字段，不能由此断言 CLI 全链路没有审批约束 |
| Gateway selected-run-skills 1–84 | owner/public 可见性，拒绝歧义，取选中 Skill 内容和 manifest；allowlist 交集、审批列表并集；Run 固定 guidance | 当前输出无统一 Skill binding/source digest；Gateway 与 CLI 的发现/激活模式不必相同，但有效约束、持久语义需要共享 |
| Gateway RunRunner 279–285、ToolExecutor 201–244 | 选中 guidance 用户权威；Run toolNames 与实时权限共同阻止派发；skill approval 参与现有授权流 | 验证 provider 可见工具、实际派发与授权重验一致，测试审批规则变化及别名，不把声明当执行许可 |

源码：[CLI loader](../../../apps/cli/src/skills/loader.ts)、[CLI activation](../../../apps/cli/src/skills/core-session-skills.ts)、[Gateway selected Skills](../../../apps/gateway/src/run/selected-run-skills.ts)、[Gateway policy parser](../../../apps/gateway/src/skill/policy-tool-list.ts)。

### 10.2 最小候选契约

不是实现代码，不预先创建通用 Plugin/Capability 框架。先从现有 SessionSkillActivation、RuntimeEvent skill.activated 与 Gateway metadata 提取共同事实：

```ts
type SkillBinding = {
  id: string;                 // adapter-scoped stable identity, not display name
  source: string;             // normalized provenance; verified by Host
  revision: string;           // content/policy version or canonical digest
  allowedTools?: readonly string[]; // absent = no extra restriction; [] = deny all
  requiresApproval?: readonly string[]; // additional requirements, not grants
};
```

revision 必须由 Host 在读取经过授权的原始内容与规则后生成，不信任模型、客户端或 Skill 文本声明的 hash；规范化编码、版本边界及存储位置需在实现切片中确定。历史记录无 revision 时不得伪造；已有 Run 的旧约束保留，无法证明旧内容时给出显式重新激活/迁移或安全拒绝，不默默换成更宽的规则。

共同纯策略计算：
- 有效 allowlist 是实际 Host 工具集合与所有**已声明** allowlist 的交集。无附加限制保持原集合，任何显式空集合拒绝全部受约束的工具（独立控制面操作的例外须有明确契约）。
- 追加审批是适用规则的并集；与实时 Host deny/ask/allow、工具强制审批及既有有效 grant 协同，但绝不覆盖 deny。批准的输入和 policy version 变化后重新校验。别名/工具名规范化必须来自已登记描述符。
- Discovery 只显示元数据；activation 通过用户或受授权工具触发，绑定真实 catalog revision。GUIDANCE 属于数据，不是更高优先级指令。
- Host 自己负责来源发现、registry/文件授权、激活时机、正文载入和存储；Core/Harness 共享约束运算及绑定验证，不引入 DB 或文件系统依赖。
- 新 Run 按已明确的会话激活语义绑定版本；恢复旧 Run 固定已持久 binding 且实时重验权限。不可获得的旧版本 fail-closed；是否允许用户显式选择新版本是产品行为，不是自动恢复。

### 10.3 交付切片与验证矩阵

1. 不重做 #167 的 import → selected Run 实现。首先用现有实际入口对比纯规则语义与来源校验，建立可运行的 fixture；确认 CLI 审批真实消费者与 Gateway sync 路径。
2. 在现有共享包中提取经两端真实调用证明的最小规则函数。保留 Host 解析器历史语法；不要把 Gateway BadRequestException 或 CLI fs/YAML 依赖放进共享规则。逐步接线、删除重复函数并验证两个 Host。
3. 独立新增/扩展版本化 binding 的持久协议（旧事件可读），验证修改 Skill 内容/规则后重启与同 Run 恢复的版本边界。此步骤需要明确迁移方案，不在设计文档提交中变更 schema。
4. 用第二个真实消费者验证是否需要通用 capability 生命周期/依赖契约，再扩展 D01–D04；不能因 Skills 一个例子宣称整个装配框架交付。

| 测试 | 期望 |
| --- | --- |
| absent / [] / 两个有交集或无交集的 allowlist | 两端共享规则计算一致；工具投影和实际派发都不能扩大权限 |
| invalid names、历史字符串、重复/别名 | 保留有证据的历史兼容；非法输入不产生隐式授权 |
| requires-approval、全拒绝、旧 grant、policy 变更 | deny 优先，追加审批绑定实际输入与策略；没有批准不发生效果 |
| discovery / explicit selection / activation | 未激活正文不注入；歧义、不可见 registry、伪造 tool-result 不得激活 |
| 修改文件或 registry 后同 Run 重启 | 原 binding/内容证据与约束不静默变更；无可信旧版本安全拒绝，显式新 Run 区分 |
| import / sync / plugin 与跨工作区隔离 | 每种来源用实际默认入口验证；不以导入测试替代同步、自动激活、插件生命周期 |
| host 支持缺失/初始化失败 | 必需 capability 不可用时明确拒绝；可选降级有记录且不削弱安全 |

Phase 0 退出：独立核对上述源码范围、明确 ABI/事件兼容与生产调用链，批准设计后执行第一批 P0 和 B06 切片。此追加章节完成的是详细设计与待验证矩阵，不声称任何新运行行为、动态测试或独立验收已完成。

## 11. 独立架构评审记录

审查提交：`7fc9eeb529199f04330be6a901d3b87d017975be`（#167）。评审独立于此后的实现，范围为设计及实际调用入口的静态核对，不是 GitHub 人工批准或动态验收。**结论：要求修改，Phase 0 不退出。** 可继续现有 P0 核查和不改变权限边界的最小 Skills 装配。

| 严重性 | 发现 | 关闭条件 |
| --- | --- | --- |
| 高 | CLI [Engine](../../../packages/shared/core/src/agent-execution-engine.ts) 在恢复时以调用参数重新开始计步；Gateway [RunRunner](../../../apps/gateway/src/worker/run-runner.ts) 按已持久化的成功模型步骤计数。现有设计没有定义同 Run 的预算权威。 | 用真实双 Host 测量首次执行、最后允许轮次、持久回执后恢复；区分失败的 provider 尝试与成功模型轮次。明确恢复时参数的作用及预算耗尽后原 Run 的行为，再提出统一契约。先不改变运行语义。 |
| 高 | CLI 把完整工具表交给模型，再在执行时检查 Skill 约束；Gateway 在模型请求前过滤并在执行时复验。CLI 历史激活按当前目录解析，来源版本未持久化。 | 将模型可见性和派发分别验收，明确激活等控制面操作的例外及多次激活顺序。对编辑后的同 Run 和历史无版本记录分别验证；无法证明旧内容和策略时不自动换成更宽规则。共享交集函数不关闭这项发现。 |
| 中 | Desktop [WorkspaceHost](../../../apps/desktop/src/main/workspace-host.ts) 注册 Gateway 并装配 utility process，不是第二个 Core。[OLO Swift 根视图](../../../products/olo/OLO/App/RootShell.swift) 装配本地运行时和可选同步；[OLO Python repository](../../../products/olo/services/api/src/olo_api/repository.py) 默认 PostgreSQL 持久化捕获意图，显式 memory 模式另有本地运行时。 | 保留两种 OLO 路径，各自标注决策、持久化和效果执行责任；不可将任一视作共享 Core 接入证据。兼容矩阵分别验收 CLI 临时模式、`OCEAN_AGENT_CORE=legacy` 和 Gateway `CHAT_USE_RUN=false`，包括回滚和用户迁移，再考虑退役。 |

评审确认 Gateway 的持久化前置门禁在摘要和主模型请求之前，且生产回执查询适配器仍未注册。不得把这一观察、合成回执或 CI 自动通过解释为完整架构验收。

### 11.1 最小装配实现的范围

本切片只复用现有 Core 包的 Skill 规则，不新增通用注册器。CLI Engine 在真实派发前调用共享 `skillScopesAllowTool`；Gateway 从 registry 解析选中 Skill 后，用同一规则收窄 Run 的工具候选集，Worker 仍走既有授权与派发校验。保留未声明、显式空列表、交集和已有审批行为；不改变前端语法、历史记录、审批策略或生命周期。CLI 仍未按 Skill scope 收窄 provider schema，本切片不宣称等同于 Gateway 工具投影或已完成版本化 binding。

复现入口：[默认 CLI 子进程](../../../apps/cli/src/llm/core-cli-skill-scope.integration.spec.ts) 使用隔离目录和 loopback 模型运行发现 → 激活 → 读文件，校验正文只在激活后进入请求、空 scope 拒绝读取；[CLI 恢复测试](../../../apps/cli/src/llm/core-local-runtime.integration.spec.ts) 覆盖限制在下一 Run 的恢复；[Gateway PostgreSQL Worker](../../../apps/gateway/test/worker.postgres.e2e-spec.ts) 覆盖 absent／空／有交集／无交集、模型可见工具和未批准零效果。账本不变，切片和架构关闭仍需对新提交复审。

### 11.2 CLI 模型可见工具切片（待精确提交 CI 和独立复审）

基于 1ebf332 的现有共享 scope 规则：Engine 每次请求（包括恢复后）读取持久 Runtime 的 skillToolConstraints，通过可选 AgentModelRequestPolicy 传给现有非流式/流式 CLI model ports。两种 AI SDK adapter 保留历史定义，使用 activeTools 计算当前 provider 请求的交集；无约束不改变默认工具集合，显式空集合不暴露任何工具。现有 ToolRuntime 独立实时授权不变，无 activate_skill 特权例外。Gateway 已有 Run toolNames 投影，未重构其执行路径。

测试新增两种 adapter 的交集/空集合断言、Session 恢复后的模型请求策略断言，以及默认 CLI 子进程 provider 实际工具列表与遵守/恶意忽略空 scope 的两种行为验证。CI 尚待运行；此切片不关闭版本绑定、同 Run 预算、追加审批和普通拒绝语义差异，不调整 manifest 状态。

### 11.3 同 Run 轮次预算（首个实现切片，待 CI）

新建 inline Run 在既有 run.created 事件中记录原始 modelTurnLimit；恢复从经验证的事件历史计算已接受模型决策边界（calling_model → validating_tools / persisting_results / completed），不把未取得决策的 provider 尝试或压缩请求算作轮次。收到有效决策并进入工具验证即保守计费，即使后续 proposal 或 transcript 持久化失败。恢复时限额不超过原始上限；若旧记录无上限，则仅以当前/默认限额和已记录轮次约束，不伪造历史配置。旧事件可读；旧版本运行器不会实施新增限制，回滚需单独评估。

Gateway 继续以持久化 succeeded model_call RunStep 计数和现有配置/请求/子任务上限计算，双方共享 hasModelTurnBudget 判定。未改变 Gateway 的 Run 配置持久化、异步工具协议或计数边界，尚未声称同 Run 轮次预算完全等价。新增 Core 事件重放测试与 CLI 文件存储、真实工具 journal、transcript 故障和新 SessionStore 实例恢复的 1/2 轮边界回归；恢复传入更大的上限也不能追加预算。下一步验证 Gateway 实际入口的边界及配置变化、提交决策计费差异与旧版本回滚。能力账本状态不变。

### 11.4 CLI Skill 来源版本切片（待 CI）

保持正文按需加载：正文单独修改可重新读取，但元数据变化必须重新发现，不把新正文与过期工具/审批声明组合。生产 activate_skill 读取一次正文，生成 host-derived SHA-256（版本域、发现身份/来源/路径、描述、allowlist、追加审批声明、兼容字段、正文），随真实工具回执持久化；恢复核对正确配对的调用、回执及当前已授权目录版本。无法证明版本、来源消失或内容/策略变化时拒绝该会话自动恢复，提示开启新会话；旧无版本回执没有安全回填依据，因此不猜测旧权限。Core skill.activated 兼容新增可选 skillRevision，拒绝同 Run 已绑定版本变化/降级。现有实时授权不变，未授权模型输出不能提供规则。该严格旧会话恢复行为需要独立评审与升级说明；尚未统一 Gateway 版本化 binding、完整 CLI 追加审批或运行全量参考验收。不更新 manifest 状态。

### 11.5 Skill 追加审批（首批双 Host 规则接入，待 CI）

Core 从激活事件重放 Skill 追加审批名单，CLI 发现目录提供声明，现有 ToolRuntime 在 allowlist 与 live Host deny 通过之后才将命中的额外声明提升为 ask；不得将 Skill 声明当授权。审批仍绑定原有输入及策略校验，缺少审批 Host 默认拒绝。Gateway 在既有别名与 Run metadata 授权入口复用同一纯判定函数，不改变既有 session grant、hook 或 SDK 流程。Core 同 Run 已绑定版本不允许借相同 revision 替换来源、allowlist 或追加审批；旧无版本事件仍可读。新增 CLI 文件存储实际工具执行与新 Run 恢复测试、Core 版本化策略回归。此切片不证明 Gateway 历史授权缓存与 CLI 的审批体验等价，也不完成 Gateway 来源版本绑定；未修改 manifest。

### 11.6 Gateway 持久化 Skill binding（待 CI 和复审）

复用已有 Run 创建事务中的 registry 可见性、guidance 冻结和权限投影。Core 导出 SkillBinding 与有版本域的摘要计算；CLI 保留原 v1 摘要字节序列。Gateway 在 server 生成的 selectedSkillBindings 记录 id、registry 来源、slug、版本、allowlist 与追加审批。输入中的同名字段不可信，先剥离。Worker 模型与工具入口校验保存的 binding、guidance、有效工具子集及审批并集；重试不读取被修改的 registry。旧 Run 无 binding 时保留原有 frozen metadata，不虚构版本。摘要是内部一致性证据而非签名或对数据库恶意写入的防护。新增 metadata 负例以及已有真实 PostgreSQL provider continuation 重试测试的版本稳定性断言；未宣称 CLI/Gateway 生命周期完全相同或迁移账本能力等价。

### 11.7 精确基线复审与跨 Host 回归

独立复审的生产源码基线为 `87585cbe49847efb38a1543e01333078bde9d560`。**仍要求修改，不退出 Phase 0，不视为 GitHub 人工批准。** 已有 CLI/Gateway 模型投影、派发校验与 Skill 版本接线；本轮不重复实现，也不将上述能力状态上调。

- **A01：** [真实跨 Host 回归](../../../apps/gateway/test/worker.postgres.e2e-spec.ts) 通过编译 CLI、隔离 PostgreSQL Worker 和回环模型，覆盖新 Run 的最后一轮、已提交只读工具回执后 CLI 重启保持原 Run 和预算、及 Gateway 同 Run 传输失败不算成功步骤。复审另发现文本／Stop-hook 反馈先写 transcript，再进入已计数状态；写入失败后该决策仍可能被重取。工具决策则在验证阶段已计入。关闭前需定义「已接受」与「已提交」的计费点，并对两端补最终文本、反馈写入失败、完成标记写入失败的恢复验收。
- **B06：** [真实 CLI Skill 版本回归](../../../apps/cli/src/llm/core-cli-skill-revision.integration.spec.ts) 覆盖已激活版本发生变化后不向模型发送恢复请求，新会话显式激活能取得新版。当前旧 CLI 激活回执缺版本时自动续聊拒绝，Gateway 兼容旧已冻结 metadata；不能视为同一种迁移语义。关闭前须阅定旧会话迁移提示、未激活旧会话与未变版本同 Run 的回归，以及 Gateway 实际执行入口的老记录与撤回边界。

### 11.8 R01：Runtime 身份字典加固（待 CI 与独立验收）

基于 af9709e 的独立验收：参考 restored-src/src/skills/loadSkillsDir.ts 使用 Map/Set 管理发现、去重与动态 Skill 身份。Ocean 保留现有 RuntimeSnapshot Record 契约，以无原型字典承载 pendingTools、queuedTools、skillToolConstraints 与追加审批，避免普通对象继承属性导致身份冲突或约束丢失。新增 Core 重放/工具 claim/settle 特殊身份回归及默认 CLI 子进程真实 Skill 激活、模型投影、恶意回传隐藏工具的零效果断言。不改变事件格式或 Skill 名称语义。参考目录根 LICENSE/package.json 在当前源码基线无法取得，未直接复制参考源码，仅借鉴其身份索引设计。此切片不关闭 R02 审批缓存、R03 轮次提交边界或 Phase 0，不提升能力账本。

### 11.9 B06/B05：Skill 激活权限规则迁移（待 CI）

直接核对参考 `restored-src/src/tools/SkillTool/SkillTool.ts:443–575` 和 `restored-src/src/utils/permissions/permissions.ts:1157–1315`：Skill 名称精确匹配、显式 `:*` 前缀及规则前导斜杠规范化；拒绝和明确询问优先于允许。迁入共享 permission-policy 的 activate_skill 参数匹配，实际 CLI 工具适配器复用已有 deny/ask 门，并增加拒绝时不读取正文的回归及两端策略适配器对照。参考源码未直接复制（授权许可未确认）。本切片不将 Skill allowed-tools 自动转为授权规则，也不声称 Gateway registry 选择已经接入同等激活审批；持久化、版本授权及 command 来源权限仍须独立设计和验收。账本不变。

### 11.10 B05：权限规则更新语义迁入 Core（待 CI）

对照 `restored-src/src/utils/permissions/PermissionUpdate.ts` 的 add/replace/remove/setMode 和 `permissionRuleParser.ts` 的规则内容转义、整工具规则规范化；将 CLI 私有更新解析及纯 reducer 迁入共享 permission-policy，CLI 保留文件锁、持久化目的地权限、托管设置限制及缓存失效。删除等价的 Bash、Bash(*)、Bash() 规则仅作用于被授权的来源及行为，增加真实文件持久化回归。此切片未开放 session/cliArg 或目录授权更新，未改变 Skill command 来源授权，不宣称 Gateway 可持久化 CLI Hook 更新；能力账本不变。

### 11.11 B05：Session 授权上下文（待 CI）

参考 `restored-src/src/hooks/toolPermission/PermissionContext.ts:139–147,291–317` 及 `PermissionUpdate.ts:208–215` 对临时授权与持久化授权分离。复用 Ocean Core 的 SessionPermissionGrants，以精确参数、Session、当前策略指纹约束临时授权；CLI Native Ink 审批在提交前验证请求所属会话和策略，过期请求不写入 grant；生产 Ink Core authorization 使用相同会话 grant。新增外部策略变更、回滚不恢复已失效 grant、切换 Session、取消等回归。未开放参考实现的任意 session/command 规则注入；Skill revision 专属授权和 Gateway 一致性尚未验收，能力账本不变。

### 11.12 B05/B06：Skill 审批动态上下文（待 CI）

对照参考 SkillTool.ts:768–806 的 command 来源动态上下文及 PermissionContext.ts 的临时/持久授权区分，Core 从 durable skill.activated 事件构造包含身份、来源、revision、权限声明的 Run 作用域指纹，并传递真实 CLI 审批回调。CLI Native 与远程审批对 Skill 上下文保守采用单次审批；禁止将其写入通用 Session grant 或复用旧通用 grant，远程记录绑定独立指纹。新增 Core 执行和两个审批 Host 的回归。参考实现的自动 allow 注入尚未迁移，Ocean 继续保持 deny 与显式 ask 优先、Skill 不自行授予权限；Gateway Worker 已有独立绑定，仍需统一语义和验收。账本不变。

### 11.13 B05/B06：command 动态授权生命周期（待 CI）

对照参考 SkillTool.ts:768–806 及 permissions.ts:1157–1315 的 command 来源规则与优先级。Ocean 采用保守的显式 Native 审批：仅在版本化 Skill 已声明该工具且 Host 确认为默认 ask 的本地编辑工具上提供 command 授权；同一运行中相同参数、Skill 上下文和策略指纹可复用，终止/恢复时不持久化、不跨 Run。明确 ask、deny、managed policy、Skill 强制审批、工具安全门不被覆盖。与参考自动注入 allowed-tools 的语义仍有差异，Gateway Worker/远程授权及独立验收未完成，账本不变。

### 11.14 B05/B06：Gateway 与 CLI Skill 审批指纹统一（待 CI）

参考 PermissionContext.ts:139–147 及 SkillTool.ts command 上下文：Core 提供共享 Run 作用域指纹和 Host 命名空间，CLI 与 Gateway Worker 复用；Gateway 以已冻结并验证的 registry binding 及有效工具范围计算指纹，旧审批指纹失效。Skill 审批一律单次，不再从 Session grant 继承权限，执行前复核实时 Host 策略。新增真实 Worker 测试，覆盖版本变化、旧 grant、单次审批恢复和执行前策略漂移。Gateway 持久化 command grant 仍需独立审批协议及恢复验收，未实现参考自动授权，账本不变。

### 11.15 B05/B06：Gateway 自动 command Allow（待 CI）

对照 SkillTool.ts 的 command union 与 permissions.ts 的 deny/ask/safety 顺序：新建 Run 在全部选中 Skill 获得 Host 明确规则授权（不是只读/bypass/session grant）时，服务端冻结授权策略版本与 Skill binding；allowed-tools 进入 command union 而非工具范围交集，调用者 toolNames 仍是硬边界。RunRunner 在模型投影前校验，Worker 对默认 ask 自动授权并审计 command 来源，同一 Run 不同参数可匹配已授权的整工具规则。旧 Run/未获明确 Host allow 的选择仍按原有限制；撤销、托管限制、强制 ask/deny 不得继承。Gateway 目前只接受精确工具名，尚未完成参数规则、交互审批激活授权与 CLI 自动授权的全量迁移，参考许可未确认，账本不变。

### 11.16 B05/B06：CLI Core command Allow 与 Gateway 同源生命周期（待 CI）

版本化真实 activate_skill 在执行前后均获两侧 Host 策略明确 allow 后，在 skill.activated 事件记录 commandPolicyVersion。Core 将该来源的工具声明用于 union 授权，而非模型工具交集；每次模型投影和实际调用重检原策略，撤销时拒绝继续。旧 transcript-only 恢复不提升权限；同 Run 恢复已记录授权受原策略约束。复用现有 CLI 本地编辑 command eligibility，保留强制 Ask/Deny/安全门。未扩展 shell/MCP 或参数化规则，也未将仅交互批准的 Skill 激活提升为自动授权，账本不变。

### 11.17 B05/B06：参数化 command 规则（待 CI）

对照 SkillTool.ts:768–806 和 permissions.ts 的工具级校验：Core 统一解析平衡括号内的 allowed-tools 规则，保留空格、逗号和转义；授权后的 command 规则复用共享权限匹配器。CLI 本地编辑按实际 workspace/worktree 解析目标并保留受保护配置审批；Bash 仅允许通过现有安全审计的单一字面命令，MCP 精确工具/服务规则仍受服务级 Ask/Deny 控制。Gateway 冻结参数化规则并按实际输入匹配。历史无授权选择仍仅作为约束；交互激活授权、PowerShell 等工具独立安全门及真实跨 Host 动态验收仍未完成，账本不变。

### 11.18 B05/B06：Gateway 交互式 Skill 激活预审批（待 CI）

对照 SkillTool.ts:443–575 的 deny/allow/safe/ask 与 PermissionContext.ts 的授权提交：Registry 选择需 Ask 或具有非空 allowed-tools 且无明确授权时，在创建 Run 的同一事务冻结 Skill 版本、工具规则和唯一审批身份；复用 RunApproval/RunStep/Outbox，批准前不发布模型任务。批准绑定用户、Run、精确参数、版本、有效期及 once scope，批准后入队 run.requested 而非伪造 tool.requested。Runner 和 Worker 独立验证批准凭据及实时策略，撤销/过期/拒绝不得继续。旧 Run 不自动提升权限。新增 service/selection 回归；CLI 原生交互授权与完整跨 Host 验收仍未结束，账本不变。

### 11.19 B05/B06：CLI 交互 Skill 授权及远程审批（待 CI）

参考 SkillTool.ts:443–575 的非安全属性 Ask、768–806 的授权后 command union：CLI 对含 allowed-tools 的 Skill 在未有明确 allow 时请求审批；Native Ink 展示规则与 revision，区分仅激活和激活并授权，远程审批发送同一冻结授权目标，禁用通用 Session 缓存。Core 在批准前后核对 Host 授权、实际 Skill revision 和规则，交互授权来源写入 Runtime Event，恢复时重查原策略；旧 transcript-only 不提升权限。新增 Core/Native/远程回归。仍待 CI、真实 Web/Desktop 审批展示和跨 Host 动态独立验收，PowerShell/其他未评估工具保留强制门禁，账本不变。

### 11.20 B05/B06：动态授权实时版本撤销与 MCP Ask 优先级（待 CI）

继承并行提交的 Skill interactive approval 协议，不创建重复审批体系。Core 在每次模型投影及工具执行时，利用持久化 activation receipt 调用 CLI catalog 的实时版本验证；正文、来源或工具声明漂移时拒绝继续，同一 Run 不静默继承旧权限。修正共享 permission-policy 中 MCP server Ask 位于 sessionGrant 之后的优先级缺陷。新增模型调用期间 Skill 内容漂移和两种 MCP 名称语法下缓存授权不可覆盖 Ask 的回归。Gateway 冻结 registry selection 的恢复语义仍需独立验收；不修改能力账本。

### 11.21 B05：PowerShell command 规则的安全子集（待 CI）

对照 restored-src/src/tools/PowerShellTool/powershellPermissions.ts:170–280,385–505：修复共享 shell prefix 的 PowerShell 大小写及 tab 边界；known built-in alias 只在 deny/ask 扩展匹配，不扩大 allow。CLI 动态授权仅开放 Get-Location、Get-ChildItem（可选 -Name）无路径、无脚本的字面单命令，同时保留真实 workspace cwd、安全审计和默认审批；Core 匹配器拒绝其他 PowerShell 自动授权。新增 policy 及真实 CLI 工具适配器回归。参考 PowerShell 原生 AST、全部命令别名、参数及文件重定向安全验证尚未移植，Gateway mandatory approval 未放宽；账本不变。

### 11.22 B05：PowerShell 原生 AST 及 literal-path 验证（待 CI）

对照 restored-src/src/utils/powershell/parser.ts:222–335,1179–1185、PowerShellTool/powershellSecurity.ts:714–785,1042–1051 和 pathValidation.ts:1528–1578，迁入共享 parse-only native AST 机制。固定脚本使用 ParseInput，命令以独立编码数据传递，不执行用户内容；限制输入、输出及 5s 超时，校验 schema 和原文。新增 AST 正向安全证明：单一 cmdlet、明确 LiteralPath、无动态参数、子表达式、重定向、复合管线；CLI Host 校验实际 cwd、真实路径、受保护目录和文件类型，允许安全读取候选匹配已获授权规则。既有无路径字面子集保留；无原生解析证据不扩展。新增结构化 AST 回归与 PowerShell 安装环境下真实解析测试（无可执行文件时跳过原生测试）。完整 PowerShell AST 规则优先级、更多命令/参数、复合语句及跨 Host 动态验收未完结，账本不变。

### 11.23 B05：PowerShell AST 逐子命令权限及设备 Host 复核（待 CI）

对照 restored-src/src/tools/PowerShellTool/powershellPermissions.ts:535–720 的 direct/nested command 枚举、零参数安全输出 cmdlet 与 deny/ask 优先：Core native AST 输出真实 extent 与 flat pipeline 证据，校验原文覆盖，逐子命令正向证明；仅零参数 Out-Null/Out-String/Out-Host 可消费管线输入，其他 pipeline 参数绑定、控制流、动态表达式及重定向不自动授权。CLI 对每个子命令分别匹配 Host 权限与 Skill command union；即使整条前缀允许，后续显式 deny/ask 仍优先。设备 daemon RPC 在本机权限允许后独立复查原生 AST；未建立 Gateway 到设备的可信授权传递，不扩大远程设备权限。新增结构化 AST、原生 PowerShell、CLI 复合规则测试。原生测试依赖安装 pwsh；完整参考参数/路径/别名/重定向语义及跨 Host 独立验收未结束，账本不变。

### 11.24 B05：PowerShell 文件权限与降级 Deny（待 CI）

对照 powershellPermissions.ts:720–930 的 parse-failed deny 扫描和 pathValidation.ts 的 cmdlet path config：Core AST 增加 colon-bound 参数与 file redirection 目标，提取已知读写 cmdlet 的路径，识别常见别名；CLI/Daemon 对词法路径及真实路径执行文件级 Read/Edit Deny/Ask 检查，未知或动态目标保留审批，原始/规范命令限制优先于 allow。原生解析失败时保守扫描仅贡献 Deny，不允许扩大授权。增加结构化、原生回归。此切片未实现完整参数绑定、全部别名、多路径数组、provider 或写入自动授权；未放宽 Gateway 设备授权边界，账本不变。

### 11.25 B05：PowerShell 多路径、参数缩写与 Provider 限制（待 CI）

对照 restored-src/src/tools/PowerShellTool/pathValidation.ts:768–803,980–1142,1304–1572，原生 AST 附加 ArrayLiteralAst 的字面子节点；路径分析保留每个可知目标，处理路径参数前缀、双位置 source/destination、已知值参数及 leaf-only 相对目标；未知参数、cwd/PSDrive 修改仍保留审批。Provider-qualified 路径仅贡献 deny guess，不触发文件系统访问；区分 Windows 绝对 drive、POSIX PSDrive、UNC/WebDAV 与相对 drive。新增结构化及原生拒绝回归。静态数组与缩写仅扩展限制判断，不扩展自动授权；完整运行时绑定、动态路径、全部 cmdlet 及跨 Host 设备授权仍未完成，账本不变。

### 11.26 A01 最终回复的同 Run 恢复

用户确认（2026-12-04）：只有最终回复尚未保存才允许为它重新请求模型；已保存则恢复原 Run 的原回复，不重复计轮。原有工具回执与审批规则不变。

CLI 在现有 SessionStore 原子写入中同时保存已验证最终文本与绑定原 Run 的回执；核验持有的会话、Run 和前置 transcript 内容。恢复先对照回执摘要、消息位置、Runtime revision、已存验证依据和工具 journal，再补记 Runtime 的完成事件，不重新调用模型或派发工具。没有回执、却疑似已有最终文本的旧未终态记录不猜测，报需人工恢复；旧已终态会话仍可正常继续新一轮。显式无新 prompt 的重试可再次读取新格式的同一最终回复，不改变 Run 或轮次。

[回归](../../../apps/cli/src/llm/core-text-completion-recovery.integration.spec.ts)覆盖文本/Stop 反馈未落盘、提交后报错、验证/终态事件写入失败、二次恢复、旧记录与摘要/Run 不匹配，以及已结算的工具不重放。不保证先前已经流式展示的文本只会显示一次，也不承诺掉电耐久或遗留锁自动清理；Gateway 原有持久路径不变，Phase 0 与能力账本仍按独立验收处理。

### 11.27 A01 Gateway 最终回复的提交边界

[真实 PostgreSQL / Worker 回归](../../../apps/gateway/test/worker.postgres.e2e-spec.ts)从 Chat 创建原 Run，在 Worker 提交最终回复时持有 Session 行锁。另一连接在锁释放前看不到已完成的模型步骤、Core 完成事件或助手消息；提交后将重复模型投递交给同一 Worker，核对原 Run 只有一个完成事件、一条最终回复、一次 provider 请求。此回归不改变 Gateway 生产逻辑，也不把模型已流出的文本视为已提交。它不覆盖断电、数据库故障恢复或 Stop hook 副作用。

独立源码复审以 `1a511e726033b884bd95594d55913fa927d33ab5` 为准。CLI 恢复只读复核工具 journal，验证与终态补写均受已核对的 Runtime revision 约束，原先两项阻断解除；此结论仅关闭「已验证最终回复的同 Run 恢复」子项，不是整个 A01 或 Phase 0。该提交的 [Quality #1150](https://github.com/PinkCar520/ocean/actions/runs/47356921296) 与 [双平台原生终端 #50](https://github.com/PinkCar520/ocean/actions/runs/47356921797) 均已通过。

Gateway 源码复审确认成功模型步骤、Core 完成和会话回复为同一受所有权保护的事务。原提交只测试取消终态的旧投递，上述新增回归补成功终态；完整 A01 仍需对已持久化的非最终 Stop feedback 与计轮事件之间的恢复边界验收。B06/D01 旧会话、权限持续有效性和兼容迁移仍需独立验收，能力账本不升档。

### 11.28 A01 非最终 Stop 反馈的轮次边界

[CLI](../../../apps/cli/src/llm/core-text-completion-recovery.integration.spec.ts)和 [Gateway](../../../apps/gateway/test/worker.postgres.e2e-spec.ts)的正常路径先保存草稿与 Stop 反馈，再按已用轮次决定是否继续；限额为 1 时不得请求第二次模型；Gateway 仍确认已入队的续跑投递，但确认投递不算模型轮次。限额为 2 时两端均带着原反馈继续。参考 `restored-src/src/query.ts:1267–1301`，Stop 阻断也将助手正文和反馈加入后续上下文，并原样传递该分支的内存 `turnCount`。这不是 Ocean 持久化模型调用预算的等价计数，不能直接移植为崩溃后补记规则。

§11.26 的最终回复回执不覆盖非最终反馈。Gateway 将成功模型步骤、反馈和下一投递写在同一事务；此证据不覆盖数据库断线。CLI 原路径在草稿及反馈落盘与记轮之间中断时，恢复可漏计一轮。经确认的 CLI 修复沿用现有会话原子写入：保存草稿、反馈及绑定 Run、Runtime revision、消息位置和摘要的回执；恢复只补缺失的原轮次事件，不重跑 Stop hook，并沿用原预算与更严格请求上限里的较小值。旧会话缺回执时不推断，工具未决时不补记。隔离故障测试覆盖写入前后、事件提交结果丢失、回执损坏、旧记录和一／两轮预算，不代表断电耐久或 Phase 0 整体验收。

### 11.29 B06/D01 已保存 Skill 的续跑边界

参考 `restored-src/src/utils/conversationRecovery.ts:376–400,556–558`，会话恢复从已存附件恢复名称、路径及正文，不重复注入已发过的列表；这不证明恢复时可以沿用旧授权。Ocean 两个 Host 保留不同的历史证据边界，不为兼容凭空补发授权。

[真实 CLI 子进程](../../../apps/cli/src/llm/core-cli-skill-revision.integration.spec.ts)验证：正文和版本不变时，中断后仍按同一 Run 发送原正文；变更或老激活缺版本时，在模型请求前拒绝恢复；没有 Skill 激活的旧普通会话仍可继续。[生产 Worker 回归](../../../apps/gateway/test/worker.postgres.e2e-spec.ts)用隔离 PostgreSQL 保存旧版 Run 的冻结正文、工具范围与强制审批，验证即使同名目录记录改变仍只读取冻结内容，不补发激活授权、不执行未经批准的工具。本节不改变生产策略，也不宣布两端历史迁移语义等价；Phase 0 和能力账本状态不变。

### 11.30 本地 CLI print 兼容与迁移边界

> A04–A06 联合候选（PR #174）：下列 §11.30–11.31 保留旧基线的历史验收证据，不再描述候选入口。候选 CLI print / Readline / Ink 主循环均使用 Core，旧 `OCEAN_AGENT_CORE=legacy` 不再切换执行引擎；`--no-session-persistence` 改用内存 RuntimeEventStore 和 Transcript，不创建会话、工具 journal 或 Runtime 文件，进程退出后不可恢复。历史纯文本 Session 带新提示仍可导入 Core。Gateway HTTP Chat 不再受 `CHAT_USE_RUN=false` 切换至旧直驱。新增真实 CLI 子进程（含文件读取与工具结果续轮）和 PostgreSQL HTTP/Worker 回归；候选最终 CI 尚未确认。受限只读子代理的既有 runner、Desktop/OLO 实际执行归属以及非 HTTP Chat 入口仍须分别审查，不据此提升能力账本或关闭模块。


[CLI 参数入口](../../../apps/cli/src/index.ts)和 [本地执行分流](../../../apps/cli/src/repl.ts)将三种行为分开。[真实子进程及 loopback 模型回归](../../../apps/cli/src/llm/core-cli-prompt-contract.integration.spec.ts)覆盖：

| 模式 | 已验证行为 |
|---|---|
| 默认本地 print | 保存对话及 Core Runtime；用户和项目上下文仍标注为低信任内容。 |
| `--no-session-persistence` | 不写对话或 Runtime，不是可恢复的 Session。与参考 `restored-src/src/main.tsx:991,1855–1858,2679–2682` 的 print 不落盘行为一致；这不证明两者采用同一执行循环。 |
| `OCEAN_AGENT_CORE=legacy` 本地 print | 普通文本请求保存对话，不创建 Core Run。只传 `--resume` 而不给新提示会拒绝，不发送模型请求，也不改写原对话。 |
| 旧纯文本对话转回默认 Core | 去掉 legacy 设置，显式用 `--resume <session-id>` 携带新提示；保留 Session ID 和已保存对话，新提示创建新的 Core Run，不是恢复旧执行。 |

这里不覆盖活跃 Core Run 切回旧执行链路、带历史工具效果的会话降级、交互式 legacy 或 Gateway 的 `CHAT_USE_RUN=false`。这些不能据此标记兼容路径可退役；旧 Skill 激活仍遵循 §11.29 的验证规则。

### 11.31 Gateway 旧直驱聊天入口边界

`CHAT_USE_RUN=false` 是 [Gateway 聊天入口](../../../apps/gateway/src/chat/chat.controller.ts)的兼容开关，不是 CLI 开关。默认配置下聊天走 Run；显式关闭时，普通文本聊天转交旧直驱处理器。[隔离 HTTP/数据库回归](../../../apps/gateway/test/worker.postgres.e2e-spec.ts)记录：普通请求流式返回夹具回执且不创建 Run；显式 nonInteractive、SDK 审批、工具列表和系统提示词替换或追加在转交前返回 400。旧处理器的流以本地夹具代替，未调用模型或工具，不能据此宣称旧处理器运行能力或生产回滚已验收。

这个开关不负责迁移或重放已有 Run。参考 CLI 的 print 会话持久化选项见 §11.30，它不对应 Ocean 的 Gateway 路由开关；也不能把停止旧直驱当成安全退役，仍需独立验收已有任务和会话的迁移。

同一回归另验证：先从 Run API 写入一个不含工具的排队任务，再将聊天入口切到旧直驱。新聊天只走旧处理器；Worker 随后仍消费原投递，在原 Run 完成一次模型调用。这里只证明聊天路由开关与已有排队执行相互独立，不证明部署回滚、运行中进程切换或旧处理器接管 Core Run。

### 11.32 A05 Desktop 与 Embedded/OLO 的实际执行归属

源码基线 `987b3b6184f24f8518f5d6d49faaf7c39f41d816`。这里区分已有入口与 §3 的目标，不把传输复用或 API 受理当成 Core 接入。

| 路径 | 当前实际职责 | 验收边界 |
| --- | --- | --- |
| Desktop | [打包配置](../../../apps/desktop/electron.vite.config.ts)将 [CLI workspace-host 入口](../../../apps/cli/src/workspace-host.ts)构建为 utility process；[Electron 主进程](../../../apps/desktop/src/main/index.ts)管理其生命周期。[连接处理器](../../../apps/cli/src/workspace-host-connection.ts)执行受限的 Gateway 文件与 Notebook RPC，不在该进程运行模型循环。 | [监督器测试](../../../apps/desktop/src/main/workspace-host.test.mjs)用 Electron 替身验证切换账号时关闭前一进程；[连接测试](../../../apps/cli/src/workspace-host.spec.ts)验证身份确认前不派发、旧通用 RPC 不在该入口暴露。两者不是打包 Desktop 连真实 Gateway/Worker 的端到端证据。 |
| OLO iPhone 本地 | [RootShell](../../../products/olo/OLO/App/RootShell.swift)组装 Swift [ControlledAgentRuntime](../../../products/olo/OLO/App/ControlledAgentRuntime.swift)，该运行时管理本地任务、确认、工具调用、结果核验和保存。[同步器](../../../products/olo/OLO/App/OLOAgentControlPlaneSync.swift)可将意图与回执同步，但不接管本地执行。 | 这是已存在的本地执行路径，不是 TS Core 的 Host adapter，也没有证明两端接管同一个 Run。 |
| OLO 可选语音采集 | [语音端点](../../../products/olo/services/api/src/olo_api/main.py)调用 [CaptureOnlyAgentHost](../../../products/olo/services/api/src/olo_api/voice_capture_host.py)保存意图，返回 `202 / captured`；[仓库装配](../../../products/olo/services/api/src/olo_api/repository.py)默认 PostgreSQL，也有显式内存模式。 | 受理不代表审批、派发或执行。未验证共享 Core 的授权、运行事件和真实回执能从此链路贯通；本次只做源码对照，未运行 iOS 或 OLO 服务。 |

[当前 RootShell](../../../products/olo/OLO/App/RootShell.swift)仍把 Voice、Activity、Memory 作为常规入口。产品目标仍是日常只保留语音与交互动画，原界面保留作内部审计；尚未验证入口隔离，本次不改界面或重定产品范围。未来若由共享 Core 接管某一 OLO 能力，须先验证同一请求只有一个执行 owner、同一副作用不会因同步重试重放，并区分采集、批准和完成事件；不把本地执行与远端采集默认为双向运行时。

### 11.33 Phase 0 独立复审结论

复审基线 `f88f131211f9ae0fc432e5a20cf4b700e4264a52`，其 [Quality #1157](https://github.com/PinkCar520/ocean/actions/runs/47393241980)（含 Inference、恢复及浏览器）和 [Native #57](https://github.com/PinkCar520/ocean/actions/runs/47393241978)（Linux/macOS）均通过。结论：**要求继续修改，不退出 Phase 0**。这是独立源码与执行证据复审，不是 GitHub 人工批准。

| 子项 | 复审确认 | 仍未完成 |
| --- | --- | --- |
| A01 最终回复与中断恢复 | §11.26 的 CLI 已保存最终回复同 Run 恢复，以及 §11.27 的 Gateway 最终回复事务可见性和成功后重复投递，均有窄范围证据；不再重复实现。 | §11.28 的非最终 Stop 反馈虽可先落盘，但崩溃后仍可漏计一轮；正常预算测试不能关闭故障窗口。参考实现不提供等价的持久补记规则，待确定 Ocean 恢复策略后再验收。 |
| B06/D01 最小 Skills 装配 | 真实 CLI/Gateway 的工具投影与派发复核、CLI 同版本续跑和旧无版本拒绝、Gateway 复用历史冻结约束且不扩权，获得窄范围认可。 | 未验收所有激活入口、完整授权生命周期或真实多产品装配；不宣布 B06/D01 整体等价。 |
| A05 Host 归属与兼容 | §11.30–11.32 区分了 CLI 旧纯文本对话升级、Gateway 旧直驱入口、Desktop 执行节点，以及 OLO 本地 Swift 与远端仅采集的职责。 | 既有活动 Run 的兼容回滚、打包 Desktop/OLO 接入和 OLO 日常／审计入口隔离尚无真实验收证据。 |

Gateway 的 [Worker 装配](../../../apps/gateway/src/worker/worker.module.ts)仍未注册生产外部回执适配器；环回模型、原生终端和数据库夹具均不能证明真实外部效果或断电耐久。本节只归档复审结论，不更改生产行为、能力账本状态或兼容退役条件。

### 11.34 A01 Gateway 最终回复写入失败的事务回滚

§11.27 验证了等待提交时不可见，以及成功后重复投递不再请求模型。[新增隔离 PostgreSQL 回归](../../../apps/gateway/test/worker.postgres.e2e-spec.ts)只让指定测试会话的助手消息写入失败，仍经真实 HTTP、Worker 和最终回复事务执行。该 Run 以失败结束：模型步骤未记成功，不保留完成事件或助手消息，保留原用户消息；原投递被确认，没有待执行的新投递。回环模型只请求一次，没有工具步骤。

这证明已知写入拒绝不会留下半提交，不覆盖数据库失联、提交结果未知或外部副作用，也不改变失败重试策略。§11.28 的 CLI Stop 反馈补记仍待确认。

### 11.36 A01 Stop 反馈回执的异常恢复边界（待 CI）

复用并行提交 `e2202df` 的原子回执实现，不另造 Runtime 或计轮协议。原先旧反馈缺回执的测试允许继续模型，无法区分已保存但未扣减与已扣减的历史反馈；改为对未终态且尾部存在无法绑定的反馈对 fail-closed，不推测历史轮次。恢复核对回执对应的调用模型 revision、已结工具、会话 owner 与前缀摘要；新增恢复补记已写入但返回失败后二次恢复的用例，核实不重复扣减或调用 Stop hook。旧普通会话仍按既有语义处理。参考 query.ts:1267–1301 保留 Stop feedback 上下文，Ocean 的持久预算回执是额外恢复机制。待精确 SHA CI 与独立复审；账本不变。

### 11.37 A04 本地持久化遗留锁的所有权恢复（待 CI）

Session 写入/追加、Runtime event append 与 query-only journal reconciliation 统一使用带版本、随机 token、PID、主机身份的本地锁。先写入并同步候选文件，再通过同目录排他硬链接发布完整所有权；仅在同主机 PID 明确 ESRCH 时，通过原 owner token 的排他回收栅栏及 inode/owner 复核删除遗留锁。保持原 CAS、原子数据写入和工具 journal 的禁止重放约束。没有 owner 的旧目录/空文件、不可核实/活跃/异主机 owner、回收进程在删除前崩溃遗留的栅栏一律不自动清理；此机制限私有本地文件系统，不保证共享卷、PID namespace、掉电耐久或所有文件系统兼容性。新增退出子进程锁夹具、并发竞争、旧锁拒绝、真实 Session/Runtime 路径和工具查询回执回归。待精确 SHA CI 及独立故障验收，能力账本不变。

### 11.38 A04 重复文件锁收敛（待 CI）

复审发现 §11.37 在 CLI 新增了与已有 Shared Core `filesystem/file-system.ts:withProcessFileLock` 职责重叠的实现；原实现已服务 Checkpoints 和 Permission Settings，且按 PID/age 回收，可能抢占活跃进程。删除 CLI 实现文件，将 §11.37 的所有权协议直接合入现有共享模块，`withProcessFileLock` 只作带超时的 acquireProcessLock 包装；Session/Runtime/Journal 通过原 CLI file-system re-export 复用同一机制。保留每个调用者既有锁路径、即时冲突/有限等待和 CAS，不改变外部副作用恢复。安全兼容决策：旧目录（包括只有 PID 的旧 owner.json）、旧空文件、未知主机、遗留回收栅栏均须人工核验，`staleMs` 仅保留调用兼容、不再授权按年龄抢占。旧进程与新版不得混用锁目录，升级前停止旧进程，核验后处理遗留锁；不宣称支持共享文件系统、所有 Windows 文件系统或掉电耐久。增加同一路径两种 API 互斥、零 staleMs 不抢占活跃 owner、真实已退出 owner 回收和旧目录拒绝回归。此为收敛修复，不新增能力模块、不提升 manifest。

### R02 PowerShell Cmdlet 参数表源码迁移（待 CI）

从仓库 `restored-src/src/tools/PowerShellTool/pathValidation.ts` 原样提取 39 个 Cmdlet 配置、matchesParam，直接迁入 Core `powershell-path-config.ts`；同时迁入 commonParameters.ts 的 Common Parameters 以及 parser.ts 的 COMMON_ALIASES，替换 Ocean 原通用参数/少量别名表。现有 AST 绑定适配器消费 per-cmdlet path/leaf/switch/value、positionalSkip/optionalWrite，保留数组子节点与 source/destination 角色；未知 colon 参数保留 deny 候选，动态非路径值仍需审批。不扩大原有自动授权正向证明。参考 extractPathsFromCommand 的完整动态绑定、cwd 变化、read-only 判定及 validatePath 仍待后续迁移；不是整个文件直接替换或完整等价声明。账本不变。

### R02 PowerShell 路径检查源码迁移续接（待 CI）

直接迁入参考 pathValidation.ts 的 hasComplexColonValue、expandTilde、getGlobBaseDirectory、isDangerousRemovalRawPath 与 permissions/pathValidation.ts 的系统目录删除保护函数；Ocean AST 增加 expression pipeline source 证据，按 checkPathConstraintsForStatement 对表达式管道强制 ask 并保留字面量 deny 检查。validatePath 的反引号、provider、UNC、变量、glob 基目录及 tilde 分支接入现有 classifyPowerShellPath，猜测仅用于 deny，不探测 provider/network，不扩大自动授权；remove-item 原始和已解析系统路径硬拒绝。保留 Ocean 已有数组与 source/destination 绑定，不复制第二套提取器。尚非完整移植：参考 sandbox/internal path allow、动态参数/管道、权限建议与全部 read-only 验收仍待迁移，账本不变。

### R02 PowerShell readOnlyValidation 源码复制（待 CI）

直接复制参考 PowerShellTool/readOnlyValidation.ts 的命令表、argLeaksValue、pipeline 判定、命令/flag 校验及 Git/GH/Docker/Dotnet 验证函数（保留原判断体），同时复制 utils/shell/readOnlyCommandValidation.ts 到共享 Core，避免另造 PowerShell 专属外部命令表。仅将平台、共同参数、别名与 AST 类型/证据适配到现有模块；GH 的参考内部用户 gating 保留，不新增权限。referencePowerShellReadOnly 仅消费 Ocean 的完整 flat AST，挂入现有 nativePowerShellReadOnlySegments 正向证明之前作为额外限制。现有窄范围路径/执行授权边界不扩大，未宣称完整原生 parser、sandbox、外部命令自动授权等价。新增静态正反例测试，账本不变。

### R02 PowerShell security validators 源码复制（待 CI）

直接复制参考 powershellSecurity.ts 全部 24 个聚合 validator 及原顺序，clmTypes.ts、dangerousCmdlets.ts、dangerousPatterns.ts 和 parser.ts 所需的五个查询 helper；复用已移植的 AST adapter/Common Aliases。原生 AST 新增变量路径/splat/type literal 证据及解码校验。CLI command grant 与 subcommand policy（含 daemon 调用）接入 referencePowerShellSecurity；Ask 仍继续扫描 Deny，passthrough 不意味着 Allow。保留既有 Ocean 硬拒绝、路径限制和窄正向授权；未迁移整个 parser 或权限模式，未接入 NEVER_SUGGEST UI，未宣称等价。新增纯 AST 回归，账本不变。

### R02 PowerShell modeValidation 源码复制（待 CI）

参考文件实际名为 `PowerShellTool/modeValidation.ts`，直接复制 `ACCEPT_EDITS_ALLOWED_CMDLETS`、`isAcceptEditsAllowedCmdlet`、`isItemTypeParamAbbrev`、`isSymlinkCreatingCommand` 和完整 `checkPermissionMode` 判断体；仅适配 types/import。复用已有 flat AST adapter（提取同一函数，不重写 parser），referencePowerShellMode 输出候选 allow/passthrough。链接创建与复合路径 namespace 变化接入 Core analyzePowerShellPaths，保留 deny 检查。当前 mode allow 不直接赋予写权限；参考 pathValidation/permissions 全局排序及实际权限模式调度仍待接入验收。保持 Ocean 硬拒绝、CLI/Gateway 现有授权边界，新增结构化回归测试，不提升账本。

### R02 PowerShell gitSafety/staticPrefix 源码复制（待 CI）

复制 `PowerShellTool/gitSafety.ts` 全部路径规范化与 Git 内部路径判定，及 utils/git.ts 的 bare-repo 检测（异步 stat、显式传入实际执行 cwd，避免进程 cwd 混用）；从 powershellPermissions.ts 移植 Git 写入、归档、cwd 组合 Ask 守卫并接入现有 CLI/设备 RPC 授权检查，Deny 扫描继续优先。复制 `utils/powershell/staticPrefix.ts` 与 `utils/shell/specPrefix.ts`、registry 类型及 parser classifyCommandName；现有 native flat AST adapter 复用，外部命令 Fig spec 由显式 loader 提供，未装配 Fig registry 时拒绝生成外部命令建议，防止无 spec 的宽泛授权。未接入交互 UI 的持久授权建议，未扩大 grant 范围。增加 cwd/Git/静态前缀测试；账本不变。

### R02 PowerShell 源码目录治理及权限主流程迁移续接（待 CI）

将 13 个 PowerShell/Shell 源文件迁移至 `packages/shared/core/src/powershell/` 和 `shell/`，采用 camelCase 文件名，原文件删除，不保留双份；根 index 导出保持兼容。manifest 中旧路径随移动更正，不提升状态。`powershell/permissions.ts` 直接提取 powershellPermissions.ts 的 Provider/UNC scan 与 deny > ask > allow reducer，接入 CLI 当前授权流程；原生 AST 记录 UsingStatements 与 ScriptRequirements，沿用现有 security、gitSafety 与 Host path/evaluate 端口。此次仅迁移主流程部分分支，完整原生 parser、reference pathValidation、rule matching 与 mode/readOnly 正向授权仍未等价；未扩大授权。旧文档路径为历史提交记录。新增回归，等待 CI。

### R02 PowerShell rule matching and subcommand restrictions (pending CI)

直接复制 `utils/permissions/shellRuleMatching.ts` 与 `powershellPermissions.ts` 的 filterRulesByContentsMatchingInput、exact suggestion、规则解析及 parser stripModulePrefix，分别迁入 shell/ruleMatching.ts 和 powershell/ruleMatching.ts；共享 permission-policy 删除旧的小型 PS alias deny normalizer，限制规则复用参考匹配器；保留现有 raw allow 与 Bash 兼容行为，不放宽别名正向授权。主流程将 raw/canonical subcommand deny/ask、parse-failed fallback 与危险删除检查收敛到 powershell/permissions.ts，原参考 PS_ASSIGN_PREFIX_RE 接入现有分片器，CLI 继续使用 Host path/security/managed/session policy 端口，原 fast path 不跳过显式 deny/ask。尚未完成参考 exact allow 和 step 5 正向授权、完整 parser/pathValidation、UI suggestions；不提升账本。

### R02 PowerShell exact and Step 5 source candidate (pending CI)

直接提取 reference matchingRulesForInput、powershellToolCheckExactMatchPermission、powershellToolCheckPermission 至 powershell/ruleMatching.ts，规则快照/建议返回类型作 Ocean 适配；复制 getSubCommandsForPermissionCheck 与 Step 5/6 分支（explicit allow、argLeaksValue、cwd/link guards、read-only fallback、单 statement acceptEdits、fail-closed statement coverage、pending suggestions）至 powershell/permissions.ts。复用 flat AST adapter，实际 Host evaluate callback 保持原权限规则来源；CLI 当前 narrow read-only/path proof 仍必须成立，candidate 仅额外限制而不是直接授权。Exact Allow 的实时规则快照、mode 自动授权调度与建议 UI 尚未装配；未宣称完整等价。新增回归测试，账本不提升。

### R02 PowerShell native parser reference statement migration (pending CI)

直接复制 parser.ts 的原始 public/raw types、mapStatementType、mapElementType、classifyCommandName、stripModulePrefix、transformCommandAst/ExpressionElement/Redirection/Statement/RawOutput、deriveSecurityFlags 及完整 PS1 statement walker（Begin/Process/End/Clean/DynamicParam、Trap、ParamBlock、nested commands、redirections/security patterns、stop parsing）；迁入 powershell/parser.ts。复用同一次 ParseInput，保留已有 native literal/offset/array/path evidence，native JSON 校验 reference schema 与全部 CommandAst 文本覆盖，丢失证据时 fail closed。固定受信脚本通过独立环境变量传递给固定 bootstrap 避免 Windows argv 上限，用户 command 仍是 data-only。原有 decoder fixture 保持兼容；运行时要求 reference AST。共享 security/permissions 消费结构化 AST，保留旧窄 positive proof；修复前提交 TS2783 duplicate valid，移除重复 classify/strip/map 实现。参考完整 parser transport/cache 和正向权限装配仍未等价；账本不提升。新增真实 PowerShell statement 测试，等待 CI。

### R02 PowerShell pathValidation source statement constraints (pending CI)

直接复制 reference extractPathsFromCommand、checkPathConstraints、checkPathConstraintsForStatement、formatDirectoryList、dangerousRemovalDeny，迁入 powershell/pathValidation.ts。复用原有 CMDLET_PATH_CONFIG/common parameters、lexical validatePath guards、native literal arrays/dual path evidence，Host 原有 path loop 收敛到 checkPowerShellPathEvidence；reference guesses 仅匹配词法 deny，不访问猜测路径。所有 native/statement/nested/redirection constraints 继续执行 Deny-first；实际 filesystem resolve 委托 Host 既有 SecurityEngine，未启用参考 internal/sandbox allowlist 或新增目录权限，read rule suggestions 不生成，其他 suggestions 仅候选不持久化。参考 isPathAllowed/validatePath 的完整权限环境仍未等价，archive source read gap 仍待修复。新增合成 statement/host regression，账本不提升。

### R02 shared filesystem permission safety migration (pending CI)

直接复制 filesystem.ts 的 DANGEROUS_FILES/DIRECTORIES、normalizeCaseForComparison、isClaudeSettingsPath/isClaudeConfigFilePath、isDangerousFilePathToAutoEdit、hasSuspiciousWindowsPathPattern、checkPathSafetyForAutoEdit、allWorkingDirectories 与 pathInWorkingPath/pathInAllowedWorkingPath 判断逻辑至 permissions/filesystem.ts；适配显式 Host workspace/settings 路径及新鲜 lexical/realpath evidence，保留 Ocean 原有 workspace boundary，不新增目录授权。`.ocean` 纳入敏感控制目录；POSIX membership 保持大小写敏感，异盘绝对路径拒绝。原有 permission-policy matchesFileRule（ignore 匹配）迁入同一模块并保留 origin 语义，不建立并行匹配器。PowerShell write path 接入双路径 auto-edit safety；显式 lexical Ask 不提前遮挡已解析路径 Deny。修复上一 head TS2339 redirections 类型遗漏。参考 matchingRuleForInput 的多来源规则聚合、internal read/write resources、sandbox allowlist 与完整 isPathAllowed 正向装配仍未迁移（依赖 Ocean 真实资源与 session binding）；账本不提升。
