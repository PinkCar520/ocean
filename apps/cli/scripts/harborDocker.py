"""Trusted host process and per-invocation Docker ownership."""
import asyncio
import os
import re
import signal
import uuid
from contextlib import asynccontextmanager


async def run_process(*args, timeout, env=None):
    proc = await asyncio.create_subprocess_exec(
        *args, env=env, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL, start_new_session=True,
    )
    try:
        out, _ = await asyncio.wait_for(proc.communicate(), timeout)
        return proc.returncode, out
    finally:
        if proc.returncode is None:
            # Stop the entire owned process group (including the Docker CLI
            # spawned by the Oracle), not just its immediate Node process.
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            await proc.wait()


async def docker(*args):
    code, out = await run_process("docker", *args, timeout=30)
    if code:
        raise RuntimeError("Docker preflight/cleanup failed")
    return out.decode().strip()


def container_name():
    return "ocean-eval-" + uuid.uuid4().hex


async def owned_running(name):
    if not re.fullmatch(r"ocean-eval-[a-f0-9]{32}", name):
        raise ValueError("Invalid owned container name")
    return bool(await docker("ps", "-q", "--filter", "name=^/" + name + "$"))


@asynccontextmanager
async def owned_container(name):
    if not re.fullmatch(r"ocean-eval-[a-f0-9]{32}", name):
        raise ValueError("Invalid owned container name")
    lookup = ("ps", "-aq", "--filter", "name=^/" + name + "$")
    if await docker(*lookup):
        raise RuntimeError("Owned container name already exists")
    try:
        yield name
    finally:
        # Docker --rm is not a guarantee after its client is killed.
        # Remove only the name allocated by this invocation, then verify.
        await run_process("docker", "rm", "-f", name, timeout=10)
        if await docker(*lookup):
            raise RuntimeError("Owned container cleanup incomplete")


async def docker_run(*args):
    async with owned_container(container_name()) as name:
        return await docker("run", "--rm", "--name", name, *args)
