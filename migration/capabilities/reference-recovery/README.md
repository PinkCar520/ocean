# P00 — Reference Source Completion

Status: in progress. Reference baseline: Claude Code 2.1.88 snapshot already present in restored-src. Ocean does not establish redistribution rights by having a snapshot. Keep restored-src read-only; reconstructed declarations are explicitly Ocean-authored and live in this overlay. No runtime stubs, no production imports of the overlay, and no claim of byte identity for reconstructed files.

Run `pnpm audit:reference` to enumerate tracked snapshot files, explicit type-only versus runtime-or-unclassified unresolved local imports, importers and candidate reconstructed declarations. The AST audit is diagnostic, not a build or a recursive runtime proof; computed imports, feature flags, generated modules, package resolution and external native libraries require separate verification. A reconstruction candidate does not clear the original missing-file evidence.

| Missing module | Status | Evidence |
| --- | --- | --- |
| types/notebook | draft type reconstruction | utils/notebook.ts; tools/NotebookEditTool/NotebookEditTool.ts; components/permissions/NotebookEditPermissionRequest/NotebookEditToolDiff.tsx |
| types/message | pending | Tool.ts, utils/messages.ts and message consumers |
| types/tools | pending | Tool.ts and progress consumers |
| constants/querySource | draft type reconstruction (observed tags only) | utils/promptCategory.ts; services/api/withRetry.ts; querySource call sites |
| types/utils | draft type reconstruction | state/AppStateStore.ts; utils/messages.ts; utils/messageQueueManager.ts |

Notebook types reflect observed read/edit fields and processed output, not recovered original declarations. No full snapshot typecheck or integration evidence yet. Before moving any recovered or reconstructed module into the product, validate its complete dependency closure, license/provenance, host permissions, model output, and real execution. P03 remains incomplete.

Run `pnpm exec tsc -p migration/capabilities/reference-recovery/tsconfig.json` for isolated declaration contract tests. This checks the reconstruction's own positive and negative examples, not all restored-src consumers. QuerySource coverage remains partial pending a full AST audit of the literal and computed producers. The snapshot is unchanged.
