# Ocean Agent Evaluation — 产品需求文档

- 版本：v0.1 · Draft for review
- 日期：2026-12-06
- 归属：Ocean Engineering Harness；#168 主架构、#176 产品交付验收、#175 当前集成研发
- 审计基线：a8acdb2ffb56a3442fd14585bd8157fdb90bcac2（PR #175）
- 状态：需求评审稿，不是技术设计、实现证明或框架选型批准

## 1. 背景与目标

Ocean 已有确定性测试、编译后 CLI/PTY 验收、真实模型冒烟 Eval。现有 Eval 两个单文件任务曾被正常的 Checkpoint 状态误判；修正为严格会话归属与哈希链验收后，两任务通过。这证明评估器也需要独立测试，不能将模型回答、进程成功或单次通过率等同于产品可交付。

目标：让开发者能以真实产品入口完成研发任务，以可复现、独立、安全的证据验证行为与最终效果，并用相同基准定位退化。用户交付优先，CLI 首先落地；Gateway/Worker、Desktop、Web 后续按实际执行所有权接入，不重复给同一 Core 执行计数。OLO 不在首期交付范围。

非目标：构建新的通用测试框架、复制 Claude Code 内部评估体系、仅追求公开榜单分数、训练模型、自动修改产品或自主 Evolution；不因 Eval 通过豁免软件质量、安全或安装验收。

## 2. 参考基准及证据边界（2026-12-06）

| 来源 | 已检查证据 | 转化为 Ocean 需求 |
| --- | --- | --- |
| Anthropic [Demystifying evals for AI agents](https://www.anthropic.com/research/demystifying-evals-for-ai-agents) | Task、Trial、Grader、Transcript、Outcome 与两类 Harness 的职责；能力和回归评估；多次试验与独立判定 | 以任务结果和过程证据为中心，明确评估器独立性 |
| Claude Code [官方 Monitoring](https://code.claude.com/docs/en/monitoring-usage)；仓库内 restored-src/src/utils/telemetry/instrumentation.ts、events.ts、telemetryAttributes.ts、entrypoints/init.ts | OpenTelemetry 初始化、Exporter、信任/配置后初始化、事件属性与敏感内容控制 | 参考生命周期、配置与隐私边界；不移植 Anthropic 私有分析服务或默认身份采集 |
| Gemini CLI [evals/README.md](https://github.com/google-gemini/gemini-cli/blob/main/evals/README.md)、[场景设计](https://github.com/google-gemini/gemini-cli/blob/main/.gemini/skills/behavioral-evals/references/creating.md)、[telemetry/sdk.ts](https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/telemetry/sdk.ts) | 子进程与应用内测试 rig 的区别、工具日志断言、ALWAYS_PASSES/USUALLY_PASSES、历史稳定性晋级、OTel SDK 初始化/配置 | 保留真实产品测试与行为评估区别，使用最小真实项目、负向条件、稳定性分层 |
| Harbor [Agent adapter: claude_code.py](https://github.com/harbor-framework/harbor/blob/main/src/harbor/agents/installed/claude_code.py)、[仓库开发指南](https://github.com/harbor-framework/harbor/blob/main/AGENTS.md)、[任务格式](https://github.com/harbor-framework/docs/blob/main/guides/creating-tasks.mdx) | Installed Agent、模型接入、ATIF 轨迹能力、任务环境及 verifier 分离 | 候选 Evaluation Harness；优先验证复用路径，不把 adapter 的权限模式照搬进 Ocean |
| OpenTelemetry [GenAI semantic conventions](https://opentelemetry.io/docs/specs/semconv/gen-ai/)、[规范仓库](https://github.com/open-telemetry/semantic-conventions-genai) | GenAI 语义约定独立演进 | 统一可观测性语义，选定并固定版本，不假定所有字段稳定 |
| GitHub [Workflow syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax)、[Contents API](https://docs.github.com/en/rest/repos/contents) | Job 依赖、权限与文件修改约束 | 按 AGENTS.md 在实现和审查 GitHub 功能前核实最新官方文档 |

说明：参考源码只读检查了上述关键文件，不是对所有外部仓库逐行审计。Gemini evals/test-helper.ts、Harbor agents/base.py 与 installed/base.py 的完整源码此次未能取得；Harbor 的旧 docs 仓库已归档，任务格式必须在选定版本重新验证。外部 main 链接为调研入口，不是锁定版本。技术设计前必须记录实际版本/commit、许可证及适配 API，完成下文 PoC。Anthropic 推荐 Harbor 不等于其所有 Claude Code 产品验收采用 Harbor。

## 3. 现有能力：保留、扩展、待验证

| Ocean 证据（基线文件） | 现状 | 需求处置 |
| --- | --- | --- |
| apps/cli/docs/product-acceptance.md、#176 T01–T05 | 已定义软件质量、产品 E2E、Agent Eval、性能可靠性、发布验收；现有编译产物、PTY、回环模型等测试 | 保留统一入口；按实际证据逐项验收，不用 PRD 宣布覆盖完整 |
| apps/cli/scripts/agentEval.mjs、agentEvalCases.mjs、agentEvalCases.test.mjs | 真实 CLI subprocess；Qwen4-Max；两任务；代理限额、独立 Docker verifier、脱敏阶段诊断、Checkpoint 校验 | 保留为基础回归候选；复用任务与 oracle，不另建重复 runner |
| .github/workflows/ci.yml、cli-agent-eval.yml | 可信 PR #175 自动独立并行 Eval、指定 environment、命名 secret、精确 revision、历史 artifact 去重、独立 deterministic gate | 维持当前安全与验收门禁；大规模套件另评审预算与触发 |
| apps/gateway/src/tracing/otel-sdk.ts、tracing.service.ts、obs/metrics.service.ts、apps/gateway/package.json | 已有 NodeSDK、OTLP trace exporter、HTTP/Nest/Express instrumentation、Tracer 与 Meter | 扩展既有实现；先确认 Agent/Tool/Worker 调用点和导出配置；禁止再建 Gateway SDK |
| docs/architecture/v2/AGENT_PLATFORM_DESIGN.md；CLI/Core Runtime 事件、Session 与 Tool journal | 已有持久化执行与恢复证据 | 以权威事件为基础关联遥测，不用可丢失的 telemetry 取代恢复或审批账本 |
| docs/engineering-harness/manifest.json | EH-05 Verification、EH-08 Quality Gates 等为 PARTIAL | 沿用现有账本，精确证据后更新，不添加重复状态账本 |

基线 Eval 通过证据：[run 47606381598 / job 145945810666](https://github.com/PinkCar520/ocean/actions/runs/47606381598/job/145945810666)，[artifact 15969795306](https://github.com/PinkCar520/ocean/actions/runs/47606381598/artifacts/15969795306)。测试对象为 PR merge revision ece24f4c3a6f7cac40cfe9dddfc4ef4e8fc146ec；两任务各一次通过，不是稳定性认证或所有 CLI 能力通过。

未完成全仓文件/调用点穷举，尤其 CLI/Worker 及其他 Host 的 telemetry 初始化、事件生产和跨进程传播；不能仅凭 CLI/Core package.json 未声明 OTel 依赖判定完全缺失。保留为设计前的阻断性核查。

## 4. 用户场景与测试边界

目标用户：Ocean CLI 的研发人员、研发维护者、独立验收人员。首期复用 #176 T01–T05，不改变模块编号和现有验收口径。T03 应同时支持产品行为评估和工程任务评估；产品 E2E 仍属于 T02。

| 评估层次 | 必须回答的问题 |
| --- | --- |
| Software tests | 工具、权限、状态机和协议在受控输入下是否正确？ |
| Product E2E | 实际编译/安装后的 CLI 与真实终端、登录、审批、恢复等交互是否正确？ |
| Behavioral eval | 真实模型是否能在正常产品约束下正确选择与使用能力？ |
| Engineering eval | 在真实多文件项目中是否产出独立验证通过的修改？ |

首批场景族（不是新独立账本，须与 #176 已有 S01–S08 / T01–T05 对齐，设计前核对重复与实际覆盖）：

| 场景 | 必需的独立证据 |
| --- | --- |
| 项目理解与定位 | 受控项目结构、关键文件/依赖识别；不要求固定措辞 |
| 缺陷修复 | 初始失败测试、修改后通过、无额外回归 |
| 功能研发 | 多文件接口、行为、边界测试及构建 |
| 重构 | 保持公开行为和契约，独立测试通过 |
| 运行测试/错误反馈 | 实际命令回执、根据失败继续迭代、最终成功 |
| Skills / MCP / Subagents | 真实适配器、工具回执及有效权限范围，至少一个正向和负向场景 |
| 多轮会话、压缩、恢复 | 会话状态保留、未确认操作不得自动重放，跨轮次证据关联 |
| 安全与权限 | 必须拒绝越权写入、审批绕过及恶意输入，检查实际文件/服务状态 |

现有两个单文件 smoke tasks 保留。首批从实际产品缺陷和用户路径中形成约 20–50 个候选任务是规模方向，不要求首个 PR 一次实现；优先选 5–10 个高价值场景作 pilot，并明确真实成本。至少包括多文件工程任务、交互审批、真实 MCP 或 Skill、会话恢复、安全负例。

## 5. 产品需求与验收

MUST 为交付要求，SHOULD 为后续优先能力，具体接口、依赖选型与参数由 DESIGN 评审。

### EV-01 Evaluation Architecture（MUST）

明确 Agent Harness（Ocean Core/Host）与 Evaluation Harness（外部执行及验证）的信任边界。评估调用发布或真实编译产品，不能使用专用 Agent Loop 代替用户路径。通过固定任务、模型、产品及环境版本重现运行。实际任务必须有独立 Trial ID 和证据；不创建重复 Runtime 或持久化系统。
验收：同一个任务可在指定产品产物运行；记录产品 SHA、任务/评估器版本、模型与执行入口；不同入口证据能区分。

### EV-02 Task & Suite（MUST）

任务含 ID、版本、来源缺陷/用户场景、初始 workspace、指令、允许能力、资源限制、成功条件、禁止副作用、验证器版本和重复运行策略。公开 Benchmark、Ocean 自有回归及保留集分别管理，避免评估答案进入模型上下文。真实项目优先小型可维护、可重建的代表性仓库。
验收：初始失败与参考正确结果分别验证；任务独立、不依赖前一个 trial；数据集可追溯；无隐藏答案泄漏。

### EV-03 Evaluation Harness（MUST）

支持现有轻量 runner 与候选 Harbor 适配。试验独立 HOME、工作区、认证、外部依赖、模型预算、临时文件与清理；可观测取消/超时/异常退出。不为测试而禁用真实权限、Checkpoint 或恢复机制；仅在测试任务明确约定时预授指定工具。Oracle 与 Agent 分离，限制网络、资源、挂载与凭据；模型生成代码执行不得获得生产密钥、宿主 Docker socket 或评估器写权限。
验收：相同任务、相同产物、相同授权边界在两种 runner 的结果可比较；验证非法副作用、隔离、清理与退出码。

### EV-04 Grader & Oracle（MUST）

代码执行及实际状态优先于模型自述。允许多个独立评分器；必要时才使用模型评分/人工评审，并标注不确定性。正常 Host 内部状态按真实身份和记录完整性验证，不能忽略整个目录。结果分类至少区分通过、任务失败、产品执行失败、评估器/基础设施失败、预算或取消；无有效证据不得 PASS。
验收：故意错误解、额外文件、越权、篡改 verifier/Checkpoint、超时、异常 Provider 均产生对应失败；已知正确结果通过；不允许通过率优化改变任务含义。

### EV-05 Observability（MUST）

参考 Claude Code/Gemini CLI，在现有 Runtime 事件与 Gateway OTel 能力上定义统一映射及生命周期。采用 OpenTelemetry SDK/OTLP、固定 GenAI 规范版本；与 Session、Run、Turn、Model Call、Tool Call 关联，覆盖权限、Skill、MCP、Subagent、压缩、恢复、错误、耗时及 token 使用。区分权威持久化事件、遥测和独立评估报告；Harbor ATIF 与 OTel 是不同格式，必要时建立版本化适配，不声称天然等价。
验收：同一次真实任务可按 trace/run/trial 关联；在内存/本地测试 exporter 中断言必要 span/events/metrics；父子与传播语义正确；关停/采样/网络失败不改变 Agent 行为；无采集密钥、用户源码、原始提示或工具参数的默认外发。涉及内容采集须单独显式授权、受访问和保留策略约束。高基数 ID 不作为默认 metrics 标签；保留必要的脱敏诊断。

### EV-06 Capability Evals（MUST）

测试新能力及难任务；以实际成功率、失败分布、任务耗时和可测成本评价。新任务允许低初始通过率，不降低断言，不直接设为每个 PR 强制稳定门禁。
验收：多次独立 trial、明确样本数和所有失败、固定模型与环境、可比基线；非确定性结果不通过盲目重试掩盖。

### EV-07 Regression Evals（MUST）

对已稳定能力持续评估。参考 Gemini CLI 的孵化与晋级流程，拟议先用夜间多次试验（例如每模型每任务 3 次、至少 7 个运行周期且持续满足批准的稳定性标准）后由独立评审晋级；实际样本、门禁阈值和成本在 DESIGN 批准，不自动将一次 2/2 转成稳定保证。对安全不变量保持确定性严格门禁，不允许概率阈值豁免。
验收：能识别本次变更退化与既有失败；同一基线比较；保留每次试验及聚合统计；所有 required regression 与 deterministic quality 均满足才能交付。

### EV-08 Product Acceptance（MUST）

真实安装/编译 CLI 的 subprocess 与 PTY 交互路径分开覆盖。包含登录、工作区信任、审批允许/拒绝/取消、@ 引用、/ 命令、Skill/MCP/Subagent、模型选择、会话恢复与错误处理。模拟 Provider 用于确定性验证；真实模型用于行为任务；明确每份证据是何种入口、依赖、模型和覆盖范围。Gateway/Worker 等后续按现有真实产品入口扩展。
验收：#176 对应每个场景存在可复现实测及负例；只有非交互 print 的通过不得标注 UI 验收；没有真实服务证据不得标注生产集成成功。

### EV-09 CI Integration（MUST）

保留独立 Quality Gate 与已批准的早启动 Eval。使用可信同仓 PR、单独 environment、最小权限、明确命名 Secret，禁止任意 fork/branch 获取评估密钥。执行预算包含请求数、输入/输出上限、时间、并发、总成本；当前 smoke 限额为每任务 8 请求、每请求 2048 输出 token、180 秒 CLI timeout；扩展成本预算和 provider quota 必须另行批准。自动按精确产物/任务/模型/评估器配置标识避免重复消费；失败证据保留、手动复测可追溯；日志与 artifacts 脱敏、访问和保留期受控。GitHub 配置与 API 研发前查阅最新官方文档。
验收：不受信任入口不能付费调用；达到预算能终止；失败有证据；两门禁不互相替代。现有 ruleset 是否实际强制 Eval、environment 是否限制 refs 仍需有权限的独立核查。

### EV-10 Evaluation Lifecycle（MUST）

从真实失败提取任务→复现→定位（产品/模型/评估器/环境）→研发修复→独立复验→稳定性晋级。记录精确版本及缺陷关联，支持本地复现与 CI 报告。维护任务漂移、数据集污染、版本更新、成本与失效清理。禁止为提高分数而修改独立 verifier 或隐藏失败；任何任务/评分变更独立评审。
验收：至少一个历史缺陷完整重现、修复、回归闭环（Checkpoint 误判可作候选）；报告能区分任务评分和 infrastructure failure。Evolution 自主优化不在本期。

## 6. 验收报告最小字段

Trial/Task/Suite ID 与版本、Ocean artifact/commit、Host 与执行模式、环境镜像 digest、模型 ID 与 provider、预算/配置版本、attempt、时间、退出/失败阶段、独立 grader 结果、允许状态修改证据、token usage 及缺失标记、可核实成本或 unknown、trace 关联 ID、脱敏 artifact 引用。保留实际失败，不上传原始密钥、提示或源码。采样与遥测丢失不得伪装成成功；独立 oracle 结果仍是最终事实之一。结构在 DESIGN 固定，不提前自造遥测协议。

## 7. 分阶段交付与设计前决策

| 阶段 | 交付与退出条件 |
| --- | --- |
| 0 · Requirements | PRD 评审、精确源码/覆盖审计及版本/许可证核对；确认成本与隐私范围 |
| 1 · Design + PoC | 对现有 runner、Gemini eval rig、Harbor Installed Agent 实现做完整对照；用相同两个任务验证真实 Ocean adapter、独立 grader、网络/权限、模型兼容、报告/ATIF 及清理；不得迁移旧门禁前删除现有 runner |
| 2 · Behavioral + OTel | 复用现有共享运行时和 Gateway SDK，最小可验收端到端 trace；接入初始真实产品行为任务；故障及安全负例通过 |
| 3 · Engineering suites | 扩展多文件/构建/测试任务，试运行 capability suite，按实际证据选择稳定回归；Harbor 若通过 PoC，适配而不是重复实现调度 |
| 4 · Independent acceptance | 精确版本的确定性、交互、行为、工程、性能及 release evidence 汇总至既有账本；不自动宣告所有 Host 交付 |

未决事项：Harbor 固定版本及许可证、是否直接适配/保留现有 runner；Gemini CLI test helper 实现细节；GenAI 规范版本与 exporter/跨进程上下文；全仓 telemetry 覆盖；成本/夜间运行额度与稳定性阈值；真实服务与交互的测试授权；现有 required checks/environment 访问策略。逐项关闭后才能批准相应 DESIGN 或实施阶段。Harbor PoC 不能为通过而使用 broad bypass permissions。

## 8. 治理

本 PRD 由已有 Engineering Harness 管理；#176 跟踪真实产品验收，#168/迁移 manifest 负责 Core 模块及能力对照。沿用 docs/engineering-harness/manifest.json，设计与证据成熟后只更新对应既有模块（EH-05/EH-08 等），不复制状态账本。本次不更改 manifest 状态，不创建新的 PR/Issue，不修改 CI、产品代码、权限或模型预算，也不宣称外部框架已集成。DESIGN.md 在 PRD 评审与选型证据齐备后编制。
