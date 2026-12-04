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
