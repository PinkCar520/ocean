"""Contract tests against the actual pinned Harbor package (no Docker or paid model)."""
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import AsyncMock

from harbor.models.agent.context import AgentContext
from harborAdapter import OceanInstalledAgent


SECURITY = {"nonRoot": True, "runtimeReadOnly": True, "oracleAbsent": True, "dockerSocketAbsent": True, "credentialsAbsent": True, "loopbackReachable": True, "egressDenied": True}
PROBE = {"probe_host": "172.17.0.1", "probe_port": 12345}


def evidence(mode="offline"):
    return {
        "schemaVersion": 1, "taskId": "bug-fix", "mode": mode,
        "executionSucceeded": True, "usageKind": "synthetic", "transport": "unix-socket",
        "entrySha256": "a" * 64, "candidateSha256": "b" * 64, "requests": 3, "usageComplete": True,
        "workspaceEvidence": {"checkpointCount": 1},
        "provider": {"acceptedResponses": 3, "proxyErrors": 0},
    }


class AdapterTests(unittest.IsolatedAsyncioTestCase):
    async def test_execution_is_not_reward(self):
        with TemporaryDirectory() as root:
            for negative in (False, True):
                mode = "offline-negative" if negative else "offline"
                agent = OceanInstalledAgent(logs_dir=Path(root), negative=negative, **PROBE)
                agent.exec_as_agent = AsyncMock(side_effect=[SimpleNamespace(stdout=json.dumps(SECURITY)), SimpleNamespace(stdout=json.dumps(evidence(mode)))])
                context = AgentContext()
                await agent.run("test 'quoted' instruction", object(), context)
                self.assertEqual(context.metadata["ocean_offline_execution"]["mode"], mode)
                self.assertEqual(context.metadata["ocean_security"], SECURITY)
                self.assertIsNone(context.cost_usd)
                self.assertIsNone(context.n_input_tokens)
                call = agent.exec_as_agent.call_args.kwargs
                self.assertIn("env -i ", call["command"])
                self.assertIn("--" + mode, call["command"])
                self.assertEqual(call["cwd"], "/app")

    async def test_invalid_evidence_fails(self):
        with TemporaryDirectory() as root:
            agent = OceanInstalledAgent(logs_dir=Path(root), **PROBE)
            agent.exec_as_agent = AsyncMock(side_effect=[SimpleNamespace(stdout=json.dumps(SECURITY)), SimpleNamespace(stdout=json.dumps({**evidence(), "reward": 1}))])
            context = AgentContext()
            with self.assertRaises(RuntimeError):
                await agent.run("fixture", object(), context)
            self.assertIsNone(context.metadata)

    async def test_failed_security_stops_execution(self):
        with TemporaryDirectory() as root:
            agent = OceanInstalledAgent(logs_dir=Path(root), **PROBE)
            agent.exec_as_agent = AsyncMock(return_value=SimpleNamespace(stdout=json.dumps({**SECURITY, "egressDenied": False})))
            context = AgentContext()
            with self.assertRaises(RuntimeError):
                await agent.run("fixture", object(), context)
            self.assertEqual(agent.exec_as_agent.await_count, 1)
            self.assertIsNone(context.metadata)

    async def test_failure_diagnostic_excludes_raw_output(self):
        with TemporaryDirectory() as root:
            agent = OceanInstalledAgent(logs_dir=Path(root), **PROBE)
            agent.exec_as_agent = AsyncMock(side_effect=RuntimeError("sensitive raw text OCEAN_HARBOR_SECURITY:egress"))
            with self.assertRaisesRegex(RuntimeError, "^OCEAN_HARBOR_SECURITY:egress$"):
                await agent.run("fixture", object(), AgentContext())

    async def test_real_mode_only_passes_nonsecret_model_identity(self):
        with TemporaryDirectory() as root:
            agent = OceanInstalledAgent(logs_dir=Path(root), real_model="qwen4-max", **PROBE)
            actual = {**evidence("real"), "usageKind": "actual", "model": "qwen4-max", "requests": 5, "workspaceEvidence": {"checkpointCount": 2}, "provider": {"acceptedResponses": 5, "rejectedResponses": 0, "proxyErrors": 0}}
            agent.exec_as_agent = AsyncMock(side_effect=[SimpleNamespace(stdout=json.dumps(SECURITY)), SimpleNamespace(stdout=json.dumps(actual))])
            context = AgentContext()
            await agent.run("fixture", object(), context)
            self.assertEqual(context.metadata["ocean_real_execution"], actual)
            self.assertIn("--real fixture qwen4-max", agent.exec_as_agent.call_args.kwargs["command"])
            self.assertIsNone(context.cost_usd)

    def test_refuses_paid_model(self):
        with TemporaryDirectory() as root:
            with self.assertRaises(ValueError):
                OceanInstalledAgent(logs_dir=Path(root), model_name="paid-model")


if __name__ == "__main__":
    unittest.main()
