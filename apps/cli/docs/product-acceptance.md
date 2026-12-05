# Ocean CLI product acceptance

This extends the existing Vitest subprocess integration tests, not a second harness. The required quality job builds the CLI and workspace dependencies before running the existing unit and integration suite with `OCEAN_CLI_TEST_TARGET=dist`. The process fixtures launch the compiled JavaScript directly with Node, with no tsx loader and no fallback to source. Local source-mode tests remain available by default.

## Reproduce the compiled executable checks

From the workspace root, with the locked dependencies installed and Node 24:

```sh
pnpm --filter '@ocean/cli...' build
OCEAN_CLI_TEST_TARGET=dist pnpm --filter @ocean/cli exec vitest run src/llm/core-cli-
```

The existing subprocess fixtures use temporary workspaces and a local deterministic HTTP model provider. Coverage includes CLI startup and command parsing, prompt contract, compaction, crash recovery, policy drift, project memory and skill scope/revision. Existing native PTY UI fixtures are retained.

## Portable CLI candidate

```sh
pnpm --filter '@ocean/cli...' build
node apps/cli/scripts/packageCli.mjs /tmp/ocean-cli.tar.gz
node apps/cli/scripts/verifyPortableCli.mjs /tmp/ocean-cli.tar.gz
```

The candidate uses pnpm deploy with production dependencies. The verifier extracts into a temporary directory outside the checkout, rejects external package symlinks, runs the executable through a symlink, checks isolated authentication, reuses the existing executable and prompt-contract scenarios and removes the temporary installation. Node 24 is required on the target for this acceptance baseline. This is a tar distribution candidate, not a published installer. The required Linux CI job runs this verifier.

## Full product acceptance scope (Issue #176)

| Module | Required evidence |
| --- | --- |
| T01 Software Quality | Existing unit, integration, contract, static analysis, security regressions and required gate |
| T02 Product E2E | Compiled/installed executable; interactive PTY, browser authentication, representative real tools and approvals, local/Gateway sessions, recovery and errors |
| T03 Agent Evaluation | Real model tasks with hidden/independent assertions, success rate, model/cost/time, protected test credentials |
| T04 Performance & Reliability | Startup, time and memory budgets; concurrent sessions, bounded stress and soak, resource cleanup |
| T05 Release Acceptance | Independently installed candidate on supported OS/architectures, install/upgrade/removal/rollback, exact artifact identity and release gate |

Do not count the candidate as a complete installer or release certification. The Linux portable archive step does not demonstrate macOS or Windows distribution, cross-version upgrade, real browser login, interactive end-to-end PTY, real-model engineering quality, performance/soak or every Gateway/remote workflow. All remain pending until exact commit and actual execution evidence are independently accepted. Avoid duplicating Core migration statuses.

## Native interactive product scenario

The existing native-terminal workflow also builds the CLI and runs `interactive-product-acceptance.py` under macOS and Linux PTYs. It drives the real login menu, loopback OAuth state validation and code exchange against a deterministic test Gateway, workspace trust, actual permission decisions, real file effects, session persistence and logout. This is a headless authorization protocol fixture, not a real browser or production Gateway login. No model API keys are needed. The browser UI and production token exchange still require separate end-to-end evidence.

## Representative engineering workflow

`core-cli-engineering.integration.spec.ts` drives the real CLI against a deterministic loopback model: a Git fixture begins with a failing Node test, the CLI reads and edits its source, runs the test through its actual Bash tool, and persists a conversation. Independent assertions verify the unchanged test, exact source change, Git diff and passing test. The portable package verifier reuses this same scenario. The fixed model responses are not evidence of autonomous reasoning quality (T03).

The native PTY regression also covers the authentication-menu to readline trust prompt handoff: commit `90c27ce` exposed an early process exit on both macOS and Linux. The trust and API-key prompts now explicitly acquire the terminal input reference after Ink unmounts; revalidation is required.

## Agent Evaluation (T03)

The manual `Ocean CLI Agent Evaluation` workflow is restricted to main and uses the `ocean-cli-eval` environment. Configure an environment-scoped `OCEAN_EVAL_API_KEY` secret, `OCEAN_EVAL_MODEL` and optional HTTPS `OCEAN_EVAL_BASE_URL` variables; configure required reviewers and provider-side spend limits before use. The runner uses a loopback proxy, never passes the upstream key into the CLI child, exposes only file tools and bounds each task to eight requests and 2048 output tokens per request. Candidate code is evaluated in a resource-limited, network-disabled container; only the result metrics are retained. This is a small two-task smoke benchmark, not a representative SWE-bench or security sandbox certification. Token usage must be returned by the provider. No dollar cost is claimed; provider-side quotas remain necessary. The real-model workflow is manual until a baseline, credentials and spending policy have been independently verified. PR CI runs offline budget and usage contract checks only.
