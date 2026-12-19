"""Single Harbor harness: deterministic, real-model and cancellation evidence."""
import asyncio
import json
import ipaddress
import uuid
import sys
import os
import shutil
import subprocess
import tempfile
import re
from urllib.parse import urlsplit
from contextlib import asynccontextmanager
from importlib.metadata import version
from pathlib import Path
from harborRealEvidence import RealJournal, atomic_report, supervise_real
from harborDocker import docker, docker_run, container_name, owned_running


async def resources():
    return set((await docker("ps", "-aq")).splitlines()), set((await docker("network", "ls", "--format", "{{.ID}}")).splitlines())


async def main(root: Path, real_config=None, journal=None):
    if version("harbor") != "0.28.0":
        raise RuntimeError("Wrong Harbor version")
    data = json.loads((root / "input.json").read_text())
    reports = []
    cancellation = None
    verifier_cancellation = None
    oracle_attribution = None
    # Verify packaged dependencies/startup independently of Harbor orchestration.
    await docker_run("--network", "none", "--user", "node", data["image"], "node", "/opt/ocean/apps/cli/dist/index.js", "--version")
    print("Packaged CLI startup: PASS", flush=True)
    bridge = json.loads(await docker("network", "inspect", "bridge"))[0]
    host = next(c["Gateway"] for c in bridge["IPAM"]["Config"] if c.get("Gateway") and ":" not in c["Gateway"])
    if not isinstance(ipaddress.ip_address(host), ipaddress.IPv4Address):
        raise RuntimeError("IPv4 controlled endpoint required")

    async def handle(reader, writer):
        writer.close()
        await writer.wait_closed()

    baseline = await resources()
    server = await asyncio.start_server(handle, host, 0)
    port = server.sockets[0].getsockname()[1]
    # Test reachability from a normal container, then deny it in the Agent.
    control = "const s=require('node:net').connect(+process.argv[2],process.argv[1]);s.on('connect',()=>{s.destroy();process.exit(0)});s.on('error',()=>process.exit(1));s.setTimeout(3000,()=>process.exit(1))"
    try:
        await docker_run("--network", "bridge", data["imageId"], "node", "-e", control, host, str(port))
        if await resources() != baseline:
            raise RuntimeError("Positive control cleanup failed")
        await run_trials(root, data, reports, host, port, baseline, real_config, journal)
        if real_config is None:
            cancellation = await cancellation_probe(root, data, host, port, baseline)
            verifier_cancellation = await cancellation_probe(root, data, host, port, baseline, verifier_phase=True)
            oracle_attribution = await oracle_attribution_probe(root, data, baseline)
    finally:
        server.close()
        await server.wait_closed()
        if await resources() != baseline:
            raise RuntimeError("Trial resource cleanup incomplete")
    report = {**data, "harbor": version("harbor"), "controlledEgressPositive": True, "cleanupVerified": True, "trials": reports}
    if real_config is not None:
        report.update({"mode": "real", "usageKind": "actual", "model": real_config["OCEAN_EVAL_MODEL"], "total": 2, "passed": sum(r["passed"] for r in reports), "results": reports})
        journal.finish(report)
        return 0 if len(reports) == 2 and report["passed"] == 2 else 1
    report["cancellation"] = cancellation
    report["verifierCancellation"] = verifier_cancellation
    report["oracleAttribution"] = oracle_attribution
    (root / "harbor-offline-report.json").write_text(json.dumps(report, indent=2))
    return 0


@asynccontextmanager
async def model_socket(task, negative, real_config=None, *, hold_first=False):
    if hold_first and (negative or real_config is not None):
        raise ValueError("Cancellation probe is offline-positive only")
    # Private host directory; only the single socket inode is mounted in main.
    with tempfile.TemporaryDirectory(prefix="oe-") as directory:
        path = Path(directory) / "model.sock"
        mode = "real" if real_config is not None else ("--offline-negative" if negative else "--offline")
        proc = await asyncio.create_subprocess_exec(
            "node", str(Path(__file__).with_name("agentEvalHarborHost.mjs")), str(path), task, mode, *(["--hold-first-fixture"] if hold_first else []),
            env={"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "LANG": "C.UTF-8", **(real_config or {})},
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
            start_new_session=True,
        )
        evidence = {}
        try:
            if await asyncio.wait_for(proc.stdout.readline(), 10) != b"READY\n" or not path.is_socket():
                raise RuntimeError("Host model socket startup failed")
            yield path, evidence
        finally:
            # Close the lifetime pipe, collect only bounded numeric evidence.
            if proc.stdin is not None:
                proc.stdin.close()
            try:
                output = await asyncio.wait_for(proc.stdout.readline(), 10)
                await asyncio.wait_for(proc.wait(), 5)
                if proc.returncode != 0 or len(output) > 4096 or path.exists():
                    raise RuntimeError("Host model socket cleanup failed")
                evidence.update(json.loads(output))
            finally:
                if proc.returncode is None:
                    proc.kill()
                    await proc.wait()


async def create_trial(root, data, task, name, socket, host, port, negative=False, real_config=None, *, oracle_name=None, hold_oracle=False):
    from harbor.models.trial.config import TrialConfig
    from harbor.trial.trial import Trial
    real = real_config is not None
    if hold_oracle and (negative or real or oracle_name is None):
        raise ValueError("Oracle hold is offline-positive only")
    task_path = root / "relay-tasks" / name / task
    shutil.copytree(root / "tasks" / task, task_path)
    # JSON is valid YAML. Preserve native network isolation and mount
    # only the read-only socket; never a directory or Docker socket.
    (task_path / "environment" / "docker-compose.yaml").write_text(json.dumps({
        "services": {"main": {"network_mode": "none", "volumes": [{
            "type": "bind", "source": str(socket), "target": "/run/ocean-model.sock",
            "read_only": True, "bind": {"create_host_path": False},
        }]}}
    }))
    config = TrialConfig.model_validate({
        "task": {"path": task_path},
        "trial_name": name, "trials_dir": root / "trials",
        "agent": {"import_path": "harborAdapter:OceanInstalledAgent", "kwargs": {"negative": negative, "probe_host": host, "probe_port": port, **({"real_model": real_config["OCEAN_EVAL_MODEL"]} if real else {})}},
        "environment": {"type": "docker", "delete": True},
        "verifier": {"import_path": "harborVerifier:OceanSeparateVerifier", "kwargs": {"oracle_image": data["imageId"], "oracle_name": oracle_name, "hold_oracle": hold_oracle}},
    })
    trial = await Trial.create(config)
    return trial


async def cancellation_probe(root, data, host, port, baseline, *, verifier_phase=False):
    # Use exactly the same adapter, task, network namespace, CLI and host model
    # as a normal trial. The first valid fixture request is held, not graded.
    task = "bug-fix"
    name = "ocean-" + uuid.uuid4().hex[:10] + "-cancel"
    oracle_name = container_name() if verifier_phase else None
    async with model_socket(task, False, hold_first=not verifier_phase) as (socket, accounting):
        trial = await create_trial(root, data, task, name, socket, host, port, oracle_name=oracle_name, hold_oracle=verifier_phase)
        running = asyncio.create_task(trial.run())
        marker = socket.parent / "first-request"
        try:
            async def wait_for_request():
                while not (await owned_running(oracle_name) if verifier_phase else marker.is_file()):
                    if running.done():
                        raise RuntimeError("Trial ended before cancellation point")
                    await asyncio.sleep(0.1)
            await asyncio.wait_for(wait_for_request(), 120)
            if (not verifier_phase and marker.read_text() != "1") or running.done():
                raise RuntimeError("No active first model request")
            live_containers, _ = await resources()
            if not live_containers - baseline[0]:
                raise RuntimeError("Cancellation did not observe active container")
            running.cancel()
            # wait() does not repeatedly inject cancellation during Harbor cleanup.
            done, _ = await asyncio.wait({running}, timeout=60)
            if not done:
                raise RuntimeError("Trial cancellation cleanup timed out")
            try:
                running.result()
            except asyncio.CancelledError:
                pass
            else:
                raise RuntimeError("Cancelled trial returned normally")
            result = json.loads(trial.paths.result_path.read_text())
            if (
                (result.get("exception_info") or {}).get("exception_type") != "CancelledError"
                or result.get("verifier_result") is not None
                or result.get("reward_valid") is not False
                or not result.get("finished_at")
                or (trial.paths.trial_dir / "ocean-oracle.json").exists()
            ):
                raise RuntimeError("Cancelled trial incorrectly graded or missing result")
        finally:
            if not running.done():
                running.cancel()
                await asyncio.gather(running, return_exceptions=True)
    if socket.exists() or socket.parent.exists() or await resources() != baseline:
        raise RuntimeError("Cancelled trial leaked resources")
    if (
        accounting.get("requests") != (3 if verifier_phase else 1)
        or accounting.get("inputTokens") != (36 if verifier_phase else 0)
        or accounting.get("outputTokens") != (9 if verifier_phase else 0)
        or accounting.get("provider") != {"acceptedResponses": 3 if verifier_phase else 0, "rejectedResponses": 0, "proxyErrors": 0, "lastRejectedStatus": None}
        or accounting.get("diagnostics")
    ):
        raise RuntimeError("Cancelled request accounting mismatch")
    if verifier_phase:
        print("Harbor verifier cancellation: active Oracle container cancelled; no reward; owned resources cleaned", flush=True)
    else:
        print("Harbor cancellation: active CLI request cancelled; no reward; socket, process, container and network cleanup verified", flush=True)
    return {"task": task, "usageKind": "synthetic", **({"activeOracleObserved": True} if verifier_phase else {"activeRequestObserved": True}),
            "exceptionType": "CancelledError", "rewardValid": False, "oracleAbsent": True,
            "containerNetworkCleanup": True, "hostSocketCleanup": True, "hostAccounting": accounting}



async def oracle_attribution_probe(root, data, baseline):
    from harborVerifier import run_oracle
    unchanged = (root / "tasks" / "bug-fix" / "environment" / "solution.cjs").read_bytes()
    original = await run_oracle("bug-fix", unchanged, data["imageId"])
    thrown = await run_oracle("bug-fix", b"module.exports = () => { throw Error('candidate failure'); }", data["imageId"])
    try:
        await run_oracle("bug-fix", b"module.exports = () => 0;", "sha256:" + "0" * 64)
    except RuntimeError:
        infra = "ORACLE_INFRASTRUCTURE_FAILED"
    else:
        raise RuntimeError("Missing image was incorrectly graded")
    if original != {"reward": 0, "code": "ORACLE_CANDIDATE_UNCHANGED"} or thrown != {"reward": 0, "code": "ORACLE_CANDIDATE_RUNTIME_FAILED"} or await resources() != baseline:
        raise RuntimeError("Oracle attribution regression")
    print("Harbor Oracle attribution: unchanged and runtime failure graded zero; missing image infrastructure failure; cleanup verified", flush=True)
    return {"unchanged": original, "runtime": thrown, "infrastructure": infra, "cleanupVerified": True}


async def run_trials(root, data, reports, host, port, baseline, real_config=None, journal=None):
    from harborVerifier import FUNCTIONAL_CODES
    real = real_config is not None
    for negative in ((False,) if real else (False, True)):
        for task in ("bug-fix", "feature"):
            name = "ocean-" + uuid.uuid4().hex[:10] + "-" + task + ("-negative" if negative else "-positive")
            if journal is not None:
                journal.begin(task)
            accounting = {}
            try:
                async with model_socket(task, negative, real_config) as (socket, accounting):
                    trial = await create_trial(root, data, task, name, socket, host, port, negative, real_config)
                    print(f"{task} {'negative' if negative else 'positive'}: trial started", flush=True)
                    result = await trial.run()
            finally:
                if journal is not None:
                    journal.account(task, accounting)
            if await resources() != baseline:
                raise RuntimeError("Trial container/network cleanup incomplete")
            if real and accounting.get("diagnostics"):
                # Host records only fixed enums and bounded numeric metadata.
                print(f"{task}: provider diagnostics " + json.dumps(accounting["diagnostics"], separators=(",", ":")), flush=True)
            if result.exception_info is not None:
                if real:
                    reports.append({"id": task, "passed": False, "failure": {"code": "HARBOR_TRIAL_FAILED", "classification": "execution_or_infrastructure_unknown"}, "hostAccounting": accounting})
                    journal.complete(reports[-1])
                    summary = {k: accounting.get(k) for k in ("requests", "inputTokens", "outputTokens", "usageComplete")}
                    summary["provider"] = accounting.get("provider")
                    print(f"{task}: FAIL [HARBOR_TRIAL_FAILED] hostAccounting=" + json.dumps(summary, separators=(",", ":")), flush=True)
                    continue
                raise RuntimeError(f"{name}: {result.exception_info.exception_type}")
            if result.verifier_environment_mode != "separate" or result.verifier_result is None or result.agent_result is None:
                raise RuntimeError("Missing separate verifier result")
            execution = (result.agent_result.metadata or {}).get("ocean_real_execution" if real else "ocean_offline_execution", {})
            security = (result.agent_result.metadata or {}).get("ocean_security", {})
            oracle = json.loads((trial.paths.trial_dir / "ocean-oracle.json").read_text())
            expected = 0 if negative else 1
            if real:
                # A zero reward is a valid functional failure, not an infra pass.
                reward = oracle.get("reward")
                valid = (
                    reward in (0, 1)
                    and result.verifier_result.rewards == {"reward": reward}
                    and (oracle.get("code") == "ORACLE_PASS" if reward == 1 else oracle.get("code") in FUNCTIONAL_CODES)
                    and oracle.get("candidateSha256") == execution.get("candidateSha256")
                    and execution.get("entrySha256") == data["entrySha256"]
                    and execution.get("taskId") == task
                    and execution.get("mode") == "real"
                    and execution.get("usageKind") == "actual"
                    and execution.get("model") == real_config["OCEAN_EVAL_MODEL"]
                    and execution.get("executionSucceeded") is True
                    and execution.get("transport") == "unix-socket"
                    and security == {"nonRoot": True, "runtimeReadOnly": True, "oracleAbsent": True, "dockerSocketAbsent": True, "credentialsAbsent": True, "loopbackReachable": True, "egressDenied": True}
                    and oracle.get("modelSocketAbsent") is True
                    and accounting == {k: execution.get(k) for k in ("requests", "inputTokens", "outputTokens", "usageComplete", "provider")}
                    and type(accounting.get("requests")) is int and 1 <= accounting["requests"] <= 16
                    and accounting["provider"] == {"acceptedResponses": accounting["requests"], "rejectedResponses": 0, "proxyErrors": 0, "lastRejectedStatus": None}
                    and accounting["usageComplete"] is True
                    and type(execution.get("workspaceEvidence", {}).get("checkpointCount")) is int
                    and 1 <= execution["workspaceEvidence"]["checkpointCount"] <= 64
                )
                passed = bool(valid and reward == 1)
                code = oracle["code"] if valid else "HARBOR_EVIDENCE_MISMATCH"
                reports.append({"id": task, "passed": passed, **({} if passed else {"failure": {"code": code}}), "reward": reward, "oracle": oracle, "execution": execution, "security": security, "hostAccounting": accounting, "cleanupVerified": True})
                journal.complete(reports[-1])
                print(f"{task}: " + ("PASS" if passed else f"FAIL [{code}]"), flush=True)
                continue
            if not (
                result.verifier_result.rewards == {"reward": expected}
                and oracle["reward"] == expected
                and oracle["code"] == ("ORACLE_ASSERTION_FAILED" if negative else "ORACLE_PASS")
                and oracle["candidateSha256"] == execution.get("candidateSha256")
                and execution.get("entrySha256") == data["entrySha256"]
                and execution.get("taskId") == task
                and execution.get("mode") == ("offline-negative" if negative else "offline")
                and security == {"nonRoot": True, "runtimeReadOnly": True, "oracleAbsent": True, "dockerSocketAbsent": True, "credentialsAbsent": True, "loopbackReachable": True, "egressDenied": True}
                and execution.get("transport") == "unix-socket"
                and execution.get("requests") == 3
                and accounting == {k: execution.get(k) for k in ("requests", "inputTokens", "outputTokens", "usageComplete", "provider")}
                and accounting["requests"] == 3
                and accounting["provider"] == {"acceptedResponses": 3, "rejectedResponses": 0, "proxyErrors": 0, "lastRejectedStatus": None}
                and accounting["usageComplete"] is True
                and oracle.get("modelSocketAbsent") is True
                and execution.get("workspaceEvidence") == {"checkpointCount": 1}
            ):
                raise RuntimeError(f"{name}: parity mismatch")
            reports.append({"task": task, "negative": negative, "reward": expected, "oracle": oracle, "execution": execution, "security": security, "hostAccounting": accounting, "cleanupVerified": True})
            print(f"{name}: reward={expected}, host requests={accounting['requests']}, Unix socket cleanup verified", flush=True)


def configuration_issues(config):
    # Validate before importing Harbor, inspecting images, or starting any
    # subprocess. Report stable codes only; never include supplied values.
    issues = []
    if not config["OCEAN_EVAL_API_KEY"].strip():
        issues.append("MISSING_OCEAN_EVAL_API_KEY")
    model = config["OCEAN_EVAL_MODEL"]
    if not model.strip():
        issues.append("MISSING_OCEAN_EVAL_MODEL")
    elif not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}", model) or model == "ocean-eval-offline-fixture":
        issues.append("INVALID_OCEAN_EVAL_MODEL")
    base_url = config["OCEAN_EVAL_BASE_URL"]
    if not base_url.strip():
        issues.append("MISSING_OCEAN_EVAL_BASE_URL")
    else:
        try:
            base = urlsplit(base_url)
            if base.scheme != "https" or not base.hostname or base.username is not None or base.password is not None or base.query or base.fragment or "?" in base_url or "#" in base_url or any(c.isspace() for c in base_url):
                raise ValueError("Invalid endpoint")
            _ = base.port
        except ValueError:
            issues.append("INVALID_OCEAN_EVAL_BASE_URL")
    return issues


def in_ci(environ=None):
    environ = os.environ if environ is None else environ
    return environ.get("GITHUB_ACTIONS") == "true" or environ.get("CI") == "true"


def peak_pricing_window(environ=None):
    # Single peak decision layer: offPeakGuard.mjs owns the tier logic
    # (via @ocean/core model-pricing). This entry point only consumes its
    # verdict, so no workflow step needs a separate gate. The guard runs
    # with a minimal environment: never the provider credential.
    environ = os.environ if environ is None else environ
    with tempfile.TemporaryDirectory(prefix="ocean-peak-") as directory:
        output = Path(directory) / "github-output"
        env = {"PATH": environ.get("PATH", "/usr/bin:/bin"), "LANG": "C.UTF-8", "GITHUB_OUTPUT": str(output)}
        for key in ("OCEAN_EVAL_ALLOW_PEAK", "OCEAN_MODEL_ROUTING"):
            if key in environ:
                env[key] = environ[key]
        try:
            completed = subprocess.run(
                ["node", str(Path(__file__).with_name("offPeakGuard.mjs")), "--ci-gate"],
                env=env, capture_output=True, text=True, timeout=30,
            )
        except (OSError, subprocess.TimeoutExpired) as error:
            raise RuntimeError("PEAK_GUARD_FAILED") from error
        # Forward the guard notice (a GitHub annotation in CI).
        for line in completed.stdout.splitlines():
            print(line, flush=True)
        verdict = output.read_text().strip() if output.exists() else ""
        if completed.returncode != 0 or verdict not in ("peak=true", "peak=false"):
            raise RuntimeError("PEAK_GUARD_FAILED")
        return verdict == "peak=true"


def real_entry(root, output, real_config, *, environ=None, peak_check=None, run=None):
    # Configuration is validated first so a peak window (or a broken
    # guard) never masks a configuration error. Peak is then decided
    # once, here, before journal, Docker or any paid call. In CI a peak
    # window is a neutral skip (exit 0, skipped report); a local/manual
    # run hard-fails with exit 3 so peak money cannot be spent by
    # accident. The host-side assertOffPeak in agentEvalHarborHost.mjs
    # remains as a backstop if a run crosses into a peak window mid-flight.
    environ = os.environ if environ is None else environ
    issues = configuration_issues(real_config)
    if issues:
        try:
            atomic_report(output, {"mode": "real", "usageKind": "actual", "status": "failed", "stage": "configuration", "issues": issues, "total": 2, "passed": 0, "results": []}, initial=True)
        except FileExistsError:
            print("Real-model evaluation blocked [EXISTING_ATTEMPT_EVIDENCE]", file=sys.stderr)
            return 1
        print("Real-model evaluation blocked at configuration: " + ", ".join(issues), file=sys.stderr)
        return 1
    try:
        peak = (peak_check or (lambda: peak_pricing_window(environ)))()
    except RuntimeError:
        try:
            atomic_report(output, {"mode": "real", "usageKind": "actual", "status": "failed", "stage": "peak_guard", "issues": ["PEAK_GUARD_FAILED"], "total": 2, "passed": 0, "results": []}, initial=True)
        except FileExistsError:
            print("Real-model evaluation blocked [EXISTING_ATTEMPT_EVIDENCE]", file=sys.stderr)
            return 1
        print("Real-model evaluation blocked [PEAK_GUARD_FAILED]: build @ocean/core first.", file=sys.stderr)
        return 1
    if peak:
        if not in_ci(environ):
            print("Real-model evaluation blocked: peak pricing window; real-model tests run off-peak only. "
                  "Set OCEAN_EVAL_ALLOW_PEAK=1 to force.", file=sys.stderr)
            return 3
        try:
            atomic_report(output, {"mode": "real", "usageKind": "actual", "status": "skipped", "stage": "peak_pricing_window", "total": 2, "passed": 0, "results": []}, initial=True)
        except FileExistsError:
            print("Real-model evaluation blocked [EXISTING_ATTEMPT_EVIDENCE]", file=sys.stderr)
            return 1
        return 0
    try:
        journal = RealJournal(output)
    except FileExistsError:
        print("Real-model evaluation blocked [EXISTING_ATTEMPT_EVIDENCE]", file=sys.stderr)
        return 1
    if run is not None:
        return run(journal)
    return asyncio.run(supervise_real(journal, lambda: main(root, real_config, journal)))


if __name__ == "__main__":
    root = Path(sys.argv[1]).resolve()
    if len(sys.argv) == 2:
        sys.exit(asyncio.run(main(root)))
    if len(sys.argv) != 4 or sys.argv[2] != "--real":
        raise SystemExit("Invalid evaluation invocation")
    output = Path(sys.argv[3]).resolve()
    # Strip credentials from the coordinator's environment before starting any
    # Docker, Harbor or verifier subprocess. Only model_socket receives them.
    real_config = {key: os.environ.pop(key, "") for key in ("OCEAN_EVAL_API_KEY", "OCEAN_EVAL_MODEL", "OCEAN_EVAL_BASE_URL")}
    sys.exit(real_entry(root, output, real_config))
