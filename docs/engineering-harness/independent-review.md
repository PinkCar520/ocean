# Independent review and failure write-back (R03 / EH-06)

Independent acceptance is separate from implementation and CI. This page fixes
the procedure so it does not depend on who happens to remember it. It does not
change any module status: EH-01–EH-08 remain `PARTIAL` and global acceptance
remains pending until a review under this procedure says otherwise.

## When a fresh-session independent review is required

- Acceptance sign-off of a bounded delivery (scoped closeout).
- A ledger status change in `manifest.json` or
  `migration/capabilities/manifest.json` (anything beyond evidence backfill).
- Work outside the previously authorized boundary, or a claim that a mainline
  (#168 / #176) is complete.

Routine PRs inside an authorized boundary do not need one; Required CI plus
the PR template's done-when declaration is the gate there.

## How to run it

1. Start a **fresh session** that did not implement the work. Read-only: the
   reviewer does not edit code, push, or merge.
2. Give the reviewer only: the done-when checks, the exact commit/diff, and
   evidence paths. Do **not** give the implementer's conclusions; a clean
   report from the implementer is not evidence.
3. The reviewer checks each done-when item against the actual repository and
   execution evidence at the exact commit. A new commit requires
   revalidation. Style comments are out of scope.
4. The conclusion is scoped and uses the ledger vocabulary: `NOT CLOSED`,
   `PARTIAL`, or scoped-closed for the named boundary only. A scoped review
   must never be widened into a global acceptance claim.
5. Record the outcome where the work lives: an issue comment on the owning
   issue (R03 #106, #168, or #176) and, when it changes a status, the ledger
   evidence entry. State what was not verified, explicitly.

## Owner waiver is not verification

The owner may waive missing evidence (as with ADR-011 §7, signed off
2026-12-15 with real-interaction/real-device/real-task records waived). A
waiver is a recorded decision to proceed without that evidence; it must be
written as waived, never as verified, and the waived checks stay listed for
later rerun.

## Failure write-back (EH-05 / EH-06)

Before closing a real defect, declare which layer receives the permanent
constraint so the same failure is not paid for twice:

- **docs** — rule or index entry an agent will actually read (AGENTS.md
  pointer, harness doc);
- **linter / governance check** — mechanical rule in CI with a fix
  instruction in the error message;
- **structural test** — architecture or wiring assertion;
- **regression case** — test or eval seed reproducing the failure;
- **ledger** — status/evidence correction in a manifest.

No write-back is allowed only with a stated reason (for example, an upstream
outage with no local constraint to add). The PR template carries this field.

Worked examples already in the repository:

- `@parcel/watcher` build script missing from `allowBuilds` killed CI at
  setup (PR #192): write-back was the `allowBuilds` entry plus, later, the
  governance freshness checks in `scripts/engineering/governance.mjs`
  (PR #199) so stale references fail mechanically.
- fuse.js type tightening broke `apps/cli/src/ui/commands/slashCommands.ts`
  (PR #194): write-back was the type fix itself, kept honest by the
  TypeScript CI job; no assertion was weakened to pass.
