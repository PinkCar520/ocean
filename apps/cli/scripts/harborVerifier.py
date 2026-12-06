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


def snapshot(root: Path, source: Path) -> bytes:
    relative = source.relative_to(root)
    if not relative.parts or any(p in (".", "..") for p in relative.parts):
        raise RuntimeError("Invalid artifact path")
    directory = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        for part in relative.parts[:-1]:
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
            os.close(directory)
            directory = child
        fd = os.open(relative.parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or not 0 < info.st_size <= 65536:
                raise RuntimeError("Invalid candidate artifact")
            data = stream.read(65537)
            after = os.fstat(stream.fileno())
            if len(data) != info.st_size or (info.st_size, info.st_mtime_ns, info.st_ctime_ns) != (after.st_size, after.st_mtime_ns, after.st_ctime_ns):
                raise RuntimeError("Candidate changed during snapshot")
            return data
    finally:
        os.close(directory)


def write_evidence(trial_dir: Path, evidence: dict) -> None:
    # Store outside the Agent/Verifier bind-mounted log directories.
    fd = os.open(trial_dir / "ocean-oracle.json", os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w") as stream:
        json.dump(evidence, stream)


class OceanSeparateVerifier(BaseVerifier):
    def __init__(self, *, oracle_image, **kwargs):
        super().__init__(**kwargs)
        if not re.fullmatch(r"sha256:[a-f0-9]{64}", oracle_image):
            raise ValueError("Oracle image must be resolved by ID")
        self.oracle_image = oracle_image

    async def verify(self) -> VerifierResult:
        if self.task.short_name not in ("bug-fix", "feature"):
            raise RuntimeError("Unexpected task")
        # The separate verifier must not inherit the Agent's model socket.
        probe = await self.environment.exec(command="test ! -e /run/ocean-model.sock && test ! -L /run/ocean-model.sock", timeout_sec=10)
        if probe.return_code != 0:
            raise RuntimeError("Verifier model socket isolation failed")
        source = self.trial_paths.host_artifact_path("main", SOURCE)
        data = snapshot(self.trial_paths.artifacts_dir, source)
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
        evidence = {**result, "candidateSha256": hashlib.sha256(data).hexdigest(), "modelSocketAbsent": True}
        write_evidence(self.trial_paths.trial_dir, evidence)
        return VerifierResult(rewards={"reward": result["reward"]})
