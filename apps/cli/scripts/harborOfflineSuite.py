"""Execute four real Harbor trials, preserving failure vs infrastructure distinction."""
import asyncio
import json
import ipaddress
import uuid
import sys
import os
import shutil
import tempfile
from contextlib import asynccontextmanager
from importlib.metadata import version
from pathlib import Path
from harbor.models.trial.config import TrialConfig
from harbor.trial.trial import Trial


async def docker(*args):
    proc = await asyncio.create_subprocess_exec("docker", *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
    try:
        out, _ = await asyncio.wait_for(proc.communicate(), 30)
    finally:
        if proc.returncode is None:
            proc.kill()
            await proc.wait()
    if proc.returncode != 0:
        raise RuntimeError("Docker preflight/cleanup failed")
    return out.decode().strip()


async def resources():
    return set((await docker("ps", "-aq")).splitlines()), set((await docker("network", "ls", "--format", "{{.ID}}")).splitlines())


async def main(root: Path):
    if version("harbor") != "0.28.0":
        raise RuntimeError("Wrong Harbor version")
    data = json.loads((root / "input.json").read_text())
    reports = []
    # Verify packaged dependencies/startup independently of Harbor orchestration.
    await docker("run", "--rm", "--network", "none", "--user", "node", data["image"], "node", "/opt/ocean/apps/cli/dist/index.js", "--version")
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
        await docker("run", "--rm", "--network", "bridge", data["imageId"], "node", "-e", control, host, str(port))
        if await resources() != baseline:
            raise RuntimeError("Positive control cleanup failed")
        await run_trials(root, data, reports, host, port, baseline)
    finally:
        server.close()
        await server.wait_closed()
        if await resources() != baseline:
            raise RuntimeError("Trial resource cleanup incomplete")
    (root / "harbor-offline-report.json").write_text(json.dumps({**data, "harbor": version("harbor"), "controlledEgressPositive": True, "cleanupVerified": True, "trials": reports}, indent=2))


@asynccontextmanager
async def model_socket(task, negative):
    # Private host directory; only the single socket inode is mounted in main.
    with tempfile.TemporaryDirectory(prefix="oe-") as directory:
        path = Path(directory) / "model.sock"
        mode = "--offline-negative" if negative else "--offline"
        proc = await asyncio.create_subprocess_exec(
            "node", str(Path(__file__).with_name("agentEvalHarborHost.mjs")), str(path), task, mode,
            env={"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "LANG": "C.UTF-8"},
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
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


async def run_trials(root, data, reports, host, port, baseline):
    for negative in (False, True):
        for task in ("bug-fix", "feature"):
            name = "ocean-" + uuid.uuid4().hex[:10] + "-" + task + ("-negative" if negative else "-positive")
            async with model_socket(task, negative) as (socket, accounting):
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
                    "agent": {"import_path": "harborAdapter:OceanInstalledAgent", "kwargs": {"negative": negative, "probe_host": host, "probe_port": port}},
                    "environment": {"type": "docker", "delete": True},
                    "verifier": {"import_path": "harborVerifier:OceanSeparateVerifier", "kwargs": {"oracle_image": data["imageId"]}},
                })
                trial = await Trial.create(config)
                print(f"{task} {'negative' if negative else 'positive'}: trial started", flush=True)
                result = await trial.run()
            if await resources() != baseline:
                raise RuntimeError("Trial container/network cleanup incomplete")
            if result.exception_info is not None:
                raise RuntimeError(f"{name}: {result.exception_info.exception_type}")
            if result.verifier_environment_mode != "separate" or result.verifier_result is None or result.agent_result is None:
                raise RuntimeError("Missing separate verifier result")
            execution = (result.agent_result.metadata or {}).get("ocean_offline_execution", {})
            security = (result.agent_result.metadata or {}).get("ocean_security", {})
            oracle = json.loads((trial.paths.trial_dir / "ocean-oracle.json").read_text())
            expected = 0 if negative else 1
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


if __name__ == "__main__":
    asyncio.run(main(Path(sys.argv[1]).resolve()))
