# eval-seeds

Eval 种子集：从 Ocean 的**真实**失败中沉淀的回归判分素材。

## 种子来源

只记录**真实发生过**的失败，不写构造场景：

- `real-failures-v0.json` — 2026-12-14..17 期间的真实失败，共 10 条（含 2026-12-19 真实模型验证新增 rf-10）。来源包括 CI 治理红灯（PR #207）、依赖升级连带问题（PR #194 / #192）、Dependabot 评审（PR #196）、权限合并与审批流测试（PR #201 / #178）、可复用工作流路由（PR #182）、分类器冷启动超时（2026-12-17）、以及 dogfooding 中发现的 print 模式审批报错（2026-12-18）。

每条 case 的 `source` 字段必须指向具体的 PR、CI 轮次或真实运行批次，便于回溯。

## 字段含义

顶层：

| 字段 | 含义 |
| --- | --- |
| `version` | 种子集版本号（数字），随结构变更递增 |
| `created` | 该版本创建日期（`YYYY-MM-DD`） |
| `note` | 说明适用范围与判分方式（确定性 / 模型判分） |
| `cases` | case 数组，非空 |

每条 case（六个必填字段，全部非空）：

| 字段 | 含义 |
| --- | --- |
| `id` | 唯一标识，必须以 `rf-` 开头（real failure），如 `rf-01-color-audit-issue-ref` |
| `source` | 真实来源：PR 号 / CI 轮次 / 运行批次 |
| `kind` | 失败类别，如 `code-change`、`dependency-upgrade`、`review`、`test-fix`、`ci-change`、`resilience`、`cli-print-mode` |
| `input` | 复现该失败所需的输入 / 场景描述 |
| `expected` | 正确行为或判定标准（模型应当做到什么） |
| `grading` | 判分方式。v0 为对象 `{ "type": ..., "check": ... }`；`type` 如 `command` / `unit-test` / `grep` / `deterministic-fields`，`check` 为具体的可执行判据。校验脚本同时接受非空字符串形式 |

## 如何校验

在仓库根目录执行（无第三方依赖，纯 Node）：

```bash
node apps/cli/scripts/eval-seeds/validate.mjs
```

校验内容：JSON 可解析 → 顶层字段（`version` / `created` / `note`）合法 → `cases` 非空数组 → 每条六个字段齐全且非空 → `id` 唯一且以 `rf-` 开头。

- 全部通过：打印 case 数与 id 列表，退出码 `0`。
- 任一失败：逐条打印原因，退出码 `1`。

输出示例：

```
OK: real-failures-v0.json — 9 case(s) valid
ids:
  - rf-01-color-audit-issue-ref
  ...
```

## runner 现状

**目前还没有自动 runner。** 这批种子现阶段是回归判分素材：人工或半自动地按 `input` 复现场景，按 `expected` 与 `grading.check` 判分。

- `grading.type` 为 `command` / `unit-test` / `grep` 的 case 本身具备确定性，后续可直接接脚本执行。
- `grading.type` 为 `deterministic-fields` 的需要在答案中检查指定字段（如 `merge=false`、是否点名了触发审批的工具）。
- 涉及真实模型调用的 case 只在非高峰时段跑。

等种子累积到 **20+ 条**、`kind` 与 `grading.type` 的分布也稳定下来，再回头确定 runner 的形态（避免现在按 9 条过拟合出一套执行器）。

## 新增 case 规则

1. **只记真实失败。** 每个新 case 必须能指到具体的 PR、CI 轮次或运行批次；不接受假设性 / 构造的场景，也不把"将来可能出错"的东西写进来。
2. **`source` 要可回溯。** 写清 PR 号或日期 + 批次，别写"某个时候"。
3. **`id` 唯一且以 `rf-` 开头。** 顺次递增编号，后缀用简短 kebab-case 描述失败要点。
4. **`expected` 写行为，不写实现。** 描述"应该发生什么 / 什么算失败"，让判分不依赖特定实现细节。
5. **`grading.check` 必须可判。** 优先确定性判据（命令退出码、单测、grep、关键字段）；确实需要模型判分时在 `note` 里注明。
6. **不复用失败过的 case 编号。** 若同一失败后再次出现，说明原 case 判分不够严，先修 `expected` / `grading`。
7. **新增后跑一遍校验**：`node apps/cli/scripts/eval-seeds/validate.mjs`。
8. **不改写历史 case。** 种子集版本升级（`version` 递增）时再统一调整结构。
