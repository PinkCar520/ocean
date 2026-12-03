# Engineering Harness

Development status is tracked in `manifest.json`. Independent acceptance is separate from implementation and CI.

## Maintenance policy (owner decision, 2026-12-03)

Engineering Harness is maintained as infrastructure, not a standalone expansion roadmap. Preserve existing tools, CI gates, tests and scheduled maintenance. Remaining EH-01–EH-08 gaps are deferred unless a concrete product delivery, observed failure, security issue or regression requires them. `PARTIAL` describes capability coverage, not an active task; global independent acceptance remains pending. Do not reopen work solely to obtain VERIFIED. Use GitHub Issues/Projects for task lifecycle, PRs and Actions for delivery evidence, and independent review for acceptance. Existing governance issues #105, #106, #132 and #133 own their respective scopes; do not duplicate them here.

The owner accepted the bounded UI and Web deliveries (#143 and #145); their evidence is not a global independent Harness acceptance. Manual visual review, native execution, exhaustive semantic analysis and broader coverage remain deferred.

## Source intelligence (EH-01)

Run `pnpm audit:test` and `pnpm audit:source --output /tmp/source-intelligence.json` from an installed checkout.
The report inventories Git-tracked JS/TS under apps, packages, agents, scripts and deploy; it excludes reference source and documentation.
It uses TypeScript's configured module resolution and export symbol checker, includes static imports, reexports, import types, literal dynamic imports and require calls, and records unresolved and nonliteral references explicitly.
Overlapping owning configurations, explicit external includes, and transitive tracked sources loaded by consumer compiler programs are analyzed separately, and cross-file identifier bindings include declaration and usage locations. These bindings include import declarations and type references; they are not a runtime call graph.
It records the checked-out commit, tracked dirty status, workspace ownership, configuration diagnostics and coverage. Missing tracked sources fail the command.
CI generates the report as an artifact; the fixture tests exercise aliases, reexports, cross-workspace edges, unknown references, missing files and deterministic ordering.

Package manifest entry points and conditional exports are inventoried. Where compiled workspace artifacts are absent, explicit rootDir/outDir projections provide source candidates; projected and ambiguous edges are not treated as compiler-resolved. Export restrictions are respected by the projection. Pattern declarations are reported separately.

Runtime roots declared in `scripts/engineering/runtime-entries.json` record their configuration evidence. Missing tracked paths fail the command. Next.js route conventions are inventoried as candidates, not proof of runtime reachability. Other languages and reference sources are listed explicitly as unanalyzed. Each analyzed file has a content hash for evidence comparison.

The report is evidence, not a dead-code verdict. Generated package declarations, runtime plugins, CSS imports, assets, framework conventions, nonliteral imports and Swift require further analysis. An unresolved edge does not imply unused code. The current stage does not enforce dependency boundaries or claim full semantic usage analysis. Run after dependencies are installed; build workspace packages when analyzing generated declaration resolution.

No business code is changed.

## Integrated harness

The root [AGENTS.md](../../AGENTS.md) defines the execution and handoff contract. The [module ledger](manifest.json) is the only development status record. Module and integration CI evidence is tied to an exact SHA; no implementation PR is independently accepted merely because its tests pass.

See [static analysis](toolchain.md), [safe transformations](codemod.md), and [verification](verification.md). The existing reusable quality workflow now calls analysis, codemod, and workspace verification as jobs, so deploy's existing dependency on the quality workflow covers those jobs as well. Scheduled maintenance reuses analysis and validates the ledger and engineering documentation; it never modifies product code.

The integration combines module work from PRs #99–#102. These are source provenance, not current independent acceptance. All EH modules remain PARTIAL; the shared UI trial has bounded owner acceptance (UI-M01–M08 VERIFIED). Global independent acceptance and unverified branch-protection coverage remain distinct gaps. Configuration rules and scope limitations are explicit rather than hidden by a success claim.

## Shared UI trial

`pnpm audit:ui SOURCE_REPORT OUTPUT` discovers same-name files directly under `components/` and `components/ui/`. It compares compiler-emitted runtime ASTs (relative import targets normalized), mutually assignable exports, exact string-literal changes, source hashes, import edges and symbol usages from the same clean revision. CI uploads the report next to source intelligence. A match is only a structural candidate, not proof of behavioral or visual equivalence. Unknown dynamic references, unresolved dependencies, public exports and other clone locations still require review. No component is automatically deleted.

The same module ledger records UI-M01–M08 with bounded owner acceptance and exact-SHA evidence. Do not repeat that trial unless a concrete change or regression warrants it.
