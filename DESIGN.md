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

本文件是 Ocean 的设计文档，只规定设计：令牌、组件、布局、
交互形态与呈现状态。功能行为、判定、存储与状态机语义不在
本文件，见 `docs/specs/` 下按域拆分的规格；本文件对应章节
只留呈现形态与规格链接。
令牌值只引用仓库现有真实来源；查不到或未定的值一律标「未定」，
不在本文件里发明数值。规格与现行实现不一致处，明确分开写「规格」与
「现行实现」，不把目标形态写成已落地。

## 1. 适用范围与状态

- 本文件规定令牌、组件归属、弹窗与右侧形态、预览标注层与验收
  规则；预览原型与产品实现的视觉形态以它为准。
- 行为语义规格在 `docs/specs/`：权限审批、预览工具与提示词、
  统一记忆、设备回合与通知、会话可靠性、工作区面板行为、
  输入框与消息流、设置与配置。
  设计与行为冲突时先摆出来定版，不在本文件里改语义。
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
  MCPElicitationDialog、PermissionManager、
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
组件（其授权语义见 `docs/specs/permissions-and-approval.md`）。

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

### 4.2 审批卡与工具活动（呈现）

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
- 批准授权范围、规则生效范围与硬性拒绝语义见
  `docs/specs/permissions-and-approval.md`；卡面只呈现其结果：
  硬性拒绝不弹卡、无放行入口，失败行明示命中规则。

工具活动在回合内归纳一行，可展开：

- 归纳行人话汇总（已编辑 X、已运行 N 个命令、+a −b），运行中
  形态为进行时（编辑中 X、运行命令中）；状态本地化，运行/完
  成/失败/未运行分明，不出现英文状态与裸工具名嵌套展开。
- 展开后逐项展示命令/路径本体与状态；编辑类展开 diff 卡，带
  撤销入口（本地 checkpoint 可撤销，云端明示不可撤销）。
- 失败与未运行收尾为人话原因（拒绝、未批准、超时、目标不
  存在、硬性拒绝分开表述），原始错误只在详情里；失败与未
  运行项不挂运行中状态。未批准类带「重新批准」入口；硬性
  拒绝不带放行入口。

### 4.3 受保护路径、自动档判定与检查点（呈现）

判定与收录语义见 `docs/specs/permissions-and-approval.md`。
本节只定呈现：路径校验未通过而询问时，审批面在后果说明下
展示一行本地化原因（符号链接别名、无法证明只读等，主会话、
侧聊与 CLI 同一口径），不写成规则拒绝；硬性拒绝的失败行按
原因分类表述（规则拒绝与安全限制拒绝分开），原始错误只进
详情。审批面在后果说明下展示一行自动档状态
（本地化文案，主会话、侧聊与 CLI 同一口径），分开表述超时、
判定不可解析、分类器不可用、已禁用、影子模式、熔断暂停，
并说明「因此需要您确认」；手动档不展示此行，云端未携带
状态时不展示、不伪造。检查点记录失败横幅三面一致：本地化
文案、无内部全路径与英文原始错误，同一回合只出现一条，
后续失败更新同一条的记录状态。

### 4.4 工具活动呈现、弹窗互斥与小项（呈现）

命令类工具（shell 与 PowerShell，本地与云端同一口径）带可选
人话标题参数 `description`：模型用一句话说明这条命令要做什
么，宿主把它作为活动行与审批卡的标题行展示，命令本体仍完整
展示在其次。缺失或为空时回退展示命令本体，不伪造标题
（标题与判定关系见 `docs/specs/permissions-and-approval.md`）。标题单行展示，过长截断，完整文本在悬停提示中。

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

归纳行混合成败语义：全部成功为完成；整组无成功且有失败
时，归纳行报失败数、首个失败项的人话标题与短原因，多于
一项再报「等 N 项失败」（N 为其余失败项数），展开逐项列
出每一项的状态与原因；部分成功部分失败为警告色图标，文
案同时报已完成项与失败项数，不用红叉掩盖已交付成果，也
不用绿勾掩盖失败。被拒绝或未执行的项写「未运行」，单独
计数，不计入失败或成功，展开行明示未运行与原因。标红只
落在失败计数与失败图标上，标题、原因与成功文案不标红；
成功行不加对勾。运行中优先展示进行时，失败计数在回合收
尾后才定型。计数语义见
`docs/specs/composer-message-flow.md` §8，交付物计数口径见
`docs/specs/permissions-and-approval.md`。主会话与侧聊同一
呈现。

思考行呈现：正在输出的那一段读作「思考中」，已结束的段
落读作已完成的思考，即使回合仍在输出其他内容；同一回合
至多一行「思考中」。主会话与侧聊同一呈现，语义见
`docs/specs/composer-message-flow.md` §8。

审批卡主按钮文案与可用范围一致：会话与持久规则都不可用时
主按钮写「允许」，不写「始终允许」；至少一种规则可用时才
写「始终允许」。下拉选项的禁用原因照旧明示。

弹窗互斥与层级：同一时刻只开一个锚定弹窗或菜单，打开新的
自动关闭已开的（权限弹窗、审批卡范围菜单、服务器菜单同此
口径），不互相遮挡。浮层层级一律引用 §2.6 层级表，不写裸
`z-*`。审批倒计时全站一种格式（分:秒，超过一小时为
时:分:秒）加同一文案，本地、云端、侧聊与外部审批面一致，
弱化显示不单独占行。

状态徽标与服务器菜单文案本地化：连接徽标写明是命令行守
护进程与服务端的连接（已连接/未连接），不写笼统的「节点
离线」，不直出英文；桌面端未连接时提示明示本机执行不受
影响，网页端说明守护进程用途与启动方式；状态未知不冒充
未连接。语义见 `docs/specs/session-reliability.md` §6。
服务器菜单两项按动作命名——「检测并添加开发服务器」表示让
模型探测项目并写入服务器配置，「启动开发服务器」表示启动
已检测到的服务器，两者不重叠、不混用。

### 4.5 模型预览工具与三面提示词（呈现）

工具与提示词语义见 `docs/specs/preview-tool-and-prompts.md`。
呈现口径：启动/停止审批卡用人话标题写明哪个服务器；无本地
节点、未绑定或启动失败时明示缺什么与失败原因，不伪造已启动
或预览地址。

### 4.6 统一长期记忆（呈现）

存储、可见域、裁决与召回语义见 `docs/specs/memory.md`。
呈现口径：管理界面逐条明示来源、可见域与待确认状态，可批准
生效、删除、改可见域；暂停时新建/编辑/批准拒绝并明示，列表、
删除与重置始终可用；召回与检索结果带记忆标识、来源与可见域。

### 4.7 设备回合的执行与权限（呈现）

执行链、档位上限、强制确认与回执语义见
`docs/specs/olo-device.md`。呈现口径：付款与发消息强制确认
走同一张审批卡且只给允许一次；设备动作结果明示已派发、
未验证，不冒充已执行；降级状态明示，不展示假开关。

### 4.8 触达与通知中心（呈现）

状态机、刷新与隔离语义见 `docs/specs/olo-device.md`。
呈现形态：顶栏铃铛入口带未读徽标（零未读不展示，超过 99
显示 99+），点开为锚定铃铛的列表浮层，卡面走 §3 基准；
新会话草稿与已有会话都展示，无痕与胶囊面不展示，未登录
不展示。列表按时间倒序，全部 / 未读两档筛选；每条展示
正文、时间与状态，未读带圆点与加粗正文，终态不给动作。
加载中、空态（区分全部为空与无未读）、加载失败带重试
均为明示状态。列表底部明示系统通知状态：桌面端回合与
审批系统通知已接入；Web 端展示浏览器通知授权状态与开启
入口，已拒绝时明示需在浏览器设置中允许，不展示假开关。

### 4.9 会话面横幅与列表形态

行为语义见 `docs/specs/session-reliability.md`，本节
只定视觉形态。

- 会话面横幅：位于消息列顶部（与消息同一列宽），圆角卡面
  （`rounded-xl`）、destructive 描边与浅底、左对齐说明文字
  （`text-sm`），重试入口为右侧小按钮（描边、`text-xs`）；
  多条横幅纵向堆叠，间距与消息段一致，不遮挡已展示消息。
- 侧栏横幅：位于会话列表区顶部，圆角（`rounded-lg`）、
  destructive 描边与浅底、`text-xs` 说明文字，重试入口为
  右侧下划线文字按钮；列表读取失败与动作失败各一条，
  已有列表保留在其下方展示。读不了的本机会话文件在
  横幅内逐行列文件名（等宽、单行截断）与原因类别，
  并明示需手动处理；只有列表级失败才带重试入口。
- 会话列表：服务端行与仅本机行同一行形态（标题、文件夹
  标识、行菜单），不以徽标区分来源；归档会话进侧栏
  「已归档」列表，与主列表同一行形态，可恢复。
- 搜索结果行：标题下展示命中片段，归档会话带归档标识；
  结果不完整时在结果区明示，无结果与搜索失败分开表述。
- 导出入口：会话行菜单内触发，本地与云端同一入口形态；
  失败以横幅形态提示，不生成空文件。

### 4.10 输入框附件卡、排队列表与消息编辑区形态

行为语义见 `docs/specs/composer-message-flow.md`，本节
只定视觉形态。主会话与侧聊、本地与云端同一形态。

- 附件卡：输入框内顶部横排换行，圆角卡面；图片卡左侧
  36px 方形缩略图（圆角、描边、裁切填充），非图片为文件
  图标；文件名单行截断。上传中卡面弱化、文件名呼吸态；
  失败卡为 destructive 浅底与描边，文件名下第二行失败
  原因小字，右侧重试文字按钮；删除钮悬浮或聚焦时出现
  在卡右端。
- 排队列表：输入框上方纵向堆叠的圆角行，与输入框同宽；
  每行左侧状态小字（排队中为中灰、失败为 destructive），
  中间消息摘要单行截断，右侧取消钮；失败行 destructive
  浅底与描边，带重试文字按钮。
- 发送区：运行中停止钮（深色圆钮、方形图标）与发送钮
  （品牌色圆钮、上箭头）并排；空草稿且空闲时发送钮位置
  为语音钮。
- 消息编辑区：原地替换消息正文，卡面文本域加右下取消与
  保存并发送按钮；附件不随重发的提示与失败原因在文本域
  下小字行，分别为 warning 与 destructive 色。
- 失败重试入口：失败消息动作行内 destructive 色图标加
  文字按钮，与其他消息动作同行。
- @ 菜单截断行：列表末尾不可选的中灰小字行，说明仅显示
  部分匹配或来源列表已截断；不带高亮与回车标识。

### 4.11 设置配置面形态

行为语义见 `docs/specs/settings-configuration.md`，
本节只定视觉形态。本地与云端同一形态。

- 设置左栏：搜索框在页签列表上方；过滤后只剩匹配页签行，
  无匹配时列表区为中灰小字空态；页签行形态与未过滤时
  完全一致，不加高亮标记。
- 供应商页：纵向卡片列表，每卡一行供应商名加来源小字
  （界面配置、环境变量、未配置）与启用开关，右侧编辑与
  删除图标钮；展开编辑区为卡内表单（API Key 密码框、
  Base URL、模型列表），底部连通测试、取消、保存按钮行，
  测试结果为状态色小字行。未配置卡弱化呈现，入口为
  「添加」文字按钮。
- 只读态（非管理员）：供应商与连接器页顶部一行中灰说明，
  写控件禁用并带原因提示，卡片与行形态不变。
- 连接器页：复用连接器管理列表与表单弹窗；远程表单在
  传输选择下出现 URL 与请求头字段，本地字段随之隐藏；
  行内 OAuth 状态为小字加连接或断开文字按钮，连接器 id
  为中灰等宽小字。
- 项目菜单：置顶项带状态切换文案，置顶项目行名左侧
  置顶图标；已归档项目在项目列表下方折叠区，行弱化
  呈现、菜单含恢复项；永久工作树已建时菜单项展示分支
  名。禁用项保留原位并带原因提示，不隐藏。

### 4.12 触达、断线与更新呈现

行为语义见 `docs/specs/notification-reliability.md`，本节
只定视觉形态。本地与云端、Web 与 Desktop 同一形态，
系统通知与角标按平台能力呈现。

- 侧栏会话行圆点：标题右侧、行菜单左侧。待审批为
  warning 色呼吸圆点，运行中为品牌色圆点，未读完成为
  前景色实心圆点；同一行只展示最高优先级一颗，圆点带
  无障碍标签说明状态。折叠侧栏不展示圆点，角标仍计数。
- 离线与重连横幅：会话面消息列顶部，形态同 §4.9 会话面
  横幅，离线为 warning 描边与浅底、重连中带旋转图标，
  文案明示排队与自动恢复，不遮挡输入框与已展示消息。
- 更新横幅：窗口顶部居中浮层卡面（走 §3 基准阴影与
  圆角），左侧版本说明、右侧主按钮（打开下载页或立即
  刷新）与稍后提醒文字按钮；不遮挡标题栏拖拽区与
  右侧栏开关。
- 错误边界兜底面：占满该面区域的居中卡面，图标、说明
  与重试主按钮、刷新整页面文字按钮；不展示堆栈，侧栏
  兜底面收窄时文案换行不溢出。
- Web 标题角标：页面标题前缀 `(n)` 计数，清零后恢复
  原标题；桌面角标走系统应用角标，不在界面内重复画。

### 4.13 探索目录形态（呈现）

行为语义见 `docs/specs/explore-extensions.md`，本节只定
视觉形态。本地与云端同一形态、同一控件；入口名「探索」
不变。目录只有一个面，不设目录与自定义服务器的分段页签。

- 顶部：标题加一行副标题，其下为搜索框（占满剩余宽）、
  页签分面（全部 / 连接器 / Skills，分段控件）、常驻
  「筛选：全部⌄」按钮（带当前选中值，不是图标按钮）、
  黑色「添加」下拉按钮（带下箭头）。筛选菜单两级：
  一级为所有类别、主题 / 部门 / 行业 / 日常生活 / 学科
  （悬浮展开二级子菜单，主菜单保持展示）、分隔线下
  类型组（全部 / 最新 / 已认证 / 社区 / 桌面扩展）与
  状态组，每项右侧计数、选中带勾。工具栏下方一行
  热门分类快捷项（带计数，横向滚动不换行）。顶部区
  固定在滚动区之外，高度与控件位置滚动全程恒定，标题
  不缩放不位移，实底加发丝线，无毛玻璃；仅条目列表在
  下方滚动。窄窗时搜索框独占一行，其余控件换行不
  溢出，子菜单不超出窗口。
- 分区按分类组织，不按来源：您的 / 热门 / 最新添加，
  其后部门、行业、日常生活、主题各轴分类分区（标题
  为分类名加所属轴小字与计数），最后已认证、社区
  类型分区；Skills 面同一口径。无数据分区整段不
  展示。每区标题行右侧「显示全部 →」：分类与类型
  分区点击即以该分类筛选，您的 / 热门展开后变
  「收起」；未展开时每区至多六条。搜索或筛选生效时
  改为单一结果列表，不分区。
- 条目双列（窄窗单列）：真实图标（加载失败回退首字母
  占位，不破版）、名称加验证徽标、一句
  简述截断，下行小字为形态组合与来源（如「连接器 ·
  由 X 提供」；形态组合由条目形态字段派生，来源取
  发布者字段，自定义服务器与本地技能显示其真实来源
  类别，不编造发布者）。行间细分隔线，不用卡片框。
  已授权 / 已安装 / 自定义条目右侧显示状态与「…」
  菜单；未装条目右侧显示「+」添加入口；需要处理为
  warning 色并带原因一行。点行进详情页。
- 详情：整页形态，面包屑「探索 > 条目名」与返回；
  头部图标、名称加验证徽标、发布者与一句用途，右上角
  黑色连接 / 添加主按钮，已连显示状态与管理菜单。面包屑
  与头部固定在滚动区之外，高度与位置滚动全程恒定，实底
  加发丝线，仅下方内容滚动；返回控件不被桌面标题栏拖拽
  区覆盖，点返回恢复目录滚动位置与页签、搜索状态。详情
  内容区左右内边距与最大宽度与目录页同一口径，切换时
  内容左右边缘对齐不横跳。其下
  示例提示区（浅色底、条目式示例行、行尾箭头）、长
  描述、包含组件区、信息区（标签加值两列）、权限与
  接入步骤分组。窄窗单列不溢出。自定义服务器详情同为
  整页，内含端点 / 传输 / 请求头（掩码）/ OAuth /
  健康状态与启停、编辑、删除管理，不另设管理面。
- 授权确认：弹窗写清账号、数据范围、读写档位与撤销
  方式，主按钮为确认授权，取消为文字按钮；不盲批。
- 空态与错误态：居中图标、说明与恢复动作，形态同
  §4.12 错误边界兜底面；搜索无结果与目录为空文案分开。

### 4.14 项目形态（呈现）

- 列表：标题、搜索、排序与右上角黑色「新建项目」单按钮
  同行；条目卡片为图标、名称、日期，置顶在前。无云端/
  本地双入口。
- 创建弹窗：名称、目标、文件夹三段，取消与新建项目
  双按钮，主按钮黑色。
- 项目页：面包屑、标题加置顶与更多菜单；中列新会话
  输入框与最近会话列表；右列指令、记忆、上下文三段
  卡片。窄窗单列，右列下移。语义见 `docs/specs/projects.md`。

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
- Changes 段展示文件数与增删行数，零改动显示空态文案，
  不显示 +0 −0，范围明示 Working tree 未提交口径；
  计数聚合与会话隔离口径见 `docs/specs/workspace-panels.md`。
- Create PR 表单为会话内形态，切换会话不残留上一会话输入
  （重置语义见同一规格）。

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
  只展示工作区工具；Changes 是工作区工具，绑了目录/仓库即
  进入口列表与「+」菜单、⇧⌘D 真触发；Side chat 在发送第一
  条消息后才展示，⌘; 在草稿态不触发、不拦截按键。已绑
  文件夹的本地草稿展示 Changes / Files / Terminal / Browser，
  检测到 iOS 项目（文件夹根或 `ios/` 下的工程标记）或本机
  模拟器可用时加 iOS Simulator，未检测到不展示。已选仓库的
  云端草稿展示 Changes 与只读 Files（所选仓库与分支，发送前
  即可读）与 Browser，Terminal / iOS Simulator 不展示、不
  灰显，⌘J 不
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
  三档 Working tree（默认）/本会话（含单次改动子项）/分支，
  Working tree 内已暂存/未暂存/未跟踪/冲突分组呈现；文件
  列表可显隐、位置上方/左侧；逐文件 diff 双行号、增删色、
  语法高亮、文件头折叠、状态字母、viewed 圆圈；… 菜单各项
  真生效，无链路项禁用并明示原因。三范围、评论、撤销与
  Rewind 语义见 `docs/specs/workspace-panels.md`。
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
  Files 呈现口径（本地与云端同一形态，只差只读与未绑定文案；
  判定与状态语义见 `docs/specs/workspace-panels.md`）：
  - 文件页签多开于同一层，标题为文件名、重名带父目录消歧，
    悬浮显示完整路径，可拖动重排、中键关闭；未保存以圆点加
    文案标识，关闭前确认，不静默丢草稿。切换页签同步文件树
    展开祖先链、选中高亮并滚动到可见。
  - 路径面包屑为 pill 层级（根→各级目录→文件），每级可点
    定位；文件头显示更改开关在源码与 diff 间切换，无更改
    明示范围，二进制与超大文件明示原因。
  - 文件头「打开」菜单含外部编辑器、文件管理器显示、复制
    路径；云端前两项禁用并明示，复制口径明示，失败给出路径。
  - 行号可点选、Shift 扩展、拖动扫选，引用条展示路径与
    行号范围并可引用到对话、可清除选区。
  - 预览/源码每页签独立切换并记住；Markdown 与图片默认进
    预览，其余进源码；图片直显、超限明示，代码只读预览带
    行号高亮、超限明示截断，二进制明示无预览。
  - 文件树按类型彩色图标（本地云端同一套），目录优先自然
    排序，默认只展开根层，根节点行展示工作区名可折叠；
    树顶刷新按钮；包目录作叶子点击明示原因；代码默认不换行。
  - 树上方常驻搜索框按文件名过滤，命中目录自动展开，回车
    打开首个命中，无匹配本地化空态可一键清除，结果可能
    不完整时明示，清空恢复搜索前展开态。
  - 隐藏文件呈现：系统文件永不展示，点文件默认展示并弱化，
    … 菜单可关，关后明示过滤原因。
  - 空态与错误分因明示；云端只读常驻明示，不假装可编辑。
  - 附件/技能预览是文件页签之一，切换关闭后回到此前文件
    页签；技能保存结果与禁用原因明示，不放假按钮。
- Terminal：恒浅色底黑字等宽（`--terminal-pane-*` 令牌，
  深色与无痕下也不变色，与右栏其他面同源，不用纯白面）、
  无标题行、无重复头部、无独立全屏按钮（右栏全屏见 §5.2）、
  页签灰底 pill；无清屏/重新启动按钮，清屏走快捷键与右键
  菜单，右键菜单含复制/粘贴/全选/清屏/重新启动。打开页签
  即启动 shell，提示符即输入处、块光标内联输入，无启动
  按钮、说明行与底部输入框；启动失败进错误态明示原因给
  重试。退出后停在退出行明示退出码/信号，回车或右键重启。
  Web/云端无本地终端时明示需要 Desktop 本地绑定并给替代，
  不渲染假终端。PTY 与生命周期语义见
  `docs/specs/workspace-panels.md`。
Side chat / Browser / iOS Simulator 页签形态（第 3 批）：

- Side chat：面板内无切换排、无新建按钮，一个面板只承载
  一个侧聊；新建走页签栏「+」、默认入口列表、活动面板入口
  行与 ⌘;。输入框与主会话同一组件同一形态（输入盒、附件卡、
  技能芯片、「+」菜单、斜杠与 @ 补全、语音、发送/停止），
  上下文行与主会话发送后一致：环境/文件夹/分支不展示，
  权限与模型展示可改，无记忆开关。输入禁用占位明示原因；
  审批与提问以系统卡呈现可答复；空态分未提问、加载中、
  加载失败（可重试）、不可用四种并各自明示。会话归属、
  落盘与记忆/权限跟随语义见 `docs/specs/workspace-panels.md`。
- Browser：本地 dev server 预览，工具栏后退/前进/元素
  选择/刷新/地址；… 菜单各项真生效或明示；云端明示无本地
  dev server 并可预览已部署网址。Edit configuration 编辑
  `.ocean/launch.json`，配置无效明示错误；Keep cookies
  三档与 Clear browsing data 形态见菜单，无访客会话的面
  禁用并明示。探测、配置校验与访客会话分区语义见
  `docs/specs/workspace-panels.md`。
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

未定项定版后回写本文件对应章节并从本节删除；行为语义
定版回写 `docs/specs/` 对应规格。
