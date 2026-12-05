# Ocean CLI product acceptance

This extends the existing Vitest subprocess integration tests, not a second harness. The required quality job builds the CLI and workspace dependencies before running the existing unit and integration suite with `OCEAN_CLI_TEST_TARGET=dist`. The process fixtures launch the compiled JavaScript directly with Node, with no tsx loader and no fallback to source. Local source-mode tests remain available by default.

## Reproduce the compiled executable checks

From the workspace root, with the locked dependencies installed and Node 24:

```sh
pnpm --filter '@ocean/cli...' build
OCEAN_CLI_TEST_TARGET=dist pnpm --filter @ocean/cli exec vitest run src/llm/core-cli-
```

The existing subprocess fixtures use temporary workspaces and a local deterministic HTTP model provider. Coverage includes CLI startup and command parsing, prompt contract, compaction, crash recovery, policy drift, project memory and skill scope/revision. Existing native PTY UI fixtures are retained.

## Release limitations

These checks run the compiled executable inside a built workspace, not an independently installed distribution. They do not prove installation or upgrade on a clean machine, real browser login, real-model engineering quality, full interactive PTY execution, or every Gateway/remote workflow. Those are separate acceptance conditions; the product is not release-ready on the strength of this gate alone. Record exact commit and actual CI evidence before accepting any condition.
