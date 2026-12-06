"""Harbor 0.28.0 adapter for the two existing Ocean offline fixtures only."""
import json
import ipaddress
import re
import shlex
from importlib.metadata import version

from harbor.agents.installed.base import BaseInstalledAgent
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

HARBOR_VERSION = "0.28.0"
RUNNER = "/opt/ocean/apps/cli/scripts/agentEvalHarbor.mjs"
WORKSPACE = "/app"
CLEAN = "env -i PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8"


class OceanInstalledAgent(BaseInstalledAgent):
    """Prebuilt Ocean CLI; never invokes a remote model or assigns a reward."""

    def __init__(self, *args, negative=False, model_name=None, probe_host=None, probe_port=None, **kwargs):
        if version("harbor") != HARBOR_VERSION:
            raise RuntimeError("Unsupported Harbor version")
        if type(negative) is not bool or model_name not in (None, "ocean-eval-offline-fixture"):
            raise ValueError("Ocean offline fixtures only")
        if probe_host is None or not isinstance(ipaddress.ip_address(probe_host), ipaddress.IPv4Address) or type(probe_port) is not int or not 1 <= probe_port <= 65535:
            raise ValueError("Controlled IPv4 egress probe required")
        self.probe_host = probe_host
        self.probe_port = probe_port
        self.negative = negative
        kwargs.pop("skip_model_parsing", None)
        super().__init__(*args, model_name=model_name, skip_model_parsing=True, **kwargs)

    @staticmethod
    def name() -> str:
        return "ocean-offline"

    async def install(self, environment: BaseEnvironment) -> None:
        # The pinned task image must already contain the built CLI and dependencies.
        # Do not use npm, curl, an external model, or any credential during setup.
        await self._check_runtime(environment)

    async def configure(self, environment: BaseEnvironment) -> None:
        # Also enforce the precondition when Harbor uses skip_install.
        await self._check_runtime(environment)

    async def _check_runtime(self, environment: BaseEnvironment) -> None:
        await self.exec_as_agent(
            environment,
            command=f"{CLEAN} node -e 'if(process.versions.node.split(\".\")[0]!==\"24\")process.exit(1)'"
            f" && test -r {RUNNER} && test -r /opt/ocean/apps/cli/dist/index.js"
            f" && test -d {WORKSPACE}",
            cwd=WORKSPACE,
            timeout_sec=15,
        )

    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        security = await self.exec_as_agent(
            environment,
            command=f"node /opt/ocean/apps/cli/scripts/agentEvalHarborSecurity.mjs {shlex.quote(self.probe_host)} {self.probe_port}",
            cwd=WORKSPACE, timeout_sec=15,
        )
        checks = json.loads(security.stdout)
        if checks != {"nonRoot": True, "runtimeReadOnly": True, "oracleAbsent": True, "dockerSocketAbsent": True, "credentialsAbsent": True, "loopbackReachable": True, "egressDenied": True} or not all(value is True for value in checks.values()):
            raise RuntimeError("Isolation probe failed")
        mode = "--offline-negative" if self.negative else "--offline"
        result = await self.exec_as_agent(
            environment,
            command=f"{CLEAN} node {RUNNER} {mode} {shlex.quote(instruction)}",
            cwd=WORKSPACE,
            timeout_sec=195,
        )
        report = json.loads(result.stdout)
        expected_mode = mode[2:]
        if not (
            report.get("schemaVersion") == 1
            and report.get("mode") == expected_mode
            and report.get("executionSucceeded") is True
            and report.get("usageKind") == "synthetic"
            and report.get("taskId") in ("bug-fix", "feature")
            and report.get("requests") == 3
            and report.get("usageComplete") is True
            and report.get("workspaceEvidence") == {"checkpointCount": 1}
            and report.get("provider", {}).get("acceptedResponses") == 3
            and report.get("provider", {}).get("proxyErrors") == 0
            and re.fullmatch(r"[0-9a-f]{64}", report.get("entrySha256", ""))
            and re.fullmatch(r"[0-9a-f]{64}", report.get("candidateSha256", ""))
            and "reward" not in report
            and "passed" not in report
        ):
            raise RuntimeError("Invalid Ocean execution evidence")
        # Keep synthetic usage outside Harbor's actual token/cost accounting.
        context.metadata = {**(context.metadata or {}), "ocean_offline_execution": report, "ocean_security": checks}
