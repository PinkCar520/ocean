# CLI checkpoint storage upgrade (RS01)

The current CLI uses one store: `~/.ocean/checkpoints/<canonical-workspace-sha256>/<user-session-sha256>/`. The normal runtime neither reads nor locks former CLI directories. Running old and new CLI releases together against a workspace is not supported. Gateway's separately configured server workspace store is not a legacy CLI runtime; its deployment location is unchanged.

## Upgrade once, before starting the new CLI

1. Stop all Ocean CLI, Daemon and Desktop execution processes for the affected workspace, including any older release. Back up the workspace and the checkpoint directories.
2. From the checked-out upgraded Ocean repository, preview the one-time migration for each original canonical workspace (including separately used worktrees):

   ```sh
   node apps/cli/scripts/upgradeCheckpoints.mjs "/absolute/path/to/workspace"
   ```

3. If the preview succeeds, apply:

   ```sh
   node apps/cli/scripts/upgradeCheckpoints.mjs "/absolute/path/to/workspace" --apply
   ```

4. Confirm the current CLI lists the expected checkpoints and that the original workspace remains unchanged. Archive the former directories outside the project; remove them only after verifying the upgrade. Do not run the older CLI again.

The release-only script copies exact record bytes from the former workspace-local CLI store and the intermediate home directory into the canonical store. It refuses conflicting identities, symlinks, unsafe permissions and unexpected entries. It never overwrites or deletes existing records or changes project files. Identical already-imported records make retry safe; an interrupted import can be retried while all processes remain stopped. Do not run the script on a Gateway-owned workspace or a home-root workspace without a separately reviewed migration. A stale lock or damaged record requires inspection, not automatic removal. This is an explicit offline upgrade procedure, not a compatibility path in the production runtime.
