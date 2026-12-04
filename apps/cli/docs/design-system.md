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
