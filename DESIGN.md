---
name: Ocean
status: spec
colors:
  light:
    background: "hsl(20 40% 98%)"
    foreground: "hsl(0 2% 11%)"
    card: "hsl(0 0% 100%)"
    popover: "hsl(0 0% 100%)"
    primary: "hsl(20 86% 50%)"
    primary-foreground: "hsl(0 0% 100%)"
    secondary: "hsl(18 100% 90%)"
    muted: "hsl(22 17% 96%)"
    muted-foreground: "hsl(24 5% 43%)"
    accent: "hsl(20 17% 96%)"
    destructive: "hsl(0 84.2% 60.2%)"
    border: "hsl(20 13% 90%)"
    input: "hsl(20 13% 90%)"
    ring: "hsl(20 86% 50%)"
    sidebar: "hsl(22 17% 96%)"
    permission-warning: "#9a3412"
  dark:
    background: "hsl(60 2% 12%)"
    foreground: "hsl(0 0% 98%)"
    card: "hsl(60 2% 16%)"
    popover: "hsl(60 2% 16%)"
    primary: "hsl(20 86% 50%)"
    primary-foreground: "hsl(0 0% 100%)"
    secondary: "hsl(60 2% 22%)"
    muted: "hsl(60 2% 22%)"
    muted-foreground: "hsl(60 2% 70%)"
    accent: "hsl(60 2% 22%)"
    destructive: "hsl(0 62.8% 30.6%)"
    border: "hsl(60 2% 28%)"
    input: "hsl(60 2% 28%)"
    ring: "hsl(20 86% 50%)"
    sidebar: "hsl(60 2% 9%)"
    permission-warning: "#fdba74"
typography:
  sans: "Inter, sans-serif"
  display: "Manrope, sans-serif"
  overlay-title: "15px / font-medium / leading-snug"
  menu-row: "14px (text-sm), min-height 36px"
rounded:
  sm: "4px"
  md: "6px"
  lg: "8px"
  control: "8px (rounded-lg)"
  row: "12px (rounded-xl)"
  overlay: "16px (rounded-2xl)"
spacing:
  scale: "Tailwind CSS v4 default spacing scale (0.25rem base); no Ocean-specific spacing token is defined"
  overlay-padding: "16px (p-4) for the permission picker"
  menu-row-padding: "10px horizontal / 6px vertical (px-2.5 py-1.5)"
  submenu-gap: "4px"
shadows:
  ocean-overlay: "0 10px 30px rgba(0,0,0,0.1)"
  ocean-toast: "0 4px 24px rgba(0,0,0,0.06)"
  ocean-focus: "0 0 15px rgba(236,91,20,0.15)"
overlay:
  baseline: "permission mode picker"
  surface-class: "rounded-2xl border-border bg-card backdrop-blur-xl shadow-ocean-overlay"
  border-width: "1px (border, supplied by the consuming primitive)"
  backdrop-blur: "backdrop-blur-xl"
  card-alpha: "undecided; current implementation is opaque bg-card"
layers:
  navigation: 200
  popover: 300
  modal: 400
  modal-popover: 450
  tooltip: 500
  toast: 600
---

# Ocean DESIGN.md

本文件是 Ocean 的机器可读设计规格：预览原型与产品实现共同以它为依据。
令牌值只引用仓库现有真实来源；查不到或未定的值一律标「未定」，
不在本文件里发明数值。规格与现行实现不一致处，明确分开写「规格」与
「现行实现」，不把目标形态写成已落地。

## 1. 适用范围与状态

- 本文件规定令牌、组件归属、弹窗与右侧形态、预览标注层与验收
  规则；预览原型与产品实现都以它为准。
- §5 右侧双面形态已迁移落地：旧 `LocalSidePanes` 与旧 aside
  栏已删除，附件预览进 Files 页签；胶囊展开面仍独立保留，
  归属未定（见 §5.3、§8）。

## 2. 设计令牌

唯一令牌来源是 `packages/ui/src/styles/tokens.css`（`@ocean/ui` 的
`./styles/tokens.css` 导出，见 `packages/ui/package.json` exports）：
它只含令牌定义，预览原型与产品实现引用同一份变量。
`packages/ui/src/styles/index.css`（`./styles` 导出）`@import` 它，
只做 Tailwind `@theme` 主题桥（`--color-*`/`--shadow-*`/`--font-*`
引用令牌变量）与无痕逻辑，不再定义令牌值。
Web 与 Desktop 共用同一份；宿主各自只负责把系统偏好解析为根节点
`.dark` 类（`index.css:22-24` 注释与 `@custom-variant dark`）。
新颜色/圆角/阴影先加进 `tokens.css` 再使用，不在组件里写裸值；
确需裸值时在代码注释里说明原因。本文件 frontmatter 的核心颜色/
圆角/阴影/字体值与 `tokens.css` 由
`packages/ui/src/styles/design-tokens.spec.ts` 守卫比对，
改一处必须同步另一处。

### 2.1 颜色

浅色 `:root` 定义于 `tokens.css:25-131`，深色定义于
`tokens.css:133-176`（选择器为 `:root.dark` 与无痕面组合，见下）；
Tailwind 主题桥（`--color-*`）在 `index.css:25-162`。
核心值（HSL 三元组，引用时用 `hsl(var(--x))`）：

| 令牌 | 浅色 | 深色 | 来源行（`tokens.css` 浅/深） |
| --- | --- | --- | --- |
| `--background` | `20 40% 98%`（#fcf9f8） | `60 2% 12%`（#1f1f1e） | 27 / 136 |
| `--foreground` | `0 2% 11%`（#1c1b1b） | `0 0% 98%` | 28 / 137 |
| `--card` | `0 0% 100%` | `60 2% 16%`（#2a2a29） | 30 / 139 |
| `--popover` | `0 0% 100%` | `60 2% 16%` | 33 / 142 |
| `--primary` | `20 86% 50%`（#EC5B14） | `20 86% 50%` | 36 / 145 |
| `--secondary` | `18 100% 90%`（#ffdbce） | `60 2% 22%` | 39 / 148 |
| `--muted` | `22 17% 96%`（#F6F3F2） | `60 2% 22%` | 42 / 151 |
| `--muted-foreground` | `24 5% 43%`（#716B67） | `60 2% 70%` | 43 / 152 |
| `--accent` | `20 17% 96%` | `60 2% 22%` | 45 / 154 |
| `--destructive` | `0 84.2% 60.2%` | `0 62.8% 30.6%` | 48 / 157 |
| `--border` / `--input` | `20 13% 90%`（#E8E4E2） | `60 2% 28%` | 51-52 / 160-161 |
| `--ring` | `20 86% 50%` | `20 86% 50%` | 53 / 162 |
| `--sidebar` | `22 17% 96%`（#F6F3F2） | `60 2% 9%`（#171716） | 67 / 175 |
| `--permission-warning` | `#9a3412` | `#fdba74` | 57 / 166 |

状态色（success/warning/info/danger、thinking、category、
plan-premium）在 `tokens.css:55-64`（浅）与 `193-202`（深）以
Tailwind 调色板别名定义（别名引用宿主 Tailwind 主题的
`--color-*` 调色板变量）；终端/代码/diff/品牌渐变等专用色原始值
在 `tokens.css:70-150`（如 `--terminal-surface`；工作区终端面
`--terminal-pane-*` 只在 `:root` 定义、恒浅色），主题桥在
`index.css:72-129` 把它们桥为 `--color-*`。
无痕（incognito）面与深色共用同一组令牌（`tokens.css:162-164`
组合选择器）；`--ocean-normal-*` 镜像在 `index.css:171-234`，
`--color-*` 别名重解析在 `index.css:236-270`，会话面保留正常
主题的恢复逻辑在 `index.css:272-334`，无痕覆盖在
`index.css:336-345`，改色时不要绕过。

### 2.2 字体

- 字体族令牌 `--ocean-font-sans: "Inter", sans-serif`、
  `--ocean-font-display: "Manrope", sans-serif`
  （`tokens.css:129-130`），主题桥为 `--font-sans`/`--font-display`
  （`index.css:157-158`）；两款可变字体自带于
  `packages/ui/src/styles/fonts/`（`index.css:4-18` 的 `@font-face`）。
- 正文 `font-sans`、标题 `font-display tracking-tight`
  （`index.css:346-352`）。
- 弹窗标题 `text-[15px] font-medium leading-snug`
  （`packages/ui/src/components/ui/overlay-styles.ts:4`
  `OVERLAY_TITLE`）；菜单行 `text-sm`（同文件 `:5`）。

### 2.3 间距

- 现行实现没有 Ocean 专属间距令牌（`tokens.css`/`index.css` 无
  `--spacing*` 定义）：间距走 Tailwind CSS v4 默认刻度（0.25rem 基数；
  `apps/web/package.json:53`、`apps/desktop/package.json:59`
  均为 `tailwindcss ^4.3.5`）。
- 已成惯例的锚点值：权限弹窗内边距 `p-4`（16px，
  `packages/ui/src/components/chat/ChatInput.tsx:1077`）；
  菜单行 `min-h-9 gap-2.5 px-2.5 py-1.5`
  （`overlay-styles.ts:5`）；子菜单间隙 `SUBMENU_GAP = 4`
  （`overlay-styles.ts:14`）；按钮高 `h-9`/`h-8`/`h-10`
  （`packages/ui/src/components/ui/button.tsx:25-28`）；
  输入框 `h-9 px-3`（`packages/ui/src/components/ui/input.tsx:13`）。
- Ocean 专属间距刻度是否单独立令牌：**未定**。定版前新界面沿用
  上述锚点与 Tailwind 刻度，不自创中间值。

### 2.4 圆角

- `--radius: 0.5rem`（8px，`tokens.css:66`）；
  `--radius-lg/md/sm` = 8/6/4px，由主题桥从 `--radius` 派生
  （`index.css:128-130`）。
- 控件圆角 `CONTROL_RADIUS = rounded-lg`（8px，
  `overlay-styles.ts:12`，Button 引用见 `button.tsx:6,10`）。
- 菜单行 `rounded-xl`（12px，`overlay-styles.ts:3`）。
- 弹窗/卡面 `rounded-2xl`（16px，`overlay-styles.ts:2,11`）。

### 2.5 阴影

原始值定义于 `tokens.css:124-126`，主题桥为 `--shadow-ocean-*`
（`index.css:124-126`）；只用这三档，不叠多层：

- `--ocean-shadow-overlay: 0 10px 30px rgba(0,0,0,0.1)`——弹窗单层阴影。
- `--ocean-shadow-toast: 0 4px 24px rgba(0,0,0,0.06)`——toast。
- `--ocean-shadow-focus: 0 0 15px rgba(236,91,20,0.15)`——聚焦光晕。

### 2.6 层级

`packages/ui/src/components/ui/layers.ts:3-10` `UI_LAYER`：
navigation 200 / popover 300 / modal 400 / modalPopover 450 /
tooltip 500 / toast 600。浮层一律引用该表，不写裸 `z-*`。

## 3. 弹窗形态（以权限弹窗为基准）

所有弹窗、菜单、浮层共用一个卡面基准：权限模式选择器。
代码契约在 `packages/ui/src/components/ui/overlay-styles.ts:1-2`，
注释原文即「The permission mode picker is the visual baseline」。

规格形态：半透卡面 + backdrop blur +
1px 边框 + 16px 圆角 + 单层阴影。

现行实现值：

- 卡面类 `CHAT_OVERLAY_SURFACE =
  "rounded-2xl border-border bg-card backdrop-blur-xl
  shadow-ocean-overlay"`（`overlay-styles.ts:2`）：
  16px 圆角、`--border` 色边框、`backdrop-blur-xl`、
  单层 `shadow-ocean-overlay`（§2.5）。
- 1px 边框宽度由消费原语补 `border`：下拉菜单
  `components/ui/dropdown-menu.tsx:130-131,149-150`、
  Popover `components/ui/popover.tsx`（`PopoverSurface` 与
  `PopoverContent` 均含 `border`）、Dialog
  `components/ui/dialog.tsx`（`DialogContent` 含 `border`）。
  新浮层必须同样补 `border`，只引用 `CHAT_OVERLAY_SURFACE`
  本身没有边框宽度。
- 权限弹窗本体：锚定权限按钮向上弹出、`w-[340px] p-4 mb-2`
  （`ChatInput.tsx:1074-1077`），内容为 `ApprovalCenter`。
- **差距（未定）**：现行卡面是 `bg-card` 不透明底，blur 在其上
  不产生半透效果；带透明度的现成类只有 `.glass-morphism`
  （`bg-card/80 backdrop-blur-xl border border-border/40`，
  `index.css:355-357`），但它不是弹窗基准、圆角也未定。
  卡面透明度 alpha 取多少、是否改 `CHAT_OVERLAY_SURFACE`
  本身，**未定**；定版前实现与预览都不得
  自选 alpha 值冒充基准，预览里标注此差距。

弹窗行为通则：

- 本地与云端同一控件、同一弹窗完全一致，不做两套；能力链路
  没接就接通，不以隐藏/禁用代替统一。
- 锚定浮层点外或 Esc 关闭（Radix 原语默认行为）；模态 Dialog
  另有遮罩 `bg-black/40`（`dialog.tsx` `DialogOverlay`）。
- 菜单行高亮 `bg-muted`、行圆角 12px（`overlay-styles.ts:3`）；
  子菜单与主弹窗同形态、间隙 4px（`overlay-styles.ts:14`）。

## 4. 组件清单

共享组件库 `@ocean/ui`（`packages/ui/`，Web 与 Desktop 共用）。
基础原语从 `packages/ui/src/index.ts` 导出（20 条 export 语句，
`index.ts:1-59`）：

- 原语（`components/ui/`）：Button、Dialog 全家、Input、Tooltip、
  DropdownMenu 全家、Card、Popover（`PopoverSurface` + Radix
  Popover）、ConfirmDialog、AsyncConfirmDialog、Select、Textarea、
  Switch、SegmentedControl、Status、Skeleton、EmptyState、Toast；
  另有 app-status、ocean-mark、layers、overlay-styles、
  overlay-context 等内部件（同目录）。
- 产品组件（`components/`）：ApprovalCard、ApprovalCenter、
  BypassPermissionDialog、CapsuleAnchor、ChatSession、Sidebar、
  Settings/SettingsModal、GlobalSearchModal、KnowledgeBase、
  MCPServerManager、MCPElicitationDialog、PermissionManager、
  PlanReviewCard（在 `components/chat/`）、ProjectCreateModal、
  Projects、SkillLibrary/SkillManager、TaskPlan、ThinkingPills、
  UIRenderer、McpAppHost、GlobalToast 等。
- 会话组件（`components/chat/`）：ChatInput、ChatMessage(List)、
  ConversationHeader、EnvironmentSelector、BranchSelector、
  WorkspaceBindingChip、TodoBar、TokenUsageIndicators、
  ActivityPanel、WorkspaceTabs、ChangesPane、FilePane/CloudFilePane、
  TerminalPane、SideChatPane、BrowserPane、SimulatorPane、DiffCard、
  RewindDialog、EmptyState、HeaderIconButton 等。

清单以目录为准（`packages/ui/src/components/`），本节只定分组与
归属：新组件先放 `@ocean/ui` 共用，不在 Web/Desktop 各写一份；
审批卡、计划批准、权限档位、todo 条、环境选择是宿主拥有的系统
组件，生成式 UI 不得伪造系统卡。

### 4.1 输入框底部行与上下文栏位置

- 权限按钮固定在输入框底部行左侧、「+」按钮右侧，紧凑与展开
  两种布局下位置一致；本地与云端同一位置、同一形态。按钮文案、
  图标、弹窗形态与切档行为按 §3 与现行实现，不随位置变化。
- 模型按钮位置不变：输入框下方上下文栏右侧。上下文栏左侧为
  环境（Desktop 常驻）→ 文件夹 → 分支，Web 环境不常驻、走「+」
  菜单入口；发送第一条消息后环境/文件夹/分支隐藏，权限与模型
  仍可见、可改。
- 无痕会话中权限按钮与环境/文件夹/分支一同隐藏，模型仍展示。
  语音输入时底部行切换为语音控件，权限按钮随「+」一同不展示，
  退出语音后恢复原位置。

### 4.2 审批卡与工具活动

审批卡是宿主拥有的系统组件，本地与云端同一张卡、同一组动作，
不在两端各写一份：

- 标题是人话问句（「允许编辑 README.md？」「允许运行命令？」），
  带「需要您的输入」标识；不直出工具名、请求 ID 等内部标识。
- 标题下一行后果说明；路径/命令本体等宽展示，带工作目录（宿主
  已知时）；编辑类展示 diff 本体，写入类展示拟写入内容。参数不
  折叠成盲批：本体可见，完整参数只作次级详情。
- 动作行紧凑：添加备注、拒绝、始终允许（⇧⌘⏎）。备注点开才
  展开；拒绝时备注作为理由发给模型并继续对话，允许时备注保存
  在审批记录中。倒计时弱化显示，不单独占行；超时后卡片进入
  已超时态，动作不可用。
- 始终允许下拉四选项，各写清范围与后果：允许一次（⌘⏎，只执
  行这一次）、允许并切换到自动（执行这一次并把本会话权限切换
  为自动档，输入框权限档位同步）、会话规则（本会话内相同操作
  不再询问）、持久规则（精确规则写入用户设置，后续会话同样生
  效）。规则类选项展示将写入的精确规则；操作无法表达为精确
  规则时，该选项禁用并明示原因，不静默降级为允许一次，也不
  放宽为整工具放行。
- 批准直接授权当前这次工具调用本身；规则写入只影响未来调用，
  不靠新规则重新匹配放行当前调用。执行安全检查在批准后仍判
  「询问」不得推翻已批准的当前调用；只有硬性拒绝（deny 规则）
  能拒绝已批准调用，且必须明示。
- 硬性安全拒绝不弹审批卡、不提供放行入口：工具活动失败行明示
  命中的规则与「无法放行」。

工具活动在回合内归纳一行，可展开：

- 归纳行人话汇总（已编辑 X、已运行 N 个命令、+a −b），运行中
  形态为进行时（编辑中 X、运行命令中）；状态本地化，运行/完
  成/失败三色分明，不出现英文状态与裸工具名嵌套展开。
- 展开后逐项展示命令/路径本体与状态；编辑类展开 diff 卡，带
  撤销入口（本地 checkpoint 可撤销，云端明示不可撤销）。
- 失败收尾为人话错误（拒绝、未批准、超时、目标不存在、硬性
  拒绝分开表述），原始错误只在详情里；失败项不挂运行中状态。
  未批准类失败带「重新批准」入口；硬性拒绝不带放行入口。

### 4.3 受保护路径、自动档判定与检查点

受保护路径三条写入路径同一口径（文件工具、shell、界面文件
写入）：

- 工作区内任意深度的 `.git`、`.ocean` 路径段为受保护段，
  其下文件默认不可写：文件工具在权限判定阶段即硬拒绝
  （不弹审批卡、不提供放行入口，检查点层再兜底），shell
  写入形态（重定向含 `>|`、tee、原地编辑、复制/移动/
  删除/建目录、解压到受保护目录等字面目标，含嵌套字面
  shell、赋值前缀与 env/time/flock/watch/script/busybox
  等前缀包装，前缀自身的锁文件与日志目标同判）在命令
  审计层硬拒绝，界面文件写入同样拒绝，符号链接指向受
  保护文件按真实路径同样拒绝；三者审批批准都不能推翻。
  读取不受此限（凭据类文件另有读取保护）。受管 worktree
  只认工作根根部的 `.ocean/worktrees/<name>/` 前缀，其内
  普通文件按余下路径判定、其自身受保护段仍受保护；嵌套
  子目录下的同名形态不是受管 worktree，不豁免。
- 豁免清单是显式常量，现仅一项：工作根（主工作区或已授权
  附加根）根部的 `.ocean/launch.json`，仅此一处。豁免只
  解除受保护段的硬拒绝，不解除权限判定：文件工具与
  shell 写它同口径走正常权限三档（手动档弹卡、自动档
  送分类器判定、bypass 放行，deny/ask 规则与规划态优
  先）；创建其父目录、tee、复制的目录形态与 `-t` 形态、
  PowerShell 写它及父目录创建的组合命令同此三档，不因
  形态不同被硬拒绝或绕过规则。写入仍入检查点可撤销，
  沙箱对它与对其父目录的创建作精确例外（显式 deny 仍
  优先）；界面编辑它走既
  有确认形态。嵌套子目录或工作根之外的同名尾段（如
  `sub/.ocean/launch.json`、其他目录的
  `.ocean/launch.json`）不是豁免项，仍受保护。
- `.ocean/settings.json`、凭据与 MCP 配置、检查点与会话
  存储、技能与代理定义等不在豁免清单内：它们决定权限与
  执行面，模型经任何路径都不可写，用户改它们走设置界面
  或自己的编辑器。新增豁免项须先改本节清单再改代码。
- shell 审计只判定字面目标：含变量、通配、命令替换、解
  释器代码或归档内容的动态目标无法静态证明去向，不由
  审计层放行也不冒充已拦，仍走审批/自动档判定与沙箱，
  这是明示的残余风险；`cd` 进受保护目录后以相对路径
  写入按生效目录判定。版本控制命令自身维护 `.git` 不
  在此列（其权限走既有命令规则），但字面写受保护文件
  的形态（如指定配置文件、恢复/删除受保护路径）仍拦。

自动档判定顺序（手动档与 bypass 不经分类器）：

- 确定性只读复合命令直接放行，不送分类器、不弹卡：每段
  都是字面只读形态（`cd` 后接 `sed -n`/`ls`/`grep`/
  `cat`/`head`/`tail`/`wc`/`stat` 等只读命令，含管道
  只读段与只读重定向到空设备），且每个路径操作数经宿主
  校验在工作根内、无凭据与显式规则限制。任一段是写入形
  态（`sed -i`、写重定向、`tee`、删除/复制/移动等）整
  条不走确定性放行，回到正常判定；显式 ask/deny 规则、
  规划态与路径限制优先于确定性放行，永不被它推翻。
- 其余默认询问送两阶段分类器。第一阶段协议适配推理型模
  型：解析容忍推理前缀，但只认回复末尾独立成行的
  ALLOW/BLOCK 判定行或末尾的 JSON verdict；推理中的普
  通词、示例 JSON 与否定语境都不是判定，不猜。第二阶
  段同样只认末尾 JSON。输出上限须容得下推理加判定。
- 无判定回退定版：弹审批卡带原因，保留人工通道，不静默
  拦截也不放行。连续无判定达上限时终止回合的既有语义不
  变。分类器禁用、影子模式、熔断暂停同样弹卡并明示状
  态；无分类器模型报「不可用」而非「已禁用」，不让用
  户误以为自动档已判定过。
- 审批面在后果说明下展示一行自动档状态（本地化文案，
  主会话、侧聊与 CLI 审批面同一口径）：超时、判定不可
  解析、分类器不可用、已禁用、影子模式、熔断暂停分开
  表述，并说明「因此需要您确认」。手动档弹卡不展示此
  行（本就不经分类器）；云端审批实体未携带此状态时不
  展示、不伪造。CLI 外部审批在终端展示同一状态行；
  stdio host 的审批请求携带该状态与状态行，由 host 在
  其审批面展示。

检查点收录范围与失败呈现：

- 会话 scratchpad 与系统临时目录下的文件不入检查点：写
  入照常执行、权限判定不变，只是不建快照、不占回滚名额，
  工具结果不带 checkpointId。工作区内文件即使名字像临
  时文件仍入检查点（以位置判定，不以文件名判定）。精
  确授权优先于临时位置豁免：经精确授权写入的临时目录
  文件入检查点；宿主认证的 scratchpad 豁免仍优先。
- 工作区外经精确授权写入的文件，复核与回滚带同一授权回
  调重新判定，注册带会话附加根与 worktree 根，列表/
  预览/应用同一口径：授权仍在则复核通过，授权已撤销
  （含附加根被移除）则明确失败并说明，不以旧快照冒充
  当前授权，也不因复核缺授权把已成功写入误报为记录
  失败。
- 检查点记录失败横幅三面一致（主会话、侧聊、CLI）：本
  地化文案、无内部全路径（带空格路径同样脱敏）与英文
  原始错误（原始错误只进诊断日志），同一回合只出现一
  条；后续同回合失败更新同一条横幅的记录状态（部分/
  失败），不重复弹横幅，也不停在旧状态。行式终端
  （readline/print）无法原地更新已打印行时，回合末只
  打印一条带最终状态的横幅。

### 4.4 工具活动呈现、弹窗互斥与小项

命令类工具（shell 与 PowerShell，本地与云端同一口径）带可选
人话标题参数 `description`：模型用一句话说明这条命令要做什
么，宿主把它作为活动行与审批卡的标题行展示，命令本体仍完整
展示在其次。标题只作呈现，不参与权限判定、不进规则匹配，也
不能替代命令本体；缺失或为空时回退展示命令本体，不伪造标
题。标题单行展示，过长截断，完整文本在悬停提示中。

命令明细折叠 `cd` 前缀：命令以 `cd <目录> &&` 或 `cd <目录>;`
开头（可重复）时，明细行只展示折叠后的剩余命令，被折叠的
目录作为工作目录单独弱化展示；审批卡同口径，但完整命令仍
可在悬停提示与详情中看到，折叠不改变实际执行的命令，也不
影响权限判定。无法确定性解析的命令形态（引号未闭合、变量
展开等）不折叠，原样展示。

工具失败一律本地化收尾：拒绝、未批准、超时、目标不存在、
硬性拒绝、已取消、命令非零退出、输出超限、权限不足、目标
已存在、路径类型不符、参数无效、网络失败、限流与服务错误
分开表述；未归类的失败展示通用本地化文案，原始错误只进详
情，不作为主文案直出英文。失败项不挂运行中状态。

归纳行混合成败语义：全部成功为绿色完成；全部失败为红色失
败；部分成功部分失败为警告色，文案同时报已完成项与失败项
数，不用红叉掩盖已交付成果，也不用绿勾掩盖失败。运行中优
先展示进行时，失败计数在回合收尾后才定型。经 shell 写出的
交付物进入归纳：重定向、`tee`、复制/移动目标等字面写入目
标在命令成功后计入「已写入」清单，与文件工具写入同口径去
重；无法字面确定的写入目标不猜、不冒充已交付。

审批卡主按钮文案与可用范围一致：会话与持久规则都不可用时
主按钮写「允许」，不写「始终允许」；至少一种规则可用时才
写「始终允许」。下拉选项的禁用原因照旧明示。

弹窗互斥与层级：同一时刻只开一个锚定弹窗或菜单，打开新的
自动关闭已开的（权限弹窗、审批卡范围菜单、服务器菜单同此
口径），不互相遮挡。浮层层级一律引用 §2.6 层级表，不写裸
`z-*`。审批倒计时全站一种格式（分:秒，超过一小时为
时:分:秒）加同一文案，本地、云端、侧聊与外部审批面一致，
弱化显示不单独占行。

状态徽标与服务器菜单文案本地化：节点在线状态不直出英文；
服务器菜单两项按动作命名——「检测并添加开发服务器」表示让
模型探测项目并写入服务器配置，「启动开发服务器」表示启动
已检测到的服务器，两者不重叠、不混用。

### 4.5 模型预览工具与三面提示词

模型有一等预览工具 `preview`，本地与云端同一名称、同一参数、
同一结果形态：`action` 为 `status`（探测已配置与已运行的开发
服务器）、`start`（启动）、`stop`（停止）、`restart`（重启），
可选 `name` 指定命名服务器。工具接同一服务器管理器：探测读
`.ocean/launch.json` 与项目脚本、探活端口；启动的进程由管理
器持有，浏览器页签的服务器菜单与工具看到同一运行状态，停止
与重启作用于同一进程。模型不经 shell 探测端口、不自起后台
进程冒充预览，也不让用户去菜单里手动启动来代替工具调用。

权限口径与 shell 同档：`status` 只读不弹卡；`start`/`restart`/
`stop` 是会改变本机进程状态的操作，手动档弹审批卡（人话标题
写明启动/停止哪个服务器），自动档送分类器判定，bypass 放行，
deny/ask 规则与规划态优先。云端会话经本地节点执行同一工具；
无本地节点或工作区未绑定时工具明确报错说明缺什么，不伪造
已启动。启动失败（无开发脚本、配置无效、进程退出）把原因与
输出尾部返回模型，模型据此修复或如实报告，不静默重试同一
失败启动。启动成功返回预览地址；地址未就绪时返回运行状态
与输出尾部，不编造地址。

三面提示词（终端、桌面本地、云端）共用同一段工具分工与沟通
约束，单一事实源、逐字一致，不在各面各写一份：读文件用读取
工具、找文件用 glob、搜内容用 grep，不用 shell 的 cat/sed/ls
代替；改文件用编辑/写入工具，不用 shell 重定向或原地编辑
代替；shell 只做终端操作且每条带人话标题；预览用 `preview`
工具。沟通约束：全程用用户语言作答（代码与标识符除外），不
夹整段其他语言；简洁直接，先答所问；不自问自答、不提出用户
没问的问题再自己回答、不复述计划当问答。无工具的纯对话面
只带沟通约束，不带工具分工。

## 5. 右侧双面形态（已定版，已迁移）

右侧由两个面组成，互不替代：活动面板弹窗管「这个会话的状态与
动作」，工作区页签栏管「打开的工作面」。旧 `LocalSidePanes`
与旧 aside 栏已删除；附件/技能预览由 Files 页签承载。胶囊
展开面仍是独立面，归属未定（§5.3），不并入双面。

### 5.1 活动面板弹窗

- 入口：顶栏图标，快捷键 ⇧⌘A。
- 展示时机：新会话草稿态（无会话、无消息、未发送）不展示顶栏
  图标入口，⇧⌘A 同步不触发（不拦截按键）；发送第一条消息后
  展示，打开已有会话直接展示。无痕会话不展示活动面板。
- 形态：锚定入口图标的浮层，卡面走 §3 基准；**无标题行**，
  内容直接以 Environment 段开头；**无 X 关闭钮**；
  点外或 Esc 关闭。
- 内容段（顺序即展示顺序）：
  1. Environment（环境：本地/云端与工作目录等会话环境信息）
  2. Connectors（连接器）
  3. Changes 计数 + Create PR（改动计数与建 PR 动作同段）
  4. 侧边聊天（本主会话的侧聊列表：点开对应页签；每项可删除
     会话，删除须二次确认；无侧聊时显示空态文案；入口行新建
     或复用空草稿）
  5. 来源（sources）
  6. 上下文用量（context usage）
  7. worktree 清理
  8. warning（沙箱 env 等警告，只列变量名不列值）
- 各段在无数据时的空态文案与是否整段隐藏：**未定**，
  迁移时逐段定版，不先占位假数据。
- Environment 段只展示不保存：环境行无保存动作。分支行展示
  会话绑定的分支并明示发送后不可切换（换分支新建会话），
  不是可点击控件。
- Changes 段计数口径：本会话工具记录的改动卡聚合——文件数为
  去重后文件数，增删行数跨卡求和；与工作区页签栏入口/页签
  徽标、Changes 页签头部同一口径。云端与本地同源（消息内
  改动卡与本地工具卡按工具调用去重合并）。零改动显示空态
  文案，不显示 +0 −0；范围明示不含 working tree 实时对比。
- 会话隔离：侧边聊天、Create PR 状态与工作区页签栏归属单个
  会话；切换会话或回到新会话草稿时重置，不跨会话残留。
  草稿发送第一条成为会话时不重置（同一会话延续）。Create PR
  表单草稿（标题/正文/draft 勾选/确认态/表单开合）同属会话
  状态，切换会话或改绑文件夹时全部重置，上一会话输入不在
  下一会话出现、更不可提交；手动档确认后改动任一字段，
  确认失效、须重新确认。

### 5.2 工作区页签栏

- 形态：右侧栏，可收起/展开；展开时是多页签工作区。
- 全屏：页签栏（及无页签时入口列表顶行）有全屏按钮，右侧栏
  全屏展开覆盖窗口，再点退出，Esc 退出（菜单/查找开着时 Esc
  先关它们）；全屏不改栏宽与停靠位置，退出恢复原布局，
  调宽手柄全屏时不展示；收起右栏同时退出全屏。
- 栏宽：默认 600px 固定值，可左右拖拽调宽，
  范围 420–900px 且不超过窗口宽度的 60%；
  拖拽手柄在栏左边缘（9px 热区、悬浮/聚焦显 2px 线），
  拖动中主内容区同步让位，
  展开/收起按钮位置固定不动；记住上次宽度，
  收起再展开与重启后沿用，双击手柄恢复默认宽，
  方向键可微调。
- 默认入口列表（新建页签的入口与快捷键）：

  | 入口 | 快捷键 |
  | --- | --- |
  | Changes | ⇧⌘D |
  | Browser | ⇧⌘B |
  | Files | ⇧⌘F |
  | Terminal | ⌘J |
  | Side chat | ⌘; |
  | iOS Simulator | （无，**未定**是否给快捷键） |

- 页签行为：多页签并存；每个页签可关闭；可新增（从默认入口
  列表选）；可挪位（拖动重排）。页签是实例：Side chat 可多例
  并存，每个侧聊对应一个页签实例；Files 打开的文件各自是
  页签实例（见 Files 条目，一层页签）；其余 kind 单例，
  重复打开只聚焦已有页签。页签栏「+」菜单选 Side chat 新建一个侧聊
  页签；已有空侧聊草稿时复用该草稿页签，不堆积空侧聊。
  Side chat 页签标题取首条提问（未提问时为「侧边聊天」）；
  其余页签标题为 kind 名。页签 × 只关页签，不删会话；会话
  删除只在活动面板侧聊列表里做。
- 草稿态入口集：新会话草稿（无会话、无消息、未发送）右侧栏
  只展示工作区工具，Changes 与 Side chat 在发送第一条消息后
  才进入口列表与「+」菜单，⇧⌘D / ⌘; 在草稿态不触发、不拦截
  按键。已绑文件夹的本地草稿展示 Files / Terminal / Browser，
  检测到 iOS 项目（文件夹根或 `ios/` 下的工程标记）或本机
  模拟器可用时加 iOS Simulator，未检测到不展示。已选仓库的
  云端草稿展示只读 Files（所选仓库与分支，发送前即可读）与
  Browser，Terminal / iOS Simulator 不展示、不灰显，⌘J 不
  触发。未绑文件夹/仓库的草稿入口整组不展示，只给先选择
  文件夹（本地）/先选择仓库（云端）的本地化引导。入口集
  收缩时已打开的不在集内页签随之关闭（附件预览所在的 Files
  页签除外，它不是入口）；发送第一条后入口集补齐为全集，
  草稿期已打开的工作区页签保留。
- 默认收起（沿用现行）：收起后不保留图标轨，只留顶栏
  展开/收起按钮，位置固定。
- 顶栏可点性：草稿态无会话头，页签栏即窗口顶行，落在窗口
  拖拽区内；页签、页签 ×、「+」与调宽手柄必须从拖拽区中
  挖出（no-drag）并叠在拖拽区之上，点击真生效，不被窗口
  拖拽吞掉；展开/收起按钮的预留位不在挖出区内，仍可点。
- 快捷键 Desktop 与 Web 同等绑定、标签两面一致：入口列表与
  「+」弹窗显示的快捷键在两面都真生效，只在应用页面聚焦时
  拦截。活动面板 ⇧⌘A 在草稿态不触发（§5.1）。页签右键菜单
  Find 的 ⌘F 在焦点位于工作区页签栏内时打开当前页签查找；
  焦点在会话区时 ⌘F 是会话内查找。

Changes / Files / Terminal 页签形态（第 2 批）：

- Changes：对比范围是 range button + 菜单（非原生 select），
  只列数据能支撑的范围（本会话全部改动 / 单张改动卡）；
  working tree 实时对比未接入，范围项禁用并明示。文件列表
  （名/路径/+− 计数）可显隐、位置上方/左侧（… 菜单里
  File list position 子菜单选）；
  逐文件 diff 双行号、增删色、语法高亮、文件头折叠、状态
  字母（A/M/D/R）、viewed 圆圈；… 菜单 Go to file、Show
  file list、File list position、Find in changes、
  Collapse/Expand all、Side by side、Word wrap、
  Hide whitespace 均真生效，Reload 与外部打开无链路，禁用
  并明示原因。行内评论只存本会话本地并明示，可发到输入框；
  Rewind 接本地 checkpoint。
- Files：打开的文件即工作区页签，与其他工作区页签同一层
  （灰底圆角 pill），Files 面内不再有第二层文件页签条，
  未打开文件时只显示 Files 页签与树；预览/源码切换，
  Markdown 渲染预览；附件/技能预览是文件页签之一，
  关闭后回到此前文件页签，关闭最后一个文件回到 Files
  页签；文件树可显隐、位置只留左侧/右侧
  （默认左侧，… 菜单里 File tree position 子菜单选，无上方档）；
  … 菜单 Go to file or search、Show file tree、
  File tree position、Collapse all folders、Word wrap、
  Auto save、Tab size 均真生效；只读面与手动档的 Auto save
  禁用并明示原因。
  Files 行为口径（本地与云端同一形态，只差只读与未绑定文案）：
  - 文件页签：多开并存于工作区页签栏（同一层），页签标题为
    文件名、重名带父目录名消歧，悬浮显示完整路径，可拖动
    重排；可关闭（中键亦可），关闭活动页签接替相邻页签；
    有未保存改动的页签关闭前必须确认（保存并关闭/放弃并
    关闭/取消），不静默丢草稿；未保存以圆点加文案标识。
    切换文件页签同步文件树：展开祖先链、选中行高亮并滚动
    到可见；点树中文件打开或聚焦其页签，选中行高亮与活动
    页签始终一致。
  - 路径面包屑：文件头路径为 pill 层级（根→各级目录→文件），
    每级可点：目录级在文件树中展开、定位并高亮该目录，
    根级回到树顶，文件级定位当前文件行。
  - 显示更改：文件头开关在源码与本文件 diff 间一键切换。
    有未保存草稿时展示草稿与已保存内容的 diff 并明示；
    否则展示本会话记录的该文件改动（与 Changes 页签同一
    聚合口径，本地云端一致）；两者皆无时明示暂无更改及
    范围（不含工作区实时对比），不展示空白 diff 冒充。
    二进制与超大文件明示无法逐行 diff 的原因。
  - 打开下拉：文件头「打开」菜单含在外部编辑器打开
    （系统默认应用关联）、在文件管理器中显示、复制路径。
    本地路径限定在绑定工作区内；云端无本地文件，前两项
    禁用并明示原因，复制路径复制相对路径并明示，本地
    复制绝对路径。复制失败明示并给出路径文本。
  - 行号引用：代码预览、只读源码与可编辑源码行号槽均可
    点选单行、Shift 点选扩展范围、拖动扫选，选中行高亮；
    引用条展示路径与行号范围，「引用到对话」把
    `@路径#L起-L止` 写入对话输入框，随消息发送、模型
    在发送内容中直接收到；可清除选区。
  - 预览/源码：每页签独立切换并记住。Markdown 预览渲染、源码
    可编辑（本地）；图片预览直显（宿主回图片数据，上限 8MB，
    超限明示无预览），图片无源码面（SVG 源码可编辑）；代码预览
    只读带行号与语法高亮（超 2000 行明示截断），源码本地可编辑、
    云端只读；JSON 预览格式化展示、源码保留原文；二进制明示
    无预览。默认打开面：Markdown 与图片进预览，其余进源码。
  - 文件树：按类型彩色图标（常见扩展名与特殊文件名可辨，
    目录/包目录/Markdown/图片/代码/配置/压缩包/密钥/版本
    控制等各有色值，本地云端同一套），正文字体、目录名不带
    尾斜杠；目录优先、同类自然排序；默认只展开根层，打开
    文件只展开其祖先链；根节点行展示工作区名，全部文件可
    随根节点折叠/展开；树顶有刷新按钮，刷新已加载目录并
    重读无草稿的已打开文件，有未保存草稿的文件不覆盖并
    明示保留；包目录（.xcodeproj/.app 等）作叶子不展开
    内部结构，点击明示原因；选中行高亮。代码默认不换行，
    … 菜单 Word wrap 可开。位置左侧/右侧切换只换树与预览的
    左右次序，已打开文件页签、草稿、预览/源码选择与滚动位置
    不丢；本地与云端同一口径。
  - 文件树搜索：树上方常驻搜索框（已绑定工作区时），输入即按
    文件名子串过滤树、大小写不敏感，不匹配路径；未展开目录的
    命中同样浮现，命中文件所在目录自动展开显示路径上下文，
    目录名命中展示其子树；回车打开树序第一个命中文件；
    … 菜单 Go to file or search 显树并聚焦搜索框。无匹配给
    本地化空态说明并可一键清除；目录加载失败或过多导致结果
    可能不完整时明示，不把部分结果说成无匹配。清空搜索（清除
    按钮或 Esc）恢复全树与搜索前的展开态；搜索不改变已打开
    文件页签。隐藏口径在搜索中同等生效。
  - 隐藏口径：系统文件（.DS_Store、Thumbs.db、desktop.ini、
    AppleDouble、版本控制内部目录等）永不展示，搜索结果同样
    排除；点文件（.gitignore/.env/.github 等项目配置）默认展示
    并弱化，… 菜单「显示隐藏文件（点文件）」可关，关后被过滤
    的目录明示过滤原因而非报空。
  - 空态与错误分因明示（中文文案随语言包）：未绑定本地文件夹、
    未绑定云端仓库、已绑定但目录为空、无权限、绑定路径不存在、
    加载失败（带重试）；云端只读在页签栏下常驻明示，修改入口
    为让 agent 处理，不假装可编辑。
  - 状态不丢：附件/技能预览是文件页签之一，不整面替换文件面；
    打开、切换、关闭附件页签后回到此前文件页签，文件树展开、
    各页签草稿与预览/源码选择、滚动位置均保留；工作区页签
    切换同理（页签内容保活）。
  - 技能预览：保存技能把预览的 SKILL.md 导入用户技能库，
    保存中/已保存（带技能名）/失败原因明示；frontmatter 缺
    name 或 description、或无保存链路时禁用并明示原因，
    不放假按钮。
- Terminal：真 PTY 终端，语义写死如下，不做管道模拟：
  - 形态：恒浅色底黑字等宽（`--terminal-pane-*` 令牌，深色与
    无痕下也不变色）、无标题行、无重复头部、终端面内无独立全屏按钮（右栏全屏见 §5.2）；
    页签是灰底 pill。终端底色与右侧栏其他面同源一致（浅色
    `--background` 值），不使用纯白面。无清屏/重新启动按钮，
    也不设替代控件；清屏走快捷键与右键菜单，重新启动走右键
    菜单（退出/错误态另有回车与重试入口）。右键菜单含复制/
    粘贴/全选/清屏/重新启动。
  - 启动：打开页签即在绑定工作区启动用户 shell（登录 shell），
    提示符即输入处，块光标闪烁、内联输入；无启动按钮、无说明
    行、无底部输入框。打开终端是用户本人动作，权限档位不改变
    启动行为（档位管 agent 工具调用，不管用户自己的 shell），
    手动档也不弹确认。启动失败（原生 PTY 组件缺失、shell 不
    存在、工作区已删除、终端数达上限）进错误态明示原因，给
    重试与替代说明，不假装可用。
  - 输入：按键直达 PTY，行编辑、补全、历史、中文输入、全屏
    程序与作业控制均为真 TTY 语义；Ctrl+C 中断前台进程、
    Ctrl+D 发送 EOF；复制走选区快捷键/右键菜单（Ctrl+C 永远
    是中断，不兼复制），粘贴走括号粘贴，大粘贴分片有序送达；
    栏宽/窗口变化同步 PTY 尺寸。回滚 10000 行。
  - 生命周期：一个会话一个 shell。切换页签、收起右栏、切换
    会话、组件重挂都不结束 shell，输出在后台继续累积，回来
    时回放滚动缓冲并恢复提示符；草稿转正式会话时 shell 跟随；
    会话改绑其他文件夹时旧 shell 结束、在新文件夹新开。
    关闭终端页签是结束 shell 的明确动作，重开是全新 shell；
    shell 自行退出后停在退出行明示退出码/信号，按回车或经
    右键菜单重新启动才新开，不自动重启循环；重新启动保留
    滚动缓冲。
    应用退出结束全部 shell。
  - 分面：Web/云端会话无本地终端，明示需要 Desktop 本地绑定
    工作区，并给替代（输入框让 agent 运行命令，或在 Desktop
    本地会话打开），不渲染假终端。

Side chat / Browser / iOS Simulator 页签形态（第 3 批）：

- Side chat：每个侧聊是一个独立会话，归属挂主会话，消息不进
  主会话；本地与云端同一口径。云端侧聊是落盘会话（归属主
  会话，不进主会话列表，不可再挂侧聊）；本地侧聊是本机落盘
  会话（归属主会话，不进本地恢复列表、不同步）。刷新或重开
  主会话后，活动面板列表恢复全部侧聊，点开即恢复消息续聊；
  打开中的页签本身不跨刷新保留，与其余页签一致。删主会话
  连带删其侧聊。侧聊不读不写记忆；权限档跟随主会话当前档，
  本地云端一致。主会话尚不存在（新草稿未发送、无痕）时侧聊
  不可用，空态明示原因、输入禁用，不先建无归属会话。空侧聊
  只是草稿：首条提问发送时才落盘建会话，空草稿全主会话至多
  一个、重复新建复用它。面板内无侧聊切换排、无新建按钮，
  一个面板只承载一个侧聊；新建只走页签栏「+」菜单、默认
  入口列表、活动面板入口行与 ⌘;。输入框与主会话输入框是
  同一组件、同一形态，不做第二套：同一输入盒（紧凑/展开、
  圆角边框、占位文案、附件卡、技能芯片）、同一「+」菜单
  （Add files or photos、Add folder、Add to project、Skills
  子菜单、联网/知识库开关，均真接线）、同一斜杠与 @ 补全、
  同一语音输入链路（波形、取消、完成）、同一发送/停止。
  差异只有发送目标：回合进本侧聊会话，不进主会话；/clear
  清空本侧聊消息并保留会话归属，不清主会话。Add folder
  本地真加附加目录并随侧聊落盘恢复（计数芯片在输入框
  上方），云端与主输入框一致不展示该项。输入框下方上下文
  行与主会话发送后形态一致：环境/文件夹/分支不展示（侧聊
  绑定主会话的环境与工作区），权限与模型展示且可改，改的
  是侧聊跟随的主会话当前档与当前模型，不另设侧聊自己的
  权限/模型状态；无记忆开关（侧聊不读不写记忆）。输入
  禁用时占位文案明示原因（无主会话/加载中/加载失败/
  只读）。工具审批与提问在面板内以系统审批卡/提问卡呈现并可
  答复，本地云端一致，不丢弃、不降级为纯文本按钮。空态分
  四种并各自明示：未提问（说明独立性与落盘归属）、加载中、
  加载失败（可重试）、不可用（无主会话/只读）。
- Browser：本地 dev server 预览（探测 package.json 脚本与配置
  端口、localhost 端口探活、启动/停止/重启真进程；Desktop
  webview 预览可截图，Web iframe 截图明示不可用）；工具栏
  后退/前进/元素选择/刷新/地址；… 菜单 Save screenshot、
  Open HTML file、Edit configuration、Auto-open/Auto-verify、
  允许站点、Keep cookies、Clear browsing data、缩放与预览
  宽度均真生效或明示；云端明示无本地 dev server 并可预览
  已部署网址。
  - Edit configuration 编辑工作区 `.ocean/launch.json`
    （`script` 覆盖 dev/start/preview 探测、`port` 预览端口、
    `url` 显式预览地址），下次探测生效；文件不存在时以当前
    探测值建模板（不覆盖已有文件，手动权限档先确认）。
    配置无效（文件不可读、JSON 错误、非对象、未知键、script
    不存在、port/url 不合法等任一问题）明示错误且一律不启动，
    不回退探测、不静默换一个 server，文件中任一字段也不被
    部分采信；文件不存在才按探测走。运行中配置变无效时
    Restart 不可用（不先停掉再拒绝启动）。云端无本地
    dev server，该项禁用并明示原因。
  - Keep cookies 三档是三个不同的访客会话分区：始终＝持久
    分区（退出应用保留）；直到退出＝内存分区（本次运行内
    跨页签保留，退出清除）；从不＝每次打开页签新内存分区，
    关闭页签或切换档位时清除，选「从不」同时清除前两档
    已存数据。Clear browsing data 清当前档分区。无访客会话
    的面（Web iframe）三档禁用并明示原因。
- Files 页签的附件/技能预览：Save skill 把预览的 SKILL.md
  导入用户技能库并显示保存结果；frontmatter 缺 name 或
  description 时禁用并明示原因，保存失败显示错误，不假装
  成功。
- iOS Simulator：Edit/Device/View 菜单、设备选择器、缩放、
  手机框安装引导（真探测 Xcode/simctl 可用性，Open Xcode）；
  工具栏 Home/旋转 simctl 无接口禁用并明示，截图/录制/
  标注（截图标注保存）真生效；非 macOS/未安装明示引导，
  不假装嵌入。
- 活动面板剩余段：Connectors 状态（Gateway MCP 列表、
  折叠行待重连计数、重连真调用）、来源文件（附件+工具
  引用，点击打开 Files 页签，添加走附件链路）、上下文用量
  （实测优先，本地估算明示）、Create PR 真实链路（本地
  git 远程 + gh 登录，脏工作区/默认分支/gh 缺失逐项明示，
  云端明示无链路）。
- 页签右键菜单：Close / Close others / Close to the right /
  Find ⌘F / Reload（终端与侧聊禁用明示）/ Move to
  Left/Top/Bottom/Right / Move to new window；栏宽默认
  600px、420–900px 且不超过窗口 60%。

### 5.3 胶囊（capsule）归属

现行胶囊是消息流内联件：`CapsuleAnchor`
（`packages/ui/src/components/CapsuleAnchor.tsx`），由
`ChatMessage.tsx` 与 `ToolInvocationRenderer.tsx` 在消息内渲染。
它归活动面板、页签栏还是继续留在消息流，**未定**；定版前
不迁移、不在预览里画成已定形态。

## 6. 预览与标注层规则

预览 artifact 是原型，不是示意图：

- 图内只画产品 UI 本身，形态、文案、控件行为与本规格一致；
  控件可点且还原真实行为（进出、关闭、切换真生效），
  做不到的显式标占位，不放假控件。
- 标注（编号、问题说明、现状/目标对照文字）与产品 UI 分层：
  标注放在图外，或做成可开关的标注层且**默认关**；
  打开标注不得改变产品 UI 的布局与尺寸。
- 现状图跟进最新 `main`：每次更新注明基线 SHA；已解决项删
  描述只留存档计数，未解决项编号稳定、不静默重排。
- 预览与实现共用同一份令牌：预览直接引用
  `@ocean/ui/styles/tokens.css`（§2）的变量，不复制数值；
  预览里出现的颜色/圆角/阴影必须能指回 §2 的令牌，
  新增视觉值先改 `tokens.css` 与本文件再进预览。

## 7. 验收两点

1. **预览点验定版**：形态类改动先在预览里逐个控件点验
   （入口、进出、关闭、默认态、本地/云端一致），定版后才进
   实现；规格没写明的可见语义（生效时机、发送后展示或隐藏、
   默认值）先摆选项定版，不自选。
2. **实现真实路径 + 视觉对照**：实现交付前从新会话草稿走
   完整真实路径（选非默认文件夹和分支、发送、看结果与报错），
   悬浮/焦点交互在 Electron 里跑；同时与定版预览逐项视觉
   对照（控件、空态、多余行、弹窗形态）：定版预览截图与实现
   截图按面清单 `scripts/engineering/browser/visual-surfaces.json`
   同名放入两个目录，跑
   `node scripts/engineering/browser/visual-compare.mjs
   --baseline <预览截图目录> --candidate <实现截图目录>
   --out <偏差清单.json>` 生成逐面偏差清单（尺寸/像素差异率/
   平均色差，阈值可配；目标面实现未迁移时以缺失项列出）。
   组件/运行时测试与
   PR 轻型 CI 绿不等于验收通过；真机（Electron/Windows）
   未验证时明说未验证。

## 8. 未定项汇总

以下事项未定，实现与预览都不得自选：

1. 胶囊归属（§5.3）。
2. 弹窗卡面透明度 alpha 与是否改 `CHAT_OVERLAY_SURFACE`
   本身（§3 差距）。
3. Ocean 专属间距刻度是否单独立令牌（§2.3）。
4. 活动面板各段空态/隐藏规则（§5.1）。
5. iOS Simulator 是否给快捷键（§5.2）。

未定项定版后回写本文件对应章节并从本节删除，不另建规格文件。
