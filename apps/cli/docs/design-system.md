# CLI design governance audit (#155)

Source baseline: 754798148811d1d32cc5541db6e45d1f8a3172a3. The baseline is a source audit, not a captured terminal screenshot.

| Surface | Existing implementation | Governance |
| --- | --- | --- |
| StatusBar, AuthUI | Ink named cyan, ASCII mark | shared primary, stable mark and selection |
| MessageInput | named cyan/white, command list, native cursor | theme roles, native foreground, fixed indentation, single-line suggestions |
| MessageList, ToolCallDisplay | mixed cyan/green/yellow | semantic roles and explicit failure indicator |
| ApprovalPrompt | green selection, numeric shortcuts | accent selection, preserved decisions |
| SkillsPanel, McpPanel | separate lists and state symbols | shared symbols, rules, roles |
| Markdown | Chalk formatting and ANSI parser | semantic inline code color, native rendering |

Theme selection: OCEAN_CLI_THEME=terminal/light/dark; known COLORFGBG values are a hint, otherwise terminal default. NO_COLOR, FORCE_COLOR=0 and TERM=dumb remove palette colors. The terminal owns background and native foreground. Explicit light variant is darker than the brand for legibility.

Verification: existing CLI Vitest suite now includes actual Ink render tests using isolated streams and keyboard bytes. These are text-frame and interaction assertions, not native PTY, real IME candidate-window or screenshot equivalence proof. Before merge: exact-head CI, inspect real terminal behavior and independently accept. No Core, Web/Desktop or permission policy changes.


## Acceptance review

- Exact tested head: 9849f5499aeec1f4fc04897625cbd16533bdaaa8; [CI 47245863694](https://github.com/PinkCar520/ocean/actions/runs/47245863694): all seven applicable jobs passed, CLI 401/401 twice, Ink interaction 10/10 twice.
- Diff review: all 18 changed files are under apps/cli; no Core, runtime, permission policy or Web/Desktop edits.
- Reference background contrast review found the dark provider color was still terminal-dependent; explicitly use a readable violet for dark mode and add deterministic 4.5:1 tests for both reference palettes and selected text.
- These reference colors do not establish contrast against arbitrary user-customized terminal palettes. The Ink test stream strips ANSI; it is not screenshot or actual PTY evidence. Manual native terminal/IME and before/after visual acceptance remain outstanding. Do not close #155 or merge solely on this record.
- This is a separate source-review pass by the implementing assistant, not an independent human or separately provisioned reviewer.


## Merged implementation acceptance — 2026-12-04

- #156 (821d03b): CLI brand and design system merged; exact-head quality gate 7/7, CLI 406/406, Ink 10/10, token tests 5/5 ([run 47248401605](https://github.com/PinkCar520/ocean/actions/runs/47248401605)).
- #160 (87c1734): command-selection synchronization and actual kernel PTY acceptance merged. Exact tested head `8dd610e781647634b027f4f926895159f337d310`: [quality gate 7/7, CLI 409/409 twice, Ink 11/11](https://github.com/PinkCar520/ocean/actions/runs/47279468156); [Linux 9/9 and macOS 9/9](https://github.com/PinkCar520/ocean/actions/runs/47279468131), 3 themes × 3 widths per OS. Committed Chinese text editing/submission, selected slash command submission, ANSI color and cursor visibility are tested. This does not verify OS IME preedit/candidate positioning.
- #161 (8741a80) and #162 (91d61c9): browser OAuth presentation and Web form source/geometry parity merged. [Final #162 gate 7/7](https://github.com/PinkCar520/ocean/actions/runs/47278371502). Actual GUI screenshot comparison and OAuth security/end-to-end validation are not established by mocked browser tests.
- #155 implementation closed; manual screenshot, GUI terminal and OS IME acceptance transferred to #163. Preserve the historical source-only baseline qualification above.
- #159 (bbb7e47): browser CI scope and cache improvement, source-intelligence artifact roundtrip repaired; [CI 47276057459](https://github.com/PinkCar520/ocean/actions/runs/47276057459). This documentation-only change is an allowlisted CLI path and is the live PR scope verification for #158. Acceptance requires actual Browser job SKIPPED, other required checks PASS, and required aggregate PASS. Push/release runs must continue to require Browser. No runtime or UI source is changed here.

## CLI UI M01 — directory governance (owner-authorized closure, 2026-12-09)

**Status: COMPLETED / CLOSED — scoped implementation and product regression acceptance.** PR [#178](https://github.com/PinkCar520/ocean/pull/178) remains open on `refactor/agent-platform-integration`; no merge or M02/M03 work authorized by this closure.

- Accepted source: `98dd9b8b684ea5f1a6ca1653cc18bf96ede82e82`. Structural migration `e48e2a5`: 50 files moved/renamed, 11 associated files updated; role-based subdirectories and consistent component/module naming, co-located unit tests, separate cross-component terminal tests. No intended product, visual or runtime redesign.
- Regressions repaired: `202be5d` restored the original package-relative Ink instances import (the renderer blob is identical to its pre-migration version); `98dd9b8` restored the pre-existing terminal-height-adaptive 14-row maximum after the unapproved 10-row cap, retaining shortcut scrolling and paging and adjusting regression assertions.
- Actual [Quality Gate #1725](https://github.com/PinkCar520/ocean/actions/runs/48242241912), accepted source above: TypeScript, compiled CLI, Core/CLI/Gateway unit test steps PASS ([job 148093436527](https://github.com/PinkCar520/ocean/actions/runs/48242241912/job/148093436527)); Engineering governance, analysis, codemod and workspace verification PASS. [macOS job 148093436484](https://github.com/PinkCar520/ocean/actions/runs/48242241912/job/148093436484) SUCCESS including Sandbox, native PTY, compiled login/interactive, slash/session, independent MCP, model/task/skill/MCP state and portable CLI. [Ubuntu job 148093436430](https://github.com/PinkCar520/ocean/actions/runs/48242241912/job/148093436430): corresponding build, native PTY and all four interactive product acceptance steps PASS; OS Sandbox containment FAIL (upstream positive control: CAP_SYS_ADMIN restricted); portable CLI SKIPPED, not accepted. Browser behavior and isolated PostgreSQL jobs PASS.
- Global acceptance remains open: real-model eval job [148093436634](https://github.com/PinkCar520/ocean/actions/runs/48242241912/job/148093436634) FAIL, both bug-fix and feature reported upstream_fetch UPSTREAM_TIMEOUT; additional workflow steps were not complete at closure. These are not classified as M01 regressions; no gate bypass or unsupported claim of complete release readiness. No independent human or separately provisioned reviewer certification, exhaustive all-consumer dependency audit, GUI pixel/IME equivalence claim, or broader EH-03 VERIFIED promotion. Existing packages/ui trial records are unchanged. New documentation-only closeout commit requires its own CI revalidation.
- Owner explicitly authorized scoped closure in conversation ("收尾关闭"). Retain earlier failed runs and do not change test scope, Sandbox or paid-eval guard. M02 common components and M03 large-component decomposition are deferred pending a separate decision.
