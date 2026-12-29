---
name: Ocean
status: spec
baseline: main be41bbe5bc0ac28f5d84a661e37b4e440585d9dc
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
令牌值只引用仓库现有真实来源；查不到或尚未拍板的值一律标「未定」，
不在本文件里发明数值。规格与现行实现不一致处，明确分开写「规格」与
「现行实现」，不把目标形态写成已落地。

放置位置：仓库根目录，与 `AGENTS.md`、`README.md` 同级——根目录是
agent 与工具默认发现规格文件的位置；`docs/` 下多为历史/专题文档
（见 `AGENTS.md` 的 Knowledge index 说明），不适合放现行规格。

## 1. 来源与状态

- 右侧双面形态、弹窗基准、标注层与验收规则：Williams 设计图与拍板，
  2026-12-29。
- 规格机器可读化（本文件形态）、预览当原型、标注层分离、验收两点：
  大厂 AI 设计流程调研结论（Google DESIGN.md、Anthropic design-sync
  等做法），2026-12-29 沉淀。
- 令牌与组件现状：核自 `main`
  `be41bbe5bc0ac28f5d84a661e37b4e440585d9dc`（#308 合并后）。
- 本文件落地不等于右侧双面形态已实现：现行右侧仍是
  `LocalSidePanes`（本地 toggle 堆叠）与旧 aside 并存，
  双面形态是待迁移的目标规格（见 §5、§8）。

## 2. 设计令牌

唯一令牌来源是 `packages/ui/src/styles/index.css`（`@ocean/ui` 的
`./styles` 导出，见 `packages/ui/package.json` exports）。
Web 与 Desktop 共用同一份；宿主各自只负责把系统偏好解析为根节点
`.dark` 类（`index.css:22-24` 注释与 `@custom-variant dark`）。
新颜色/圆角/阴影先加进这份文件再使用，不在组件里写裸值；
确需裸值时在代码注释里说明原因。

### 2.1 颜色

浅色 `:root` 定义于 `index.css:229-269`，深色 `:root.dark` 定义于
`index.css:306-345`；Tailwind 主题桥（`--color-*`）在
`index.css:25-121`。核心值（HSL 三元组，引用时用 `hsl(var(--x))`）：

| 令牌 | 浅色 | 深色 | 来源行（浅/深） |
| --- | --- | --- | --- |
| `--background` | `20 40% 98%`（#fcf9f8） | `60 2% 12%`（#1f1f1e） | 229 / 306 |
| `--foreground` | `0 2% 11%`（#1c1b1b） | `0 0% 98%` | 230 / 307 |
| `--card` | `0 0% 100%` | `60 2% 16%`（#2a2a29） | 232 / 309 |
| `--popover` | `0 0% 100%` | `60 2% 16%` | 235 / 312 |
| `--primary` | `20 86% 50%`（#EC5B14） | `20 86% 50%` | 238 / 315 |
| `--secondary` | `18 100% 90%`（#ffdbce） | `60 2% 22%` | 241 / 318 |
| `--muted` | `22 17% 96%`（#F6F3F2） | `60 2% 22%` | 244 / 321 |
| `--muted-foreground` | `24 5% 43%`（#716B67） | `60 2% 70%` | 245 / 322 |
| `--accent` | `20 17% 96%` | `60 2% 22%` | 247 / 324 |
| `--destructive` | `0 84.2% 60.2%` | `0 62.8% 30.6%` | 250 / 327 |
| `--border` / `--input` | `20 13% 90%`（#E8E4E2） | `60 2% 28%` | 253-254 / 330-331 |
| `--ring` | `20 86% 50%` | `20 86% 50%` | 255 / 332 |
| `--sidebar` | `22 17% 96%`（#F6F3F2） | `60 2% 9%`（#171716） | 269 / 345 |
| `--permission-warning` | `#9a3412` | `#fdba74` | 259 / 336 |

状态色（success/warning/info/danger、thinking、category、
plan-premium）在 `index.css:256-267`（浅）与 `333-344`（深）以
Tailwind 调色板别名定义；终端/代码/diff/品牌渐变等专用色在主题桥
`index.css:73-122`。无痕（incognito）覆盖在 `index.css:413-421`，
其会话面保留正常主题的逻辑在 `index.css:349-411`，改色时不要绕过。

### 2.2 字体

- `--font-sans: "Inter", sans-serif`、`--font-display: "Manrope",
  sans-serif`（`index.css:156-157`）；两款可变字体自带于
  `packages/ui/src/styles/fonts/`（`index.css:3-18` 的 `@font-face`）。
- 正文 `font-sans`、标题 `font-display tracking-tight`
  （`index.css:428-434`）。
- 弹窗标题 `text-[15px] font-medium leading-snug`
  （`packages/ui/src/components/ui/overlay-styles.ts:4`
  `OVERLAY_TITLE`）；菜单行 `text-sm`（同文件 `:5`）。

### 2.3 间距

- 现行实现没有 Ocean 专属间距令牌（`index.css` 无 `--spacing*`
  定义）：间距走 Tailwind CSS v4 默认刻度（0.25rem 基数；
  `apps/web/package.json:53`、`apps/desktop/package.json:59`
  均为 `tailwindcss ^4.3.5`）。
- 已成惯例的锚点值：权限弹窗内边距 `p-4`（16px，
  `packages/ui/src/components/chat/ChatInput.tsx:1314`）；
  菜单行 `min-h-9 gap-2.5 px-2.5 py-1.5`
  （`overlay-styles.ts:5`）；子菜单间隙 `SUBMENU_GAP = 4`
  （`overlay-styles.ts:14`）；按钮高 `h-9`/`h-8`/`h-10`
  （`packages/ui/src/components/ui/button.tsx:25-28`）；
  输入框 `h-9 px-3`（`packages/ui/src/components/ui/input.tsx:13`）。
- Ocean 专属间距刻度是否单独立令牌：**未定**。定版前新界面沿用
  上述锚点与 Tailwind 刻度，不自创中间值。

### 2.4 圆角

- `--radius: 0.5rem`（8px，`index.css:268`）；
  `--radius-lg/md/sm` = 8/6/4px（`index.css:127-129`）。
- 控件圆角 `CONTROL_RADIUS = rounded-lg`（8px，
  `overlay-styles.ts:12`，Button 引用见 `button.tsx:6,10`）。
- 菜单行 `rounded-xl`（12px，`overlay-styles.ts:3`）。
- 弹窗/卡面 `rounded-2xl`（16px，`overlay-styles.ts:2,11`）。

### 2.5 阴影

定义于 `index.css:123-125`，只用这三档，不叠多层：

- `--shadow-ocean-overlay: 0 10px 30px rgba(0,0,0,0.1)`——弹窗单层阴影。
- `--shadow-ocean-toast: 0 4px 24px rgba(0,0,0,0.06)`——toast。
- `--shadow-ocean-focus: 0 0 15px rgba(236,91,20,0.15)`——聚焦光晕。

### 2.6 层级

`packages/ui/src/components/ui/layers.ts:3-10` `UI_LAYER`：
navigation 200 / popover 300 / modal 400 / modalPopover 450 /
tooltip 500 / toast 600。浮层一律引用该表，不写裸 `z-*`。

## 3. 弹窗形态（以权限弹窗为基准）

所有弹窗、菜单、浮层共用一个卡面基准：权限模式选择器。
代码契约在 `packages/ui/src/components/ui/overlay-styles.ts:1-2`，
注释原文即「The permission mode picker is the visual baseline」。

规格（Williams 2026-12-29 定版形态）：半透卡面 + backdrop blur +
1px 边框 + 16px 圆角 + 单层阴影。

现行实现核实值（`main be41bbe5`）：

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
  （`ChatInput.tsx:1311-1314`），内容为 `ApprovalCenter`。
- **差距（未定）**：现行卡面是 `bg-card` 不透明底，blur 在其上
  不产生半透效果；带透明度的现成类只有 `.glass-morphism`
  （`bg-card/80 backdrop-blur-xl border border-border/40`，
  `index.css:437-438`），但它不是弹窗基准、圆角也未定。
  卡面透明度 alpha 取多少、是否改 `CHAT_OVERLAY_SURFACE`
  本身，**未定**，待 Williams 拍板；拍板前实现与预览都不得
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
  LocalSidePanes、FilePane/CloudFilePane、TerminalPane、DiffCard、
  RewindDialog、EmptyState、HeaderIconButton 等。

清单以目录为准（`packages/ui/src/components/`），本节只定分组与
归属：新组件先放 `@ocean/ui` 共用，不在 Web/Desktop 各写一份；
审批卡、计划批准、权限档位、todo 条、环境选择是宿主拥有的系统
组件，生成式 UI 不得伪造系统卡。

## 5. 右侧双面形态（目标规格，待迁移）

右侧由两个面组成，互不替代：活动面板弹窗管「这个会话的状态与
动作」，工作区页签栏管「打开的工作面」。以下为 Williams
2026-12-29 设计图定版形态；现行实现尚未迁移（§1），迁移时
逐条对照本节验收。

### 5.1 活动面板弹窗

- 入口：顶栏图标，快捷键 ⇧⌘A。
- 形态：锚定入口图标的浮层，卡面走 §3 基准；**无标题行**，
  内容直接以 Environment 段开头；**无 X 关闭钮**；
  点外或 Esc 关闭。
- 内容段（顺序即展示顺序）：
  1. Environment（环境：本地/云端与工作目录等会话环境信息）
  2. Connectors（连接器）
  3. Changes 计数 + Create PR（改动计数与建 PR 动作同段）
  4. 侧边聊天（side chat 入口）
  5. 来源（sources）
  6. 上下文用量（context usage）
  7. worktree 清理
  8. warning（沙箱 env 等警告，只列变量名不列值）
- 各段在无数据时的空态文案与是否整段隐藏：**未定**，
  迁移时逐段定版，不先占位假数据。

### 5.2 工作区页签栏

- 形态：右侧栏，可收起/展开；展开时是多页签工作区。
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
  列表选）；可挪位（拖动重排）。
- 默认展开还是收起、栏宽、收起后是否保留图标轨：**未定**。
- 快捷键在 Web 面是否同样生效（浏览器占用冲突如何处理）：
  **未定**，Desktop 先行时在实现说明里写清分面差异，
  不静默只做一面。

### 5.3 胶囊（capsule）归属

现行胶囊是消息流内联件：`CapsuleAnchor`
（`packages/ui/src/components/CapsuleAnchor.tsx`），由
`ChatMessage.tsx` 与 `ToolInvocationRenderer.tsx` 在消息内渲染。
它归活动面板、页签栏还是继续留在消息流，**未定，待 Williams
拍板**；拍板前不迁移、不在预览里画成已定形态。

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
- 预览与实现共用本文件令牌：预览里出现的颜色/圆角/阴影
  必须能指回 §2 的令牌，新增视觉值先改本文件再进预览。

## 7. 验收两点

1. **预览点验定版**：形态类改动先在预览里逐个控件点验
   （入口、进出、关闭、默认态、本地/云端一致），Williams
   定版后才进实现；设计图/规格没写明的可见语义（生效时机、
   发送后展示或隐藏、默认值）先摆选项拍板，不自选。
2. **实现真实路径 + 视觉对照**：实现交付前从新会话草稿走
   完整真实路径（选非默认文件夹和分支、发送、看结果与报错），
   悬浮/焦点交互在 Electron 里跑；同时与定版预览逐项视觉
   对照（控件、空态、多余行、弹窗形态）。组件/运行时测试与
   PR 轻型 CI 绿不等于验收通过；真机（Electron/Windows）
   未验证时明说未验证。

## 8. 未定项汇总

以下事项未拍板，实现与预览都不得替 Williams 定：

1. 胶囊归属（§5.3）。
2. 弹窗卡面透明度 alpha 与是否改 `CHAT_OVERLAY_SURFACE`
   本身（§3 差距）。
3. Ocean 专属间距刻度是否单独立令牌（§2.3）。
4. 活动面板各段空态/隐藏规则（§5.1）。
5. 工作区页签栏默认展开/收起、栏宽、收起形态（§5.2）。
6. 页签快捷键在 Web 面的生效方式；iOS Simulator 是否给
   快捷键（§5.2）。

未定项拍板后回写本文件对应章节并从本节删除，不另建规格文件。
