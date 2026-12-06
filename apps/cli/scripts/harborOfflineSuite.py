"""Execute four real Harbor trials, preserving failure vs infrastructure distinction."""
import asyncio
import json
import os
import sys
from importlib.metadata import version
from pathlib import Path
from harbor.models.trial.config import TrialConfig
from harbor.trial.trial import Trial


async def main(root: Path):
    if version("harbor") != "0.28.0":
        raise RuntimeError("Wrong Harbor version")
    data = json.loads((root / "input.json").read_text())
    reports = []
    for negative in (False, True):
        for task in ("bug-fix", "feature"):
            name = task + ("-negative" if negative else "-positive")
            config = TrialConfig.model_validate({
                "task": {"path": root / "tasks" / task},
                "trial_name": name, "trials_dir": root / "trials",
                "agent": {"import_path": "harborAdapter:OceanInstalledAgent", "kwargs": {"negative": negative}},
                "environment": {"type": "docker", "delete": True},
                "verifier": {"import_path": "harborVerifier:OceanSeparateVerifier", "kwargs": {"oracle_image": data["imageId"]}},
            })
            trial = await Trial.create(config)
            result = await trial.run()
            if result.exception_info is not None:
                raise RuntimeError(f"{name}: {result.exception_info.exception_type}")
            if result.verifier_environment_mode != "separate" or result.verifier_result is None or result.agent_result is None:
                raise RuntimeError("Missing separate verifier result")
            execution = (result.agent_result.metadata or {}).get("ocean_offline_execution", {})
            oracle = json.loads((trial.paths.verifier_dir / "ocean-oracle.json").read_text())
            expected = 0 if negative else 1
            if not (
                result.verifier_result.rewards == {"reward": expected}
                and oracle["reward"] == expected
                and oracle["code"] == ("ORACLE_ASSERTION_FAILED" if negative else "ORACLE_PASS")
                and oracle["candidateSha256"] == execution.get("candidateSha256")
                and execution.get("entrySha256") == data["entrySha256"]
                and execution.get("taskId") == task
                and execution.get("mode") == ("offline-negative" if negative else "offline")
                and execution.get("requests") == 3
                and execution.get("workspaceEvidence") == {"checkpointCount": 1}
            ):
                raise RuntimeError(f"{name}: parity mismatch")
            reports.append({"task": task, "negative": negative, "reward": expected, "oracle": oracle, "execution": execution})
            print(f"{name}: reward={expected}")
    (root / "harbor-offline-report.json").write_text(json.dumps({**data, "harbor": version("harbor"), "trials": reports}, indent=2))


if __name__ == "__main__":
    asyncio.run(main(Path(sys.argv[1]).resolve()))
