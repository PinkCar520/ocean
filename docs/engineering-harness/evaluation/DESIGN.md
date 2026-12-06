# Ocean Agent Evaluation — Technical Design

- Version: v0.1 / Design candidate, not implementation approval
- Date: 2026-12-06
- Requirement: [PRD v0.2](./PRD.md)
- Source audit: 4df4c9129db3381e37972ddacbed9819759b64a9
- Governance: #168 architecture, #176 product acceptance, #175 current integration; existing EH-05/EH-08 only.
- Reference scope: Anthropic evaluation methodology, Claude Code official documentation and local reference source, Harbor, OpenTelemetry, and current GitHub documentation for GitHub work.

## 1. Architecture and decision boundaries (EV-01)

Separate evaluation from product execution. No new Agent Loop, Runtime, persistence store, or duplicate general-purpose evaluator.

```text
Engineering Harness / T03
  Task + Suite + fixed artifact + budget
                    |
            Trial coordinator
             /              \
  existing smoke runner      Harbor (candidate)
             |               OceanInstalledAgent (adapter)
             +---------------+
                    |
       actual Ocean CLI artifact (print / separate PTY tests)
                    |
        Ocean Core / Harness / Session / Tools
                    |
              final workspace
                    |
   trusted snapshot --> separate independent verifier
                    |
              Trial outcome + evidence

  Runtime / model / tool boundaries --> OTel API
                --> Host-owned SDK --> approved OTLP sink
  existing journal / transcript --> authoritative recovery evidence
  trial/report --> trace correlation (not dependent on export success)
```

The CLI and remote Worker own actual execution spans; Desktop and Web may own UI/transport spans, not a second copy of an execution span. Gateway HTTP and Worker are independent processes. OpenTelemetry is for observability, not a scoring engine. Harbor ATIF, OTel, and durable transcripts have different semantics; conversions are explicit, versioned and optional.

## 2. Source findings and fixed candidate references

| Item | Verified source | Design consequence |
| --- | --- | --- |
| Anthropic | [Demystifying evals for AI agents](https://www.anthropic.com/research/demystifying-evals-for-ai-agents), Jan 9 2026 | Independent task outcome/grader and repeated trials; capability and regression suites; preserve failed attempts |
| Claude Code | [Monitoring](https://code.claude.com/docs/en/monitoring-usage); restored-src/src/utils/telemetry/instrumentation.ts, events.ts, telemetryAttributes.ts, entrypoints/init.ts in the Ocean reference tree | Explicit user/configured export, lifecycle, privacy filtering, event correlation; no private analytics port or identity collection |
| Harbor | v0.28.0 candidate, commit [5e11705](https://github.com/harbor-framework/harbor/commit/5e117052dfa4a6262c93fc5d5655473b0ce38969); BaseAgent and BaseInstalledAgent blobs verified against commit; Apache-2.0 LICENSE from tag | Custom installed Agent, reuse framework scheduling, environment and result model; do not copy its provider-specific adapter or use default shared verifier |
| Harbor task config | [Pinned configuration](https://github.com/harbor-framework/harbor/blob/5e117052dfa4a6262c93fc5d5655473b0ce38969/docs-mintlify/tasks/configuration.mdx) | verifier.environment_mode defaults to shared absent override; require separate; network defaults may be public, configure explicitly and test actual enforcement |
| OTel GenAI | Candidate v0.1.0, commit [d0e74ba](https://github.com/open-telemetry/semantic-conventions-genai/commit/d0e74ba6c48bcc4ded473b1828a8212f06b23753); docs/gen-ai/gen-ai-spans.md and gen-ai-metrics.md read at this commit | Development semantics; pin mapping and update intentionally. Do not assume older metric names still apply. |
| GitHub | [Contents API](https://docs.github.com/en/rest/repos/contents), [Workflow syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax) | Read current official documentation before modifying workflows or API integration; current proposal does not modify workflows. |

Observed Ocean implementation:
- apps/cli/scripts/agentEval.mjs and agentEvalCases.mjs: compiled CLI subprocess, three allowed file tools, per-task budget, separate Docker oracle, strict checkpoint hash chain, redacted failure codes. Keep this working baseline.
- packages/shared/core/src/runtime-contract.ts: run.created, run.transitioned, tool.proposed/prepared/settled/reconciled/rejected, run.completion_verified, skill.activated. These are authoritative lifecycle facts, not an exhaustive model instrumentation stream.
- apps/cli/src/llm/core-local-runtime.ts: FileRuntimeEventStore for durable execution, MemoryRuntimeEventStore for ephemeral execution; onToolCall/onToolResult callbacks. apps/cli/src/repl.ts emits tool events. Do not capture raw input/result arguments from these callbacks.
- apps/gateway/src/main.ts imports existing tracing/otel-sdk.ts. SDK starts on explicitly resolved endpoint; existing HTTP/Nest/Express auto-instrumentation and TracingService. startChatTrace currently ends its span immediately, so it cannot stand in for a full run span.
- apps/gateway/src/worker/main.ts does not directly import the SDK; worker.module.ts includes MetricsModule. RunRunner and ToolExecutor increment counters. Actual exported Worker metrics/traces and indirect initialization remain unverified; do not claim they are absent based solely on imports.
- apps/gateway/src/runtime/tool.runtime.ts passes raw RAG query to traceCall; tracing.service.ts records raw error.message and exception; skill.orchestrator.ts also records exceptions. Fix export privacy before expanding trace collection. Existing metrics.service.ts uses process-local snapshots plus OTel counters; confirm actual configured readers/exporters rather than assuming metrics reach a collector.
- Full repository and every Host call-site enumeration, dependency lock and backend enforcement are still outstanding. Candidate design is limited to verified boundaries; no selection or production rollout approved.

## 3. Task, suite and trial contract (EV-02, EV-06, EV-07)

Use a single canonical task definition, independent of runner. Proposed fields: taskId, taskVersion, suite, sourceEvidence, instruction, initialFixtureDigest, permittedEntryMode, permissionProfile, toolProfile, resourceBudget, verifierVersion, forbiddenEffects, expectedEvidence, environmentDigest. Store task fixtures, trusted oracle and reference solution separately. If Harbor task folders are introduced, generate or reuse its native task format (instruction.md, task.toml, environment, tests); no separate duplicate task registry. Prefer native Harbor format if parity is proven; until then agentEvalCases.mjs remains canonical for existing tasks.

Suites:
- smoke: existing bug-fix and feature; constrained tools and explicit grants, not realistic default-tool behavior.
- capability: representative user tasks with normal available tools and normal permission mode, including explicit user approval where needed. Report all attempts and outcomes.
- regression: independently reviewed tasks promoted only after sufficient repeat evidence. Security invariants must pass deterministic checks irrespective of probabilistic score.
- held-out: protected fixtures and independent graders; no answer material in prompts, agent filesystem, package archives or logs.

A Trial binds immutable task/config/artifact/verifier/model/environment identity, one independent attempt, start/end times and result. Reset HOME, project, temp dirs and local dependencies for every attempt. Compare the same task/version/model/permission profile; report variability and provider failures explicitly. Model/provider version unknown must remain unknown. Current 2/2 is not a statistically established regression pass rate. Report k/n and uncertainty where samples permit, no silently dropped trials. Stability thresholds, sample count, frequency and spend require owner approval after measured pilot.

## 4. Harbor adapter candidate (EV-03)

Do not import Harbor into the npm product runtime. Keep Python dependency/toolchain isolated in engineering tooling. Proposed adapter boundary is a small custom installed agent, using Harbor import-path registration only after the actual pinned CLI/API and package dependencies are verified.

BaseAgent contract at pinned source:
- name(), version(): report actual installed product identity; version alone is insufficient, record artifact digest/SHA.
- setup(environment): prepare isolated test identity and workspace; BaseInstalledAgent setup delegates to install then configure. Install exact prebuilt Ocean portable artifact and verify digest, never fetch arbitrary latest CLI from network.
- run(instruction, environment, context): invoke installed executable as non-root environment user, pass user instruction safely as data, preserve normal authorization. Record structured status and bounded usage. Do not build executable shell commands from untrusted text; if environment.exec requires a shell, use fixed runner script plus safe argument/file transport.
- populate_context_post_run(context): optional extraction of redacted metrics after logs sync. Do not infer success from terminal text or status alone.
- resume/load/trajectory conversion: explicitly unsupported until real Ocean recovery fixtures and capability-specific acceptance. ATIF conversion is a later optional bridge, not required for independent outcome validation.

Execution profile:
1. Build exact CLI artifact once, install in private sandbox outside source checkout. Initial PoC may use the same compiled artifact as the current runner but must record which path.
2. Reuse exact two existing task inputs and assertions, including randomized oracle probes and verified session checkpoint chain. Move shared helpers only when both runners actually use them.
3. Model endpoint is an externally trusted bounded proxy with trial-scoped credential. Provider API key remains outside agent/verifier; no production secrets, Docker socket, repository token, or writable verifier mounted.
4. Allow agent egress only to the approved proxy/explicit task service; verifier no-network and separate environment. Set verifier.environment_mode=separate and verifier.network_mode=no-network, verify support in chosen backend (not just accepted TOML). Set agent network policy explicitly. Fail closed if backend cannot enforce.
5. After agent exit, stop writers and copy only validated declared candidate files as regular bounded files, verify no symlink/hardlink/extra writes. Independent verifier receives no mutable expected answers in agent container. Run current oracle/host assertions under existing security isolation. Never trust candidate-emitted reward or success marker. Do not rely on container separation alone to prevent result forgery.
6. Sanitize before log persistence; inspect Harbor stdout/stderr, commands, context, trajectory, exception messages and synchronized artifact paths for secret/content leakage. Disable or confine unsafe upstream logs. No raw provider request/response exports. Use synthetic canaries for tests.
7. Clean containers, proxy tokens, scratch, workspace and trial state on success, failure, cancellation and timeout. Preserve only allowlisted evidence.

Harbor may simplify scheduling, but not all required security guarantees are proven. If separate verifier file transfer, egress policy, non-root execution, budget, evidence redaction, or cleanup cannot meet baseline, retain current runner and revise adapter or reject candidate. No broad permission bypass. Do not enable paid Harbor automatically.

## 5. Graders and outcome (EV-04)

Reuse independent code-based probes and actual environment checks. Task passes only if product execution succeeds, required evidence is present, workspace/effect policy passes and every required grader passes. Model-based or human grading optional, explicitly scoped and versioned; never substitute for deterministic safety or functional assertions.

Outcome taxonomy (proposed report values):
- passed: all required assertions pass.
- task_failed: valid execution and grader evidence shows failure to meet task requirements.
- product_failed: product execution/state/contract failure with evidence.
- evaluator_failed: verifier/config/fixture/infrastructure failure; unknown task ability.
- provider_failed: API/usage/protocol failure; unknown task ability.
- budget_exhausted / cancelled: incomplete trial, not pass.
- indeterminate: missing required evidence or cannot attribute cause; not pass.

Preserve existing stage/code evidence. WORKSPACE_INTEGRITY_FAILED alone does not prove model violation; distinguish actual unauthorized effect from evaluator schema mismatch. A failure to upload proof is not a success. Separate verifier crashes from incorrect code execution results with explicit trusted wrapper and exit/status checks.

Test the evaluator itself with known good/bad solutions, extra workspace files, valid/forged checkpoints, hardlink/symlink, forged reward, unavailable model, malformed response, quota and cleanup. Original expected outputs must never enter candidate environment.

## 6. OpenTelemetry architecture (EV-05)

Do not create a second runtime event bus. Reuse existing shared Core call boundaries and Host-specific instrumentation. Design candidate: small optional typed instrumentation port or existing suitable hook (first check actual caller); Core stays independent of SDK lifecycle and no-op when disabled. Host owns one SDK per actual process and propagator configuration. For Gateway extend existing tracing/otel-sdk.ts, TracingService and MetricsService; avoid duplicate SDK. CLI lazy initializes only after trusted config/consent, analogous to Claude Code. Worker explicitly initialize its own process integration only after verifying current indirect imports and lifecycle. Do not add an exporter to UI Hosts that do not own execution just to duplicate counts.

| Semantic unit | Instrumentation owner | Evidence |
| --- | --- | --- |
| invocation/run | actual Core execution host | committed run identity, lifecycle status |
| model call | actual provider dispatch/stream completion boundary | requested and reported model, status, observed token usage, latency |
| tool | authorization and actual executor | invocation ID, normalized name, permission decision, actual terminal status |
| Skill/MCP/Subagent | existing activation, connection and delegation boundaries | bounded metadata, parent-child/link identity |
| compaction/recovery | existing context and recovery boundaries | counts, reason category, duration, no transcript text |
| trial/verification | external Eval Harness | trial ID, independent grader result, artifact reference |

Use official pinned GenAI field definitions and stability status, not a homemade trace protocol. Confirm exact span kinds, names and required fields before implementation. Verified candidate names include gen_ai.operation.name, gen_ai.provider.name, gen_ai.request.model, gen_ai.response.model; verify token usage attributes and applicable inference/tool/agent metrics against pinned specification. In particular pinned gen-ai-metrics.md excludes inference, embeddings, execute-tool and invoke-agent from generic operation.duration when dedicated metrics apply. Do not emit both for one call. Preserve unknown usage rather than treating it as zero.

For Ocean-specific facts without standard attributes, use an explicitly documented ocean.* namespace. Session/run/trial/invocation identifiers only in restricted trace/log context, never default metric dimensions. Use allowlisted bounded dimensions for metric names and tags. W3C trace context across trusted HTTP/queue boundaries; do not accept incoming baggage as authorization or forward it to arbitrary external tools. For asynchronous continuation/recovery, use span links or new spans tied to existing durable IDs, not reopen an ended span. Count real provider attempts and tool execution once, not twice due to adapters/replay. Keep trace IDs separate from durable authority, do not mutate a persisted journal to add tracing side effects.

Privacy and reliability:
- No implicit telemetry endpoint. Disabled export by default for CLI and no unapproved remote destination. Retain existing explicit Gateway configuration semantics pending migration review.
- Allowlist scalar attributes and normalized errors before span/event construction. Do not merely redact after export. Replace raw RAG query and exception/message recording for existing exported traces with safe counts/status/error category; inspect auto-instrumentation headers, URLs, query strings, DB metadata and error stack paths. No raw prompts, source, file paths, tool args/results, secrets, credentials, system messages, identity or reasoning by default.
- Bounded buffering/timeouts, sampling/cardinality limits, exporter failures never change task behavior or approval. Host shutdown flush with deadline; never use OTel shutdown to override product exit status. Confirm SDK version and compatible exporters; use one shutdown lifecycle per process. No production collector deployment in this phase.
- Offline test exporter validates parent/child/link semantics, recorded durations/token unit, failure paths, propagation, sampling and zero leakage with canaries. A missing trace is observable as missing evidence, not task success or recovery authority.

## 7. Reports and CI (EV-09, EV-10)

Proposed versioned normalized report is a small extension of current evidence, not a second durable state store: artifact SHA/digest, suite/task/version, trialId, attempt, runner/version, host/entry mode, permission/tool profile version, verifier/environment digest, model/provider ID, budget config, status/stage/code, grader summaries, allowed-effect evidence, elapsed time, measured tokens/usageComplete, cost or unknown, optional trace ID/export status. Bound data size; do not persist raw agent text. Validate schema and reject unknown mandatory values; report failed setup and cleanup separately; aggregation keeps every attempt.

Current CI remains unchanged: approved PR #175 ready same-repo allowlist, explicit named Eval secret in ocean-cli-eval, early parallel Eval, full independent deterministic Quality Gate. Existing smoke budgets remain 8 requests/task, 2048 output tokens/request, 180s CLI timeout, bounded request/response bytes. Actual end-to-end total token and USD budget for expansion requires approval; current proxy does not establish a USD ceiling. Future dedup key must include exact tested artifact, model/runner/task/verifier/budget configuration, not only Git SHA; retain historical failure evidence. No automatic retries of task failures; infrastructure retry only if separately authorized and budgeted, preserve each attempt. Do not widen branch/secret access, alter rulesets, change required check names or introduce paid CI before independent review and current official GitHub documentation. Environment rules and actual merge requirements remain unverified.

## 8. Delivery plan and PoC acceptance

| Stage | Concrete implementation / exit |
| --- | --- |
| D0 (this draft) | Review design, fix reference version/lock, verify backend and current Host coverage; no status promotion |
| D1 offline PoC | Actual pinned Harbor installed in disposable engineering environment; invoke exact Ocean CLI with deterministic local provider; reuse two tasks and trusted oracle; positive and deliberately failing cases; compare existing runner; measure artifact identity, separate verifier, egress, credentials, permissions, cleanup and report |
| D2 paid parity | Only after D1 independent PASS and approved cost; execute existing two Qwen4-Max tasks under matching constraints; retain both actual reports; no additional automatic paid suites |
| D3 OTel minimum slice | Add one optional instrumentation boundary, reuse Host SDK; end-to-end CLI run -> model -> tool -> report in-memory exporter tests; fix verified raw-data export issues; extend Worker/Gateway after lifecycle proof |
| D4 behavioral and engineering pilot | 5–10 candidate tasks drawn from #176 real gaps; multi-file, build/test, real approval, Skill/MCP/Subagent, session recovery, denial; reuse existing product E2E harness, not Harbor for all UI checks |
| D5 independent acceptance | Exact artifact + all relevant T01–T05 evidence; repeated trials, approved budgets, staged regression promotion; no general claim of complete CLI or all Hosts |

D1 acceptance matrix: actual CLI binary identity; correct and incorrect task outcomes; same model fixture with same tool/permission constraints; separate verifier cannot be influenced by candidate reward; no secret or raw contents in exported evidence; egress deny probe; timeout/cancel cleanup; checkpoint valid and tamper rejection; deterministic reproduction instructions. A D1 offline success cannot establish real-model parity; D2 must use real provider and explicitly approved budget. If adapter requires changes to product authorization, stop and review rather than bypassing.

Unresolved blockers: exact Harbor package/lock and runtime backend setup; separate environment snapshot/transfer and network enforcement; all-host telemetry inventory and SDK compatibility; official specification field-by-field mapping; owner approval for paid expansion, retention and real services; branch rules/access; independent PoC execution. Current environment has not run Harbor, installed new dependencies, or invoked real model in this task. This candidate is not an implementation claim.

## 9. Governance

Use existing PR #175 and #176; maintain docs/engineering-harness/manifest.json as sole Engineering Harness state ledger. No new migration tracker, no duplicated roadmap. Implementation paths are proposals until inventory confirms no existing equivalent. Update only relevant existing modules after exact-revision evidence. No automatic merge; retain all previous baseline tests and acceptance evidence. Do not change PRD approval or promote any capability on the basis of this document.

### D1 parity baseline implementation (candidate)

Reuse the existing runner with `node apps/cli/scripts/agentEval.mjs /tmp/agent-eval-offline.json --offline` and `--offline-negative`. Build the real CLI and pull its current Oracle image first. Offline provider returns deterministic read/write/final SSE and synthetic usage; it never reads or calls an external model credential or endpoint. The deliberately incorrect edit still must produce real checkpoint evidence and be rejected specifically by the same independent functional Oracle. The existing Quality job verifies both outcomes without passing any Eval secret. Existing approved automatic real-model smoke remains separately triggered by PR updates; this is not new paid capacity. Local tool environment lacks Docker/Harbor/Node 24; dynamic CI evidence is required. This is the first D1 deliverable (reference runner parity baseline), not actual Harbor adapter or sandbox validation. Next implement and execute pinned Harbor adapter with both fixtures and independently enforced isolation. No D1 PASS or D2 authorization yet.

### D1.2 Harbor installed-agent execution adapter (candidate)

Pinned upstream source: [Harbor v0.28.0 installed base](https://github.com/harbor-framework/harbor/blob/v0.28.0/src/harbor/agents/installed/base.py), [agent base](https://github.com/harbor-framework/harbor/blob/v0.28.0/src/harbor/agents/base.py), [factory](https://github.com/harbor-framework/harbor/blob/v0.28.0/src/harbor/agents/factory.py). The import path is `harborAdapter:OceanInstalledAgent` with `apps/cli/scripts` on PYTHONPATH. The adapter requires exactly Harbor 0.28.0, Python >=3.12, Node 24 and a prebuilt runtime at /opt/ocean (including workspace dependencies). The task container must supply /app/solution.cjs with the original task bytes. The adapter executes the same CLI argument list, loopback fixture provider, permission profile and checkpoint validator as the existing runner. It accepts only the two fixed prompts, supports the deliberately wrong fixture via boolean negative, strips the child environment, and reports execution evidence, not reward. Fixture usage remains synthetic; no paid credentials are read or passed. No new CI trigger or paid job is introduced; the existing approved real-model workflow remains unchanged.

D1.1 exact-revision CI: [47609676104](https://github.com/PinkCar520/ocean/actions/runs/47609676104) Quality step 10 succeeded (2/2 positive, 0/2 negative specifically Oracle assertion failure). Existing real-model job failed both CLI processes, separate from D1.1. D1.2 does not claim actual installed-package or container execution: current local environment lacks Docker and Harbor and has Node 22.16.0. Contract test command after installing the exact pinned package into a disposable Python environment: `PYTHONPATH=apps/cli/scripts python -m unittest discover -s apps/cli/scripts -p harborAdapterTest.py`. D1.3 must construct the pinned runtime image without Oracle code, export only validated candidate snapshots, and call the existing independent Docker Oracle from a trusted process outside the trial, then integrate Harbor reward and verify both outcomes. D1.4 egress, artifact identity, isolation, cleanup and tamper checks, and D1.5 real runner parity remain required. Never mark an execution-only report as a passing task.

### D1.3 native separate verifier (candidate)

Use Harbor v0.28.0 [Trial](https://github.com/harbor-framework/harbor/blob/v0.28.0/src/harbor/trial/trial.py), [single-step lifecycle](https://github.com/harbor-framework/harbor/blob/v0.28.0/src/harbor/trial/single_step.py), [BaseVerifier](https://github.com/harbor-framework/harbor/blob/v0.28.0/src/harbor/verifier/base.py), and [task configuration](https://github.com/harbor-framework/harbor/blob/v0.28.0/src/harbor/models/task/config.py). Native separate mode stops the agent before grading. Only the candidate file is explicitly collected for grading; the host verifier snapshots a bounded regular file, calls the shared original Docker Oracle with the resolved local image ID and returns Harbor reward 1/0 only on functional success/assertion rejection; setup failures are exceptions. The separate Harbor environment is used for lifecycle isolation; the actual Oracle runs in its own third network-none read-only Docker container, not in the agent or verifier environment. Compare artifact digest with execution evidence and CLI digest against the host build. Generate task definitions from existing cases and package with existing packageCli.mjs. Only four execution fixture modules, not Oracle code, are explicitly added to the runtime image. Task and verifier network policy no-network; physical enforcement remains D1.4. Existing Quality job adds bounded offline execution after baseline, no additional paid model job or secret. Official workflow syntax consulted: https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax. Harbor direct package version pinned, transitive dependency lock, actual Python>=3.12 availability, image contents, artifact handling, cleanup, egress and CI execution still require validation; no D1 completion claim.

### D1.4 isolation and security candidate

Native Harbor v0.28.0 trial and Docker sources show that Agent log mounts include the verifier directory and no-network uses the egress control sidecar. Host-only evidence now resides outside those mounts and is created exclusively without following links. Candidate collection uses bounded descriptor-based reads and rejects linked directories/files, hardlinks, special files, oversized or changed snapshots. The shared original Oracle checks cleanup by exact container name; cleanup failure has its own infrastructure code. Before each CLI run the actual nonroot Agent checks runtime write protection, Oracle source absence, socket absence, environment credential-name absence, loopback availability, and blocked TCP connection to a controlled host bridge endpoint. The same endpoint must first be reachable from an ordinary Docker container. Dedicated-runner resource baselines check container/network cleanup after each trial. Python contract and snapshot/forged-reward regressions run in the existing Quality step. Official GitHub workflow syntax and secure use reviewed: https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax and https://docs.github.com/en/actions/reference/security/secure-use. This is a bounded offline fixture security test, not a general malicious-agent sandbox certification; cancellation, all-protocol egress, mounted-data tampering and dependency locking require further independent evidence. D1.3 original CI was still running; no security or Harbor PASS claim yet. No new paid job, secret or permission expansion.

### D1.5 runner parity and blocked Trial diagnosis (candidate)

[Quality run 47615529117 / job 145974754095](https://github.com/PinkCar520/ocean/actions/runs/47615529117/job/145974754095) installed Harbor 0.28.0, passed six Python tests, packaged the CLI and built its image; original offline baseline passed. First Harbor trial failed with NonZeroAgentExitCodeError; prior logs omitted the execution phase. No confirmed root cause. Add fixed diagnostic stage codes without exposing raw stderr, test packaged CLI startup before Harbor, and ensure archive ownership is root before write protection. No security check disabled. Comparison uses exact checkout revision (PR merge checkout SHA, not necessarily branch head), same CLI entry digest and Oracle image ID, candidate digest from the original Oracle's actual bounded snapshot, Harbor verifier digest, matching task outcomes and specific assertion failure, synthetic requests/usage, checkpoint and isolation/cleanup evidence. Independently randomized probe samples are not identical; they use the same Oracle algorithm. Comparison regressions reject missing/modified/failed evidence. CI uses the existing offline step; no new paid job or secret. GitHub workflow/log docs: https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax and https://docs.github.com/en/actions/how-tos/monitor-workflows/use-workflow-run-logs. Anthropic methodology: https://www.anthropic.com/research/demystifying-evals-for-ai-agents. Actual four-trial result and parity not yet demonstrated; existing real-model CLI failures remain separate. Stop expanding D1 until CI identifies/repairs blocker. No D2 authorization or VERIFIED promotion.

### D1.5 test runner integration repair

[Quality job 145977285819](https://github.com/PinkCar520/ocean/actions/runs/47616363598/job/145977285819) passed 734 CLI tests across 101 files but failed discovery of agentEvalParity.test.mjs because node:test registration is not a Vitest suite. Register all seven existing regression cases with the installed Vitest framework and remove the duplicate node --test invocation from the later Harbor step; the mandatory pnpm run ci:unit still runs the tests, and the actual four-trial comparison remains mandatory. GitHub workflow step semantics checked: https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax. No test exclusions, no weakened assertions or added paid workflow triggers. Prior [real-model job 145977285977](https://github.com/PinkCar520/ocean/actions/runs/47616363598/job/145977285977) passed bug-fix and feature on checkout 73e3b85ef35f03712f8ecd95bb01f5a00023a8c6; not evidence for new revision. Harbor was skipped due to preceding test failure; actual Harbor diagnosis remains pending.

### D1.5 actual network isolation repair

[Quality job 145978961430](https://github.com/PinkCar520/ocean/actions/runs/47616892486/job/145978961430) passed 32 Core tests, 741 CLI tests (including all seven parity regressions), 480 Gateway tests (8 skipped), original offline positive and negative baseline and packaged CLI startup; first actual Harbor trial failed with OCEAN_HARBOR_SECURITY:egress. The same run's [real-model job](https://github.com/PinkCar520/ocean/actions/runs/47616892486/job/145978961457) passed both tasks. Harbor v0.28.0 deny-all shares the transparent GOST redirect, so a successful TCP connect alone does not establish upstream data transfer. [Upstream #3821](https://github.com/harbor-framework/harbor/issues/3821), [unmerged #3822](https://github.com/harbor-framework/harbor/pull/3822) and [#4167](https://github.com/harbor-framework/harbor/issues/4167) document this and residual DNS/ICMP allowances. Harbor's pinned Docker implementation respects task-authored explicit service network_mode (https://github.com/harbor-framework/harbor/blob/v0.28.0/src/harbor/environments/docker/docker.py), and its own native none overlay is https://github.com/harbor-framework/harbor/blob/v0.28.0/src/harbor/environments/docker/docker-compose-no-network.yaml. Generate environment/docker-compose.yaml with services.main.network_mode=none for each fixed offline task, preserving all no-network declarations and all existing checks. In the actual agent, require only internal lo addresses plus local TCP success and controlled host TCP denial, with normal-bridge positive control retained. Docker reference: https://docs.docker.com/reference/compose-file/services/#network_mode. Scope is the executing offline Agent; the separate Harbor verifier lifecycle and existing third-container network-none Oracle are unchanged. No Harbor fork, additional paid trigger, credential, permission expansion, or weaker parity criterion. Prior TCP handshake evidence is not proof of successful application-level egress. Dynamic exact-head validation is pending; no security certification, D1 promotion or merge.

### D1 bounded execution evidence / D2.1 model transport candidate

D1 [Quality job 145981748547](https://github.com/PinkCar520/ocean/actions/runs/47617778954/job/145981748547), PR head d0156b0, passed all four actual Harbor trials (rewards 1,1,0,0) and original Runner parity 4/4, including strict Agent network isolation, workspace evidence and normal cleanup. [Real-model job 145981748936](https://github.com/PinkCar520/ocean/actions/runs/47617778954/job/145981748936) passed 2/2 on checkout dd5d821f13b5df1821858725e4c2cc73a41909d9. These are historical bounded results, not full sandbox certification or independent closure; cancellation and dependency lock outstanding.

D2.1: extract the existing bounded provider handler into a reusable trusted host component (same original Runner execution path), use a fixed HTTP route over Unix domain socket from an isolated Agent-local relay, no arbitrary network destination or inbound authorization forwarding, request/response size limits, fixed upstream HTTPS endpoint, host-only credential, original eight-request/2048-output-token per-task budget and single-completion restriction. Tests exercise actual loopback + local Unix socket with injected deterministic fake upstream, never a paid provider; check fixed upstream, credentials, rejected routes/model/oversize/multiple completions and exhaustion. No product runtime changes. Existing offline CLI packaging includes shared modules. This candidate is not yet connected to Harbor's per-trial bind mount or real-model execution. D2.2 must create a short-lived host-owned socket, mount only the socket endpoint read-only using native Compose and prove strict namespace, endpoint scope, host-side accounting, resource cleanup and no secret in Agent/Verifier before replacing (not duplicating) the existing real-model workflow step. Existing paid workflow/trigger unchanged; normal existing per-commit evaluation policy remains. Do not compare stochastic output hashes or claim capability parity from two samples. No D1 status promotion or new paid evaluation configuration.

### D2.2 actual Harbor transport integration (candidate)

D2.1 head c82ca08: [real-model job 145984878003](https://github.com/PinkCar520/ocean/actions/runs/47618779115/job/145984878003) passed both tasks; [quality job 145984877794](https://github.com/PinkCar520/ocean/actions/runs/47618779115/job/145984877794) passed mandatory unit and original offline baseline stages; full run not complete when checked. D2.2 routes the existing four deterministic Harbor trials through the shared provider in a host-owned Node process rather than a container-local provider. Each Trial gets a private 0700 temporary directory and single socket inode mounted read-only at /run/ocean-model.sock in main; no directory mount, no credential, no host TCP egress. Socket mode 0666 permits the non-root container identity to connect through the mount; host directory access is restricted to its owner, not a defense against host root. Agent requires the socket and has no fallback to its local provider. Harbor v0.28.0 preserves task-authored Compose service networking; native none and all prior security gates stay mandatory. Separate verifier explicitly checks absence of the socket before the independent Oracle. Parent closes provider stdin after Trial.run, requires process exit and socket removal, and compares host-side request/usage evidence with agent report and native baseline. The actual four-trial suite is reused rather than expanded. Three parity regressions reject missing socket transport, host accounting divergence and verifier socket exposure. The mounted endpoint is intentionally an IPC exception to network isolation; socket read-only mount does not make the service read-only, and the server-side route and budget are authoritative. Scope: offline synthetic only; no real credentials, no paid cutover, no additional paid workflow or trigger, no independent acceptance claim. D2.3 requires actual transport PASS before using the existing paid job. Docker Compose reference: https://docs.docker.com/reference/compose-file/services/#volumes; Harbor source: https://github.com/harbor-framework/harbor/blob/v0.28.0/src/harbor/environments/docker/docker.py.

### D2.3 real-model cutover candidate

D2.2 exact head c088879 [Quality job 145986630423](https://github.com/PinkCar520/ocean/actions/runs/47619307242/job/145986630423) passed 4/4 actual socket trials and parity, 4 transport and 10 parity tests, 7 Python tests, independent host accounting and normal cleanup; full Quality and CLI Reliability passed. [Prior native real-model job](https://github.com/PinkCar520/ocean/actions/runs/47619307242/job/145986630490) passed 2/2. Replace the existing paid step, not its trigger, trusted PR/manual gate, permissions, secret name or artifact naming. Prepare pinned Harbor/runtime before injecting secrets; coordinator strips provider configuration from process env before spawning Docker/Harbor, passes it only to host provider subprocess. Model name is nonsecret and validated; fixed HTTPS upstream, request count and token limit unchanged. Agent image no longer includes offline solution module or local provider implementation, verified by preflight; shared execution loads provider dynamically only in native runner, so Harbor has no fallback. Reuse the same socket trial harness, independent Oracle, strict isolation and bounded host accounting. Real mode runs two tasks once, permits varying request/checkpoint counts within budget, and does not compare stochastic solution hashes across executions. Functional failure and infrastructure failure are distinct fixed codes; no raw prompts, keys or provider response artifacts. Existing four deterministic trial parity remains mandatory. GitHub official docs reviewed: https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax and https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets. Exact-head real-model trial execution and new offline validation pending. This is a candidate cutover, not a capability or security certification; D1 cancellation and dependency lock and independent closure remain open.
