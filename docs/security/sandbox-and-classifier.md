# 沙箱边界与 Auto 分类器熔断

本文是 Ocean 沙箱与 Auto 分类器的如实声明：沙箱能挡什么、挡不住什么、
哪些运行面在沙箱之外、Windows 上是什么形态、分类器熔断如何计数。
口径参考 Anthropic 官方文档（Claude Code sandboxing / Auto mode，
2026-12-23 核查），Ocean 自有实现差异在文中明示。

## 沙箱不是安全边界

**沙箱不是安全边界（isn't a security boundary）。** 它降低的是
「模型误操作 / 被提示注入后一条命令直接毁掉工作区外文件」的概率，
不是对恶意代码的隔离保证。能决定 Ocean 跑什么命令的人（例如恶意
仓库里的指令）可以设法让命令在沙箱外重跑；要真正限制不可信代码，
请在容器或虚拟机里运行 Ocean。

Ocean 自研沙箱（`@ocean/sandbox`）的机制：

- Linux / WSL2：Landlock + seccomp user-notification 原生 helper，
  写限于批准的工作根、敏感目录 denyRead、网络只走域名 allowlist
  代理、环境从空构建（仅基础项 + user/managed 层显式透传的变量名）。
- macOS：Seatbelt（sandbox-exec）profile，语义与 Linux 对齐。
- 任一后端 setup 失败即拒绝执行（fail-closed），不降级无沙箱。

### 已知残留（未防，不要宣称已防）

- **无 pid / mount namespace**：沙箱进程与宿主同 pid namespace，
  同 uid 的 `/proc` 可读；没有独立 mount namespace 与新 `/proc`。
  （Anthropic sandbox-runtime 有独立 PID namespace + seccomp 禁再建
  namespace，Ocean 本批未补，属评估项。）
- **预置 hardlink 可写穿**：写按落点判定；若可写路径内预先存在指向
  沙箱外文件的 hard link，通过它可以写那个外部文件。Ocean 未宣称
  防住预置 hardlink（Anthropic 官方对 Linux 同样明说此残留、只禁
  沙箱内新建；macOS 不作承诺）。
- 理论 TOCTOU：路径检查与执行之间存在竞态窗口，靠权限链与审批
  兜底，不是形式化保证。

### 沙箱外运行面

沙箱只包 shell 命令（bash / PowerShell）及其子进程。以下运行面在
沙箱之外，靠权限规则、分类器与审批卡管辖，不受沙箱文件/网络策略
约束：

- 文件工具（file_read / file_write / file_edit / file_patch 等）
- hooks（PreToolUse / PermissionRequest 等宿主钩子）
- MCP server（本地 stdio 与远程）
- WebFetch / web_search、LSP、Skill 脚本等非 shell 工具
- Desktop 终端面板（用户自己启动的交互 shell）

## Windows：明示无沙箱 + fail-closed 开关

原生 Windows 没有 OS 沙箱，WSL1 也不支持；要用沙箱请在 **WSL2**
中运行 Ocean（或容器/VM）。Ocean 的口径与 Anthropic 内置沙箱一致，
但把「无沙箱」说在明处：

- Desktop 本地会话在 Windows 上常驻警告条（类 bypass 警告条），
  首条消息前即显示：Shell 无 OS 沙箱、权限链仍生效、WSL2 引导。
- `sandbox.failIfUnavailable: true`（类 Anthropic
  `failIfUnavailable`）是 fail-closed 开关：它蕴含启用沙箱，
  在无沙箱平台（原生 Windows / WSL1）**拒绝跑 shell**，绝不降级
  无沙箱继续。任一设置层设 true 即生效，其他层写 false 不能放松。
- `sandbox.enabled: true` 在不支持平台同样拒绝（Ocean 的已启用
  沙箱一直是强制的，不存在 Anthropic 默认的「不可用则降级」）。
- 两者都不设时 Windows shell 无沙箱运行——这是显式选择，UI 警告条
  常驻，不藏在默认里。

## Auto 分类器熔断（会话级计数）

判定权在服务端：只有 Auto 档 + 规则默认 ask 才进分类器；显式
ask/deny 规则、planning、dontAsk、Bypass 永不被分类器覆盖。

熔断按**会话**计数，不是按进程：

- 连续拦 3 次或累计拦 20 次，Auto 暂停、动作弹给人工批准；
  批准被弹动作即恢复 Auto（连续计数清零）。
- 累计计数在触发暂停时重置为 0；暂停状态保持到人工批准为止。
- 云端计数存 DB（`classifier_breaker_states`，每 user+session 一行），
  Gateway 与 Worker 原子递增同一行，换进程不能绕过；本地
  Desktop/CLI 是单进程，会话级内存计数即会话作用域。
- 计数 24 小时无活动过期回新计数；新会话永远从零开始。
- 无判定（分类器超时 / 响应解析失败 / 模型不可用）**永不静默
  放行**：动作转人工批准，且不计入拦截阈值（单列计数）；连续
  10 次无判定拒绝并终止回合。计数存储不可用（DB 故障）时同样
  转人工，不在不可证明的计数上放行。
- shadow 模式只审计、不计数、不改变决策。
