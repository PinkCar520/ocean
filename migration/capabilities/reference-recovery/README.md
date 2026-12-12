# P00 — Reference Source Completion

Status: in progress. Reference baseline: Claude Code 2.1.88 snapshot already present in restored-src. Ocean does not establish redistribution rights by having a snapshot. Keep restored-src read-only; reconstructed declarations are explicitly Ocean-authored and live in this overlay. No runtime stubs, no production imports of the overlay, and no claim of byte identity for reconstructed files.

Run `pnpm audit:reference` to enumerate tracked snapshot files, explicit type-only versus runtime-or-unclassified unresolved local imports, importers and candidate reconstructed declarations. The AST audit is diagnostic, not a build or a recursive runtime proof; computed imports, feature flags, generated modules, package resolution and external native libraries require separate verification. A reconstruction candidate does not clear the original missing-file evidence.

| Missing module | Status | Evidence |
| --- | --- | --- |
| types/notebook | draft type reconstruction | utils/notebook.ts; tools/NotebookEditTool/NotebookEditTool.ts; components/permissions/NotebookEditPermissionRequest/NotebookEditToolDiff.tsx |
| types/message | partial constructor-backed declarations | utils/messages.ts; queryHelpers.ts; AgentTool/UI.tsx |
| types/tools | partial producer-backed declarations | BashTool; PowerShellTool; MCP client; AgentTool; SkillTool; WebSearchTool; TaskOutputTool |
| constants/querySource | draft type reconstruction (observed tags only) | utils/promptCategory.ts; services/api/withRetry.ts; querySource call sites |
| types/utils | draft type reconstruction | state/AppStateStore.ts; utils/messages.ts; utils/messageQueueManager.ts |

Notebook types reflect observed read/edit fields and processed output, not recovered original declarations. No full snapshot typecheck or integration evidence yet. Before moving any recovered or reconstructed module into the product, validate its complete dependency closure, license/provenance, host permissions, model output, and real execution. P03 remains incomplete.

Run `pnpm exec tsc -p migration/capabilities/reference-recovery/tsconfig.json` for isolated declaration contract tests. This checks the reconstruction's own positive and negative examples, not all restored-src consumers. QuerySource coverage remains partial pending a full AST audit of the literal and computed producers. The snapshot is unchanged.

Message and Tool progress candidate files deliberately do not declare exhaustive Message, SystemMessage or ToolProgressData aliases. The upstream REPLToolProgress and SdkWorkflowProgress shapes, normalization/streaming/attachment types, provider payloads and full consumer coverage remain open. Generic payloads are explicit evidence boundaries, not runtime shims. No production migration is claimed.

The existing Engineering governance and source intelligence CI job now runs the isolated reconstructed-contract typecheck and emits the full reference import audit summary in its job log. Missing snapshot modules remain diagnostic evidence, not passing reconstruction evidence. A successful audit run does not establish full consumer compilation.

P03 Notebook cutover: the existing reference utils/notebook.ts is migrated as a whole-file starting point into apps/cli/src/utils/notebook.ts, with the reconstructed notebook declaration copied into the CLI. Host bytes, provider-neutral block projection, image validation, and global output limits are explicit adaptations. The previous utils/read-notebook.ts implementation is removed. Per-cell output omission and adjacent text merging are reference behaviors. Full FileReadTool and recursive dependencies remain incomplete; CI has not yet verified this cutover.

P03 limits cutover: FileReadTool/limits.ts is based on the reference file. It replaces the former 2 MiB default text-file admission limit with 256 KiB; explicit ranges skip that size check. A 25,000-token default, with OCEAN_FILE_READ_MAX_OUTPUT_TOKENS override, is enforced using Ocean's local tokenizer for text and notebook text blocks. Anthropic-only GrowthBook and remote token count are not migrated; the local tokenizer is an estimate. Existing Host output byte and line hard limits and binary input limits remain in force. This is not an exact reference behavior or a completed FileReadTool migration. CI evidence pending.

P03-04: fileStateCache.ts is copied as an unchanged Git blob from the reference snapshot; lru-cache 11.5.1 is promoted from the existing locked dependency to a direct CLI dependency. Text Read records range state; the CLI tool set shares a bounded cache scoped by user/session/worktree, and Edit/Write/Patch reject changed timestamps for previously observed files. Successful mutations invalidate the cached entry. Unread-file validation, post-write snapshot refresh, dedup, compaction recovery, Notebook digest integration and same-mtime content detection are not complete. No cached output bypasses Host authorization or checkpoint validation. This is partial execution-chain migration, not full FileReadTool equivalence.

P03-04 follow-up: previous Quality Gate #1953 (6dc1ada) had 1,140/1,144 CLI tests passing; three Read/Notebook tests timed out and the compaction test remained failing. Bounded local tokenizer chunks plus reference-style rough precheck address the suspected pathological repeated-text tokenization cost; do not mark fixed until CI reruns. Successful Write/Edit/Patch now refresh verified file state, and observed overwrites pass expectedBefore to the checkpoint transaction. Unread-file enforcement and repeated Read dedup remain incomplete. Reference fileStateCache.ts itself is unchanged.
