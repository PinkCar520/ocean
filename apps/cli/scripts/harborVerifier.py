"""Host-trusted Harbor verifier; never execute candidate code on the host."""
import asyncio
import hashlib
import json
import os
import re
import stat
import tempfile
from pathlib import Path
from harbor.verifier.base import BaseVerifier
from harbor.models.verifier.result import VerifierResult

SCRIPT = Path(__file__).with_name("agentEvalHarborOracle.mjs")
SOURCE = "/app/solution.cjs"


def snapshot(source: Path) -> bytes:
    # Refuse symlinks, nonregular files, hardlinks and oversized inputs.
    fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > 65536:
            raise RuntimeError("Invalid candidate artifact")
        data = stream.read(65537)
        if not data or len(data) > 65536:
            raise RuntimeError("Invalid candidate size")
        return data


class OceanSeparateVerifier(BaseVerifier):
    def __init__(self, *, oracle_image, **kwargs):
        super().__init__(**kwargs)
        if not re.fullmatch(r"sha256:[a-f0-9]{64}", oracle_image):
            raise ValueError("Oracle image must be resolved by ID")
        self.oracle_image = oracle_image

    async def verify(self) -> VerifierResult:
        if self.task.short_name not in ("bug-fix", "feature"):
            raise RuntimeError("Unexpected task")
        source = self.trial_paths.host_artifact_path("main", SOURCE)
        root = self.trial_paths.artifacts_dir.resolve()
        if not source.parent.resolve().is_relative_to(root):
            raise RuntimeError("Invalid artifact location")
        data = snapshot(source)
        with tempfile.TemporaryDirectory(prefix="ocean-harbor-oracle-") as temp:
            candidate = Path(temp) / "solution.cjs"
            candidate.write_bytes(data)
            env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "LANG": "C.UTF-8"}
            proc = await asyncio.create_subprocess_exec(
                "node", str(SCRIPT), self.task.short_name, str(candidate), self.oracle_image,
                env=env, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
            )
            try:
                output, _ = await asyncio.wait_for(proc.communicate(), 45)
            finally:
                if proc.returncode is None:
                    proc.kill()
                    await proc.wait()
            if len(output) > 4096:
                raise RuntimeError("Invalid Oracle output")
            result = json.loads(output)
            if (proc.returncode, result) not in (
                (0, {"reward": 1, "code": "ORACLE_PASS"}),
                (1, {"reward": 0, "code": "ORACLE_ASSERTION_FAILED"}),
            ):
                raise RuntimeError("Oracle infrastructure failure")
        evidence = {**result, "candidateSha256": hashlib.sha256(data).hexdigest()}
        (self.trial_paths.verifier_dir / "ocean-oracle.json").write_text(json.dumps(evidence))
        return VerifierResult(rewards={"reward": result["reward"]})
