# Ocean engineering rules

## Execution
Use the actual repository, not completion claims in reports. Read the current commit and the relevant manifest before changes. Keep scope within the authorized task. Reuse existing tooling and avoid duplicate infrastructure. Use module-sized coherent changes, automated tests and reviewed PRs; do not bypass failing checks.

## GitHub documentation
If you encounter GitHub-related configurations or development features, you must consult the latest official GitHub documentation first (https://docs.github.com/), before designing, implementing, modifying, reviewing, or troubleshooting them. This includes GitHub Actions, reusable workflows, secrets and variables, environments, permissions, rulesets, pull requests, releases, and APIs. Verify the relevant current behavior and constraints against official documentation; cite the relevant source in engineering decisions and acceptance evidence. Do not rely solely on prior knowledge or assumptions.

## ElevenLabs speech development
For work on ElevenLabs authentication, speech-to-text, text-to-speech, realtime transport or provider acceptance, first read `.agents/skills/elevenlabs-development/SKILL.md` and its pinned official references. Use `pnpm elevenlabs:check` for explicit local credential diagnosis and `pnpm elevenlabs:skills` to generate CLI command references in ignored reports. Do not follow onboarding instructions that create or rotate a key, install production dependencies, change API configuration, or spend credits without explicit authorization. GitHub Actions secrets are not available in a local shell; do not retrieve or print them. Provider-specific upstream Skills are reference material for maintainers, not product runtime Skills or authorization to execute vendor commands.

## Engineering Harness
The single development ledger is `docs/engineering-harness/manifest.json`. Status is evidence-based; do not self-assign VERIFIED. Keep unresolved risks and test limitations explicit. Engineering Harness is maintained on demand; `PARTIAL` coverage does not authorize restarting deferred expansion. Use existing GitHub issues for active work and address infrastructure gaps only when a concrete task or regression requires it. Independent reviewers must identify the exact commit and actual execution evidence. A new commit requires revalidation. A clean report is not proof of behavior or complete reference coverage. Fresh-session independent review triggers, procedure, scoped conclusion vocabulary, owner-waiver distinction, and the failure write-back rule are fixed in `docs/engineering-harness/independent-review.md`; issue/PR templates carry the executable done-when and write-back fields.

Use `pnpm audit:source`, `pnpm audit:health`, `pnpm audit:architecture`, `pnpm audit:codemod`, `pnpm audit:verify`, and `pnpm audit:governance` with their documented arguments. Never delete a source merely because a scanner calls it unused. Confirm public exports, dynamic/framework entry points, cross-host consumers and tests. Preview AST transforms; review diffs; run relevant verification.

## Knowledge index
Architecture decisions: `docs/architecture/adr/` (ADR-010 Agent-first, ADR-011 Manual/Auto/Plan); platform design: `docs/architecture/v2/`. Capability ledger: `migration/capabilities/manifest.json` (refresh `updatedAt` when statuses change; governance enforces freshness). Engineering Harness docs: `docs/engineering-harness/`. Other files under `docs/` may be historical; verify against current source before relying on them.

## Recovery
On handoff or context reset, identify the exact branch, commit and PR. Read the ledger, actual diffs, failing check logs, and remaining gaps. Continue the next authorized, active acceptance condition; do not repeat already evidenced work or replace implementation with a report. Do not commit generated analysis artifacts. No direct changes to main.

Product-specific AGENTS.md files may add local requirements. They cannot waive independent acceptance or the repository's quality checks.
