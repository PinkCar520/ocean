# 会话中的环境 / 目录 / 分支控制（交接给 muse）

> 状态：需求澄清中。已确认部分可直接开工；未确认部分标注为「待定」，不要在未确认前实现。
> 关联代码：`packages/ui/src/components/ChatSession.tsx`、`packages/ui/src/components/chat/ChatInput.tsx`、
> `packages/ui/src/lib/useLocalSession.ts`、`packages/ui/src/components/chat/WorkspaceTabs.tsx`。

## 1. 背景

`hideContextPickers` 移除后（提交范围内已改），composer 下方的环境 / 目录 / 分支选择器在**所有会话状态下都会渲染**。
但三者在会话中的可交互性与语义仍由三处独立开关控制，且都是「会话开始即锁死」：

| 选择器 | 草稿态 | 会话中（现状） | 代码位置 |
| --- | --- | --- | --- |
| 环境 | 可切 local / cloud，决定会话在哪跑 | 只读；值由实际运行环境推导 `local.isLocal \|\| localReadOnly ? 'local' : 'cloud'` | `ChatSession.tsx` L3276–L3286 |
| 目录 | 主目录可选：`workspaceFolderEditable={!sessionId && canSelectWorkspaceFolder}` | 按钮 disabled、无下拉箭头；另有「添加目录 / 切换主目录」在「+」菜单（仅本地会话），走 `folderChange` 确认弹窗 | L3262、L3270–L3275、L3340 起 |
| 分支 | 传 `branchControl`，可切分支 + worktree 开关 | 不传 `branchControl`，pill 不渲染 | L3315–L3329 |

已有的可复用能力：
- 本地目录选择/校验：`localBridge.pickLocalFolder`、`beginFolderChange('add' | 'switch')` 及确认弹窗。
- Finder 打开：`bridge.revealInFinder`（`Sidebar.tsx` L421–L431 已在用，桌面端 `shell.showItemInFolder`）。
- 分支切换基础设施：`useLocalSession.ts` 的 `selectedBranch` / `currentBranch` / `setSelectedBranch` / `switchBranch`（L89、L241、L268–L318）；注意 L241 在会话建立后会清空 `selectedBranch`。

## 2. 已确认需求（可直接实现）

### R1 目录：会话中提供两项操作
会话中点击目录 pill 打开菜单，包含：
1. **在 Finder 中打开** —— 打开当前会话主目录（无 `revealInFinder` 时置灰，并给出桌面端专属提示）。
2. **本地项目设置（主目录）** —— 为该会话重新指定主目录，复用现有 `switch` 流程与确认弹窗。

### R2 分支：会话中由 Ocean 模型执行切换
会话中分支 pill 可点，但**不直接调用 git 切换**。选择某个分支后，向 composer 输入框写入一条提示词，例如：

```
切换到分支 `lucidpanda-research`。
```

约束：
- **仅填充，不自动发送**（已确认）。用户可编辑后再自行发送。
- worktree 开关在会话中不提供（保持草稿专属）。
- 目标分支列表沿用 `local.branches`，当前分支取 `currentBranch`。

### R3 草稿与会话的交互差异
- 草稿：保持现状，即时生效、无确认。
- 会话中：**环境迁移、主目录变更都需要确认**（复用 `folderChange` 弹窗的样式与语气）；分支因为是「写入提示词」不需要确认，发送动作本身由用户决定。

### R4 既有约束不变
- 隐私模式（`incognitoActive`）仍然整行隐藏（`hideContextControls`）。
- 会话中环境选择器展示的「当前值」必须来自实际运行环境，而不是用户上次草稿里的选择。

## 3. 待定需求（未确认，实现前必须澄清）

### Q1 环境迁移的语义（阻塞项，工作量最大）
会话中切换环境允许「可切换并迁移会话」，但「迁移」的定义未定，三种候选：

- **A. 会话跟随环境**：确认后把当前会话的消息与工作区绑定复制到目标环境并在那里继续，源环境保留只读副本作为回滚点。
- **B. 新建迁移会话**：不迁移原会话；以当前上下文在目标环境新建会话并跳转，原会话保持原样。（实现最轻）
- **C. 仅交互壳**：选择器可打开 + 确认弹窗，确认后提示「迁移即将上线」，不执行。

无论选哪个，都需要补充定义：
- 迁移内容包括哪些：消息、附件、工作区绑定/多根目录、权限模式、模型选择、记忆开关、项目归属。
- 会话 ID 与 URL 是否变化；侧栏条目归属与排序。
- 失败处理与回滚（部分成功怎么算）。
- 迁移进行中 composer 的可用性（是否禁用发送、是否显示进度）。
- Web 端（无本地宿主）时环境选项如何呈现。

### Q2 目录菜单的边界
- 「本地项目设置（主目录）」是否等同于现有 `switch` 主目录流程（会触发 `/api` 或宿主校验）。
- 无 `localBridge` 的会话（Web / 云端会话）是否也展示这两项；云会话是否仍走 `WorkspaceBindingChip`。
- 多根目录场景下，Finder 打开的是主目录还是全部 roots。
- 主目录变更后，历史消息里对旧路径的引用如何处理（提示失效 vs 静默保留）。
- 会话中目录变更是否允许「添加目录」（当前在「+」菜单里，是否与 pill 菜单并存）。

### Q3 分支提示词的细节
- 提示词模板是否 i18n（跟随 UI 语言 vs 固定中文）；是否需要提示模型「不要执行 git 之外的副作用」。
- 写入位置：光标处插入 / 追加草稿末尾 / 覆盖草稿；草稿非空时的冲突策略。
- 多根目录时切换哪个目录的分支（主目录 / 每个 root 单独选）。
- 分支切换成功后 `currentBranch` 如何刷新（提示词执行后由本地桥回传）。
- 会话中是否需要在 pill 上标出「切换需模型执行」的提示（tooltip 文案）。

### Q4 通用
- 三个控件的键盘可达性与 aria（菜单项 focus 顺序、屏幕阅读器文案）。
- 埋点/日志是否需要记录「会话内变更」事件。
- 单测与 e2e 范围：`ChatInput.spec.tsx`、`WorkspaceSurfaces.spec.tsx`、`useLocalSession` 相关 spec 需同步更新。

## 4. 建议的实施顺序

1. **P1 目录菜单（小）**：会话中放开目录 pill，新增两项菜单；Finder 走 `revealInFinder`，主目录变更复用 `beginFolderChange('switch')` + 确认弹窗。
2. **P2 分支提示词（小）**：会话中传入 `branchControl`（当前分支只读展示），`onSelectBranch` 改为写入提示词；隐藏 worktree 开关。
3. **P3 环境迁移（大）**：先按 Q1 结论产出独立设计（数据流、回滚、跨宿主接口），再单独 PR。

## 5. 验收草案

- P1：会话中点击目录 pill 能看到两项；点「在 Finder 中打开」在桌面端打开主目录、无桥时置灰并说明原因；点「本地项目设置」弹出确认框，确认后主目录变更生效且后续工具调用使用新目录。
- P2：会话中分支 pill 展示当前分支；选择其他分支后输入框出现「切换到分支 \`x\`。」且**不自动发送**；worktree 开关不可见；草稿态行为与现状完全一致。
- P3：取决于 Q1 结论，需补充对应验收（迁移后消息/绑定完整、源副本状态正确、失败可回滚）。

## 6. 涉及文件（预计）

- `packages/ui/src/components/ChatSession.tsx`：放开 `workspaceFolderEditable` / `branchControl` 的会话内分支，接线确认与插入提示词。
- `packages/ui/src/components/chat/ChatInput.tsx`：目录 pill 的菜单形态、分支 pill 的会话态行为。
- `packages/ui/src/components/chat/BranchSelector.tsx`：当前分支展示与会话态回调。
- `packages/ui/src/lib/useLocalSession.ts`：`currentBranch` 暴露、提示词执行后的刷新。
- `packages/ui/src/locales/{zh,en}.json`：菜单项与提示词文案。
- 测试：`ChatInput.spec.tsx`、`WorkspaceSurfaces.spec.tsx`、`useLocalSession` 相关 spec。
