"""Host-local deployment events. No network, database service or credentials."""
import fcntl
import json
import os
from pathlib import Path
import tempfile

from release_protocol import REVISION, sequence

PHASES = {"deploying": 0, "healthy": 1, "failed": 1, "interrupted": 1}

def atomic_json(path, data):
    fd, name = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "w") as stream:
            json.dump(data, stream, sort_keys=True)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(name, path)
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        if os.path.exists(name):
            os.unlink(name)

def read(path):
    return json.loads(path.read_text())

def directory(config):
    path = config / "deployment-outbox"
    path.mkdir(mode=0o700, exist_ok=True)
    return path

def validate(event):
    tag, revision, phase = event["tag"], event["revision"], event["status"]
    sequence(tag)
    if not isinstance(revision, str) or not REVISION.fullmatch(revision) or phase not in PHASES:
        raise ValueError("invalid deployment event")
    return tag, revision, phase

def record(config, event):
    tag, revision, phase = validate(event)
    path = directory(config) / (tag + "-" + phase + ".json")
    if path.exists():
        prior = read(path)
        if validate(prior) != (tag, revision, phase):
            raise ValueError("deployment event identity conflict")
        return
    # A terminal event cannot be rewritten or contradicted.
    for terminal in ("healthy", "failed", "interrupted"):
        other = path.parent / (tag + "-" + terminal + ".json")
        if other.exists() and terminal != phase and phase != "deploying":
            raise ValueError("conflicting terminal deployment event")
    atomic_json(path, {k: event[k] for k in ("tag", "revision", "status", "updated_at")})

def events(config):
    rows = []
    for path in directory(config).glob("ocean-prod-*.json"):
        event = read(path)
        tag, _, phase = validate(event)
        if path.name != tag + "-" + phase + ".json":
            raise ValueError("unexpected event filename")
        rows.append(event)
    return sorted(rows, key=lambda e: (sequence(e["tag"]), PHASES[e["status"]]))

def recover_latest(config, *, idle=False):
    """Called under poll.lock, with idle only when deploy.lock is also free.
    Recover the narrow crash window after the authoritative status write.
    Never infer success from a revision pointer alone.
    """
    status_path = config / "deployment-status.json"
    if not status_path.exists():
        return
    event = read(status_path)
    tag, revision, phase = validate(event)
    ledger = read(config / "last-attempted-release.json")
    if ledger != {"tag": tag, "revision": revision}:
        # Ledger can advance just before the next status write; the previous
        # status is still authentic local evidence. Only recover already
        # terminal events here; an unmatched start must not be invented.
        if phase == "deploying":
            return
    if phase == "healthy":
        current = read(config / "current-release.json")
        if current["revision"] != revision or (config / "deployment-pending.json").exists():
            return
    record(config, event)
    if phase == "deploying" and idle:
        terminal = dict(event, status="interrupted")
        record(config, terminal)
        # Keep original status evidence; never turn interruption into success.

def recover_when_idle(config, *, poll_locked=False):
    """Nonblocking local recovery only; never hold deployment locks during HTTP."""
    with (config / "poll.lock").open("a") as poll_lock:
        if not poll_locked:
            try:
                fcntl.flock(poll_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return
        with (config / "deploy.lock").open("a") as deploy_lock:
            try:
                fcntl.flock(deploy_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return
            recover_latest(config, idle=True)
