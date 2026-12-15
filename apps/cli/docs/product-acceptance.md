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

The candidate uses pnpm deploy with production dependencies. The verifier extracts into a temporary directory outside the checkout, rejects external package symlinks, runs the executable through a symlink, checks isolated authentication, reuses the existing executable and prompt-contract scenarios and removes the temporary installation. Node 24 is required on the target for this acceptance baseline. This is a tar distribution candidate, not a published installer. The required native Linux/macOS matrix runs this verifier.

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

## Performance and reliability (T04)

`node apps/cli/scripts/reliabilityCli.mjs smoke` runs five fresh executable startups and three concurrent persistent structured-JSON CLI processes, four turns each, on a shared isolated home with separate workspaces. `soak` uses four processes, 40 turns each, with three-second intervals. The required quality job runs smoke; the main-only daily/manual reliability workflow runs the bounded soak. The deterministic HTTP provider asserts no duplicated requests and no cross-session user context. The runner verifies every response and durable user transcript, distinct session IDs, child exit and cleanup. Linux `/proc` samples process RSS every 100 ms and at turn completion; startup and turn p50/p95 and first/last/peak RSS are emitted in CI logs. Initial generous guardrails (10 s startup, 20 s per turn, 768 MiB per process) are provisional regression ceilings, not user-facing latency targets or measured baselines. The short soak is not hours-long endurance certification, excludes real model latency and does not yet measure native platforms, descendants' memory, or Gateway load. Tighten budgets after repeated actual observations.

The native deny scenario intentionally verifies the current Host behavior: rejection interrupts the turn, produces no file write and makes no follow-up model request. It does not assert SDK explicit-denial continuation semantics. The Eval contract tests use Vitest in the existing CLI unit job (no separate Node test discovery).

## Release candidate lifecycle (T05)

The native CLI workflow is now reusable and included in the existing required quality gate; no duplicate standalone PR workflow. Each native runner builds and verifies the portable archive for its actual OS/architecture, then exercises `installCli.py` with an isolated prefix. The installer requires Python 3.12+, Node 24, and a digest from a trusted source. It installs into digest-addressed directories, switches the current executable symlink atomically, rejects invalid checksums and unmanaged command paths, supports explicit rollback and uninstalls only managed releases while preserving `~/.ocean`. It never edits shell startup files. Default command path: `~/.local/ocean/bin/ocean` (add to PATH explicitly if desired). The lifecycle test uses two different archives of the same build; it proves switching and rollback mechanics, NOT historical-version compatibility.

Manual quality workflow on main produces per-platform candidate artifacts with checksums and installer, subject to the existing required quality gate. Download only from a successful full quality run; a candidate is not a published release or a cryptographically signed distribution. Windows and additional architectures are not certified, and historical upgrade compatibility, real browser authorization, full Eval and soak evidence remain pending. No automatic GitHub Release publication or signing configuration is created.

## Joint review notes

The existing infrastructure gate explicitly enumerates credential-only job environments. The Eval job has its own exact allowlisted `ocean-cli-eval` environment, `deployment: false`, main-only manual execution and read-only repository permissions; existing production jobs retain their original restrictions. Installer review adds canonical-prefix and private regular lock validation plus a digest-valid path-traversal regression. No release certification is granted by these static changes. Real model credentials/environment protection and historical release evidence remain external prerequisites.

Eval oracle review: expected values and assertions now stay outside the candidate container, which receives only a snapshot of the candidate and test inputs. The evaluator compares actual structured output and post-call arguments, including randomized input cases; a self-reported PASS string is rejected. This reduces trivial false passes, not a claim of adversarial benchmark completeness. Current real-model task scope remains two small file-editing tasks.

## Real browser OAuth integration

The isolated PostgreSQL browser acceptance builds the CLI and reuses the native PTY product scenario with real Gateway auth controllers and database. Chromium visits the CLI-generated headless authorization URL, checks bad-password rejection, signs in, follows the loopback redirect and confirms the callback page. The CLI verifies the issued credential against the protected Gateway API, executes the deterministic tool workflow and logs out. PostgreSQL assertions check code consumption, sequential replay and concurrent exchange (exactly one success). Fixture credentials and temporary traces are removed. Automatic OS browser launch and live production deployment remain separate checks.

### Joint acceptance identity and soak follow-up

The real Chromium test at `5eaed26` reached authenticated tool execution and then exposed incorrect `status` identity: the CLI ignored its saved Gateway work ID. The common identity resolver now reads the saved ID when its credential is active, preserves explicit environment identity overrides, and clears the old ID on direct key replacement. The executable integration suite checks credential association, override and logout. The reliability workflow also runs on PRs changing its runner or workflow, with no paid provider or external credentials; existing ordinary PR smoke and main scheduled soak remain unchanged. This provides bounded soak evidence before harness changes can merge.

## Full interactive feature inventory (T02 — reopened scope)

The previous required gate proved representative flows, not all product commands. The built-in slash registry contains 19 names (including `/mode` and `/quit` aliases); help and completion derive from the same list, and a Vitest check compares it with the native dispatch. `/login` leaves the Ink host and reuses the real startup authentication flow; successful login opens a fresh conversation rather than automatically attaching the previous account's session. Cancel exits this login attempt/CLI without deleting the previous credentials. Explicit environment API keys cannot be replaced through interactive `/login`. The native PTY suite now exercises slash login, help and status in addition to the existing `/exit` flow. Full per-command success/error/state coverage remains pending.

Source inventory for the remaining audit: `index.ts` flags and command registrations, `commands/{mcp,plugins,remote,sessions,tasks,voice}.ts`, `ui/App.tsx`, `ui/composer/MessageInput.tsx`, `ui/panels/{SkillsPanel,McpPanel}.tsx`, `hooks/useOceanInput.ts`, `repl.ts` readline fallback, local/Gateway tool surfaces. Every supported entry requires actual behavior assertions; component or lower-level coverage is not a product pass. Reference `restored-src/src/hooks/fileSuggestions.ts`, `useTypeahead.tsx` and `utils/processUserInput/processTextPrompt.ts` show that @ requires index/filtering, path/attachment resolution and model context, not only a menu. Ocean @ entry remains unimplemented/unverified until the permission-aware end-to-end path is delivered.

### Initial @ reference path

Native composer uses the existing policy-filtered glob adapter for workspace file/directory suggestions, prefix/substring/subsequence ranking, keyboard completion and quoted paths. At submission, explicit text references and trailing-slash directory listings are resolved through the actual existing tool adapters, live read policy, before/after hooks and policy-version checks. Only allowed reads proceed; Ask fails closed rather than silently granting access. Reference data is bounded (8 references, 50,000 serialized characters, 100 directory entries) and included as untrusted user-selected data in the persisted user prompt. PTY test asserts real file bytes reach the deterministic model request. This is an initial scoped native implementation, not reference-source parity: Git ignore semantics, incremental indexing/large-repo performance, cursor-middle completion, images/notebooks, explicit read approval UI and non-TTY/SDK entrypoints still require review/implementation. No completion claim until CI and full T02 coverage.

### Reference file semantics and discovery follow-up

Reference source `attachments.ts` defines `@file#L10-20`, quoted paths, and directory attachments. Native Ocean now maps one-based line references to the existing bounded zero-based file_read adapter, emits first-level policy-filtered directory entries, and strips generated context from composer history recall. The Git discovery filter intersects `git ls-files --cached --others --exclude-standard` with the existing live permission-filtered glob results; ignored untracked paths are excluded without granting access to any indexed path. Non-Git workspaces retain the guarded glob fallback. No long-lived permission-filtered cache is reused; this is not yet the reference's progressive native file index or full ripgrep/.ignore parity. PTY assertions exercise actual Tab selection, ignored candidate exclusion, line range, quoted/multiple and directory references, and denied Read without a model call. Multi-reference resolution also checks a single policy version. Empty directory discovery, cursor-middle completion, image/notebook and MCP/agent mentions, Ask approval and non-native entrypoints remain open.

### Multimodal file attachment follow-up

Adapted the reference `generateFileAttachment` flow to Ocean's already implemented `file_read` image and Notebook output; no duplicate parser. Explicit @ images are validated by detected media type and mapped to AI SDK user image parts; notebook text, outputs and embedded images are included, with an aggregate 2 MiB image-byte limit and existing text budget. The shared durable Core turn reservation stores the original structured user content, compares it structurally when recovering an unfinished turn and passes it to the existing provider adapter. Composer and transcript display show the original prompt rather than generated attachment data. Actual PTY fixture checks two image parts in a real local HTTP model request and notebook text; session test checks persisted input. This is not complete reference parity: provider vision support, image resizing/large-image token accounting, compaction restoration, PDFs, Agent/MCP resource mentions, Ask approval and non-native entrypoints remain open. Existing conservative JSON token accounting may reject large image prompts below the byte cap. No real external model call or completion claim.

macOS prior revision `a1e62af` passed auth handoff but timed out at Tab selection after rendering an asynchronously loaded reference candidate. Keep candidate results in a synchronous ref for key callbacks and allocate a wider, single-line path column. Added focused Ink async-candidate first-Tab regression; actual native PTY assertion remains unchanged. Cause is a suspected render/input timing race, not proven until new CI.

## Development / independent acceptance separation (2026-12-05)

Owner-approved: PR #177 is the acceptance-only branch, based on main. Production implementation and focused module regression files introduced during this audit have been handed off to development PR #175 (`cd4239c1eda514eaa1718dd4fe8bafe2ed83d765`), preserving B06 and assigning other defects to their corresponding #168 modules. Pre-separation snapshot: `5402ca7d25f26f55005f8082970b2d006cb0a450`, retained in branch history. The product source changes (auth, native commands, @ attachment/index, Core multimodal/session changes, package manifests, packager/installer) are removed from this branch relative to main. Independent PTY, real browser/PostgreSQL, executable, engineering, Eval, performance, installation verification, CI and wiring tests remain. Direct implementation-level tests move with their modules rather than importing missing development-only source on main. Earlier implementation descriptions and CI evidence in this document are historical, not claims about this branch after separation.

Expected red gate until corresponding development changes are merged to main and this branch synchronized: startup OAuth state/identity/terminal lifecycle, slash command handoff, @ discovery and model attachments, portable packaging and installation. Do not skip or weaken the assertions to obtain green CI. Missing implementation/build/package errors are blockers, not a product certification. Once #175 changes land, resynchronize #177 with main, preserve independent tests, rerun exact-head CI and review full T01–T05. No real provider or production-release certification is implied. Do not add business source fixes in #177; report reproducible failures to #175/#168.

## Unified development and independent acceptance branch (owner approved)

#175 (`refactor/agent-harness-b06`) is the single active integration PR to main. #177's independent test infrastructure is integrated without discarding its history. Development owns product code and module fixes; acceptance owns product scenarios, defects and independent exact-revision review. #176 remains the open T01–T05 ledger; #168 retains module ownership. Do not treat a branch merge or CI run as complete product certification; no test skips or weakened gates. Existing red checks (native menu expectations, async reference completion) remain open until triaged and rerun. No merge to main before required gates and independent review.

### Independent slash acceptance expansion

A separate `--slash-only` native compiled-CLI scenario reuses the isolated OAuth/HTTP/PTY harness, so slash checks do not depend on the @ scenario succeeding. It targets all 19 built-in spellings across the two scenarios: startup and interactive login, help, identity, tools, tasks, permissions and alias, valid/invalid model selection, add/remove directory and missing argument, skills/MCP panel open/close, unknown command, saved session listing/new/resume/clear with persisted file assertions, interactive logout and quit (existing scenario uses exit). Checks prevent command-only model dispatch. This is a baseline command smoke/state suite, not exhaustive per-command coverage: populated skills and MCP actions, actual alternate model selection, nonempty plan, cross-workspace/invalid-session handling and all error variants remain to be tested. Native matrix and both scenarios are still required. The Ink @ regression now asserts first Tab renders completed input without submission before sending Enter; immediate coalesced Tab+Enter behavior remains a separate unverified edge, not waived. No production code changed.

### Populated product state acceptance

`--state-only` runs independently of the slash and attachment scenarios after a successful build. A loopback provider verifies alternate model routing, actual task_plan tool result and persisted nonempty plan, then /tasks display. Real project SKILL.md and user stdio MCP echo server fixtures exercise Skills disable/enable persistence, MCP tool listing and server disable/enable configuration persistence. No external service or model is used. Existing slash assertions now normalize terminal whitespace for long path output; deliberate panel-close actions wait briefly for input subscription handoff. Immediate post-Esc typing is an open regression edge (Linux previous timeout); not a verified product fix. Existing test failures remain required failures; latest CI pending. Reconnect, search/sort, trusted manual skill invocation, actual MCP model tool call and full task mutation lifecycle still need separate acceptance.

### Stateful tool execution acceptance

Prior `7ae7415` native jobs passed compiled OAuth/references and all 19 slash command baseline scenarios. State suite reached real alternate-model routing, task creation/display and SKILL.md enable/disable persistence, then failed with 0 MCP servers. The personal MCP fixture was created without enforcing mode 0600, incompatible with `McpClientManager.loadConfig` private configuration contract. New fixture chmods 0600 (product gate unchanged). Expanded state suite uses deterministic loopback model tool calls for task update/exit, real `activate_skill` and real stdio `mcp__fixture__echo`; checks returned tool content, persisted task status and cleared plan, model routing and exact request count. This verifies model-driven activation, not trusted manual invocation. Existing UI MCP disable/enable assertions remain. New revision pending CI; no product code changes or test skips.

### Public subcommand acceptance

Extend existing executable integration coverage (same dist/installed launcher) with local MCP add/add-json/list/get/remove scope precedence, duplicate rejection, private config permissions and plugin install/list/update/disable/enable/uninstall lifecycle with preserved source and negative cases. Extend the real engineering E2E's persisted session with public sessions list/history, cross-workspace rejection and no extra model calls. These are process-level state assertions, not Gateway execution coverage. Inventory reviewed: root flags; daemon/login/logout/status/start; mcp/plugins/sessions/remote/tasks/voice groups. Remaining CLI options and remote task/schedule/voice/host behavior require independent evidence; no status promotion. Latest CI pending.

### MCP view-tools regression isolation

At `1b07c5a`, both native platforms pass reference/approval, slash baseline, model routing, task update/exit and Skill activation, and open the populated connected MCP detail page (one real tool); the next Enter fails to show tool catalog. Source `McpPanel` uses React state in useInput; input/render timing, terminal frame behavior and host focus remain hypotheses, not confirmed cause. Preserve native single-Enter assertion, require selected action and raw mode, capture checkpoint. Add standalone Ink component regression with populated manager to localize failure, and independent `--mcp-only` compiled PTY/real stdio provider/tool path to validate the actual tool response and persisted transcript even if the panel fails. Strengthen model fixture checks to read role=tool output rather than serialized call arguments. No product fix, test retry or disabled assertion; latest CI pending. Full MCP panel/state suite and actual post-reenable tool call remain required.

### Public Gateway task lifecycle

The required isolated PostgreSQL acceptance now launches the compiled CLI `tasks start/list/status/cancel/retry/output` and `schedule create/list/cancel` against the existing real NestJS controllers, persisted outbox, Worker and loopback provider. It checks idempotency, actual DB state transitions, completed output, event cursor and terminal SSE replay, missing-run/cursor rejection, one-shot schedule dispatch under concurrent polls, and cancellation preventing dispatch. It uses the existing build/isolated DB gate and does not create a second service or use production credentials. Active-run live-follow interruption, delegation/team/message, other remote/voice/daemon commands remain to be covered. Latest CI pending. MCP input-validator failure remains independent and unresolved.

### Public Remote enrollment acceptance

Reuse isolated Gateway/PostgreSQL E2E with actual WorkspaceHostController/WorkspaceController and services. Compiled CLI pair/add-workspace/list-workspaces tests private credential file, stored credential hash, read-only root binding, owner isolation, rejected foreign host takeover, credential rotation and prior credential invalidation, archive/revoke visibility. HTTP cleanup and service authentication checks complement CLI assertions. Real WebSocket `remote serve`, remote RPC execution, read/write behavior and reconnect remain unverified in this harness (RpcGateway is stubbed); no claim of complete Remote delivery. CI pending.


### Protected development-branch real-model evaluation

Manual Eval is allowed on main and the explicitly allowlisted refactor/agent-harness-b06 branch (#175); this supersedes earlier main-only notes. Checkout is pinned to the dispatch commit SHA. Keep ocean-cli-eval environment branch rules restricted to these exact branches, required reviewer approval, separate scoped credentials and provider spend limits. Never expose credentials to arbitrary branches or fork PRs. Existing two-task Eval is only a baseline; S01–S08 full project evaluation remains open. Dispatch and environment configuration require authorized GitHub access.


### Automatic paid acceptance for the approved integration PR

PR #175, same-repository branch refactor/agent-harness-b06 into main, triggers the existing reusable real-model Eval only when non-draft. As owner-approved for faster diagnostics, Eval starts independently, in parallel with the deterministic Quality Gate rather than waiting for its completion. Job ordering in YAML does not guarantee runner scheduling priority. This may spend the bounded Eval budget even if a later deterministic check fails; neither check is waived for acceptance. Ready-for-review triggers a fresh quality run. The tested revision is the exact PR merge commit (manual dispatch tests the selected branch commit). Automatic runs reuse retained success evidence or fail on retained failure evidence for that revision; concurrent evaluations serialize by revision. Explicit manual dispatch may rerun. Cancellation, expired/deleted artifacts or infrastructure failure before evidence upload can still allow a repeat; provider quotas remain required. Environment approval and branch rules must authorize the trusted PR context (refs/pull/175/merge) as well as the manual branch; never grant arbitrary branches or fork PRs. The separate Eval job blocks overall workflow success when it fails but existing ruleset required-check settings remain unchanged; owner review must enforce Eval success before merge. Current two-case real-model baseline is not S01–S08 certification.

### Eval environment setup and configuration-failure recovery

Configure the dedicated `ocean-cli-eval` GitHub Environment, not `production`: add `OCEAN_EVAL_API_KEY` as an Environment secret, and `OCEAN_EVAL_MODEL` and `OCEAN_EVAL_BASE_URL` as Environment variables. Set the exact provider model ID and HTTPS OpenAI-compatible base URL (without `/chat/completions`); no default provider endpoint is used. Do not place Eval credentials in the production environment or expose their values in logs, issues or committed files. A configuration failure emits redacted diagnostic codes with zero completed tasks and a nonzero exit; an uploaded failure artifact is not a real-model acceptance pass. The automatic same-revision failure guard also applies to configuration failures, so simply rerunning a failed PR job will not bypass retained failure evidence. Preserve that evidence; after correcting configuration, validate on a fresh approved PR revision with the complete deterministic gate. Manual `workflow_dispatch` requires the workflow to exist on the default branch and the selected ref to be allowed. Never loosen the identity gate or delete failure evidence just to obtain a green run.

### RS02 conversation rendering closeout

2026-12-11: exact branch revision `15cb61c1d1d77b52cb0f40617a17f88ef38c73eb`, Ink 8 candidate CI [48752146089](https://github.com/PinkCar520/ocean/actions/runs/48752146089), 139 CLI test files / 1047 tests PASS, frozen install and CLI typecheck PASS. Exact PR Quality Gate [48752146076](https://github.com/PinkCar520/ocean/actions/runs/48752146076) macOS native job 149870598545 PASS; Linux job 149870598423 fails the upstream sandbox positive control (`CAP_SYS_ADMIN` / nested user namespace), and Harbor job 149870598913 reports two HARBOR_TRIAL_FAILED cases. No attribution of Harbor root cause to UI or external provider without evidence. The native message window uses the reference UUID anchor with 200/50 thresholds; the history viewport uses the reference-derived virtual list and Ink 8 contentOffsetY. Superseded messageWindow, ConversationHistory and sticky-tail handle removed. Ctrl+O remains a distinct detailed transcript. Candidate follow-up keeps ordered virtual keys stable across live row replacements and extends existing Ink / compiled native PTY tests for PageUp/PageDown, unchanged composer draft, no extra model request, and retained reading position when new content arrives. Exact follow-up CI pending. Scope-limited delivery review only: mouse/selection and screen-cell search highlighting remain non-equivalent; no full reference equivalence, aggregate quality success or merge claim.
