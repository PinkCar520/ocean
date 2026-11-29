#!/usr/bin/env python3
"""Outbound-only production deployment poller; root-owned, installed separately."""
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from release_protocol import ASSETS, MAX_ARCHIVE, REPOSITORY, REVISION, ProtocolError, require, sequence, select_release, verify_bundle

ROOT = Path("/opt/ocean")
API = "https://api.github.com/repos/" + REPOSITORY + "/releases"
DOWNLOAD = "https://github.com/" + REPOSITORY + "/releases/download/"
ENV = {"PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "HOME": "/root"}

def atomic_json(path, data):
    fd, name = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "w") as stream:
            json.dump(data, stream)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)

def download(url, target, limit):
    result = subprocess.run(["curl", "--fail", "--silent", "--show-error", "--location",
        "--proto", "=https", "--proto-redir", "=https", "--connect-timeout", "15",
        "--max-time", "180", "--max-filesize", str(limit), "--output", str(target),
        "--user-agent", "Ocean-Production-Controller", url], env=ENV, capture_output=True, timeout=190)
    require(result.returncode == 0 and 0 < target.stat().st_size <= limit, "release download failed")

def discover(directory):
    # Only inspect the most recent 100 releases. No fallback to older releases when
    # the highest visible production release is incomplete or fails signature verification.
    path = directory / "releases.json"
    download(API + "?per_page=100", path, 4 * 1024 * 1024)
    return select_release(json.loads(path.read_text()))

def verify_forward_revision(directory, previous, candidate):
    require(isinstance(previous, str) and REVISION.fullmatch(previous), "invalid adopted revision")
    if previous == candidate:
        return
    path = directory / "comparison.json"
    download("https://api.github.com/repos/" + REPOSITORY + "/compare/" + previous + "..." + candidate,
             path, 8 * 1024 * 1024)
    result = json.loads(path.read_text())
    require(result.get("status") == "ahead" and result.get("merge_base_commit", {}).get("sha") == previous,
            "candidate is not a descendant of the adopted revision")

def status(phase, tag=None, revision=None):
    data = {"status": phase, "tag": tag, "revision": revision,
            "updated_at": datetime.now(timezone.utc).isoformat()}
    atomic_json(ROOT / "config/deployment-status.json", data)
    print(json.dumps(data), flush=True)

def check_sequence(tag, last):
    return sequence(tag) > last

def poll(check_only=False):
    config = ROOT / "config"
    key = config / "release-signing.pub.pem"
    require(key.is_file(), "missing pinned production release signing key")
    require((config / "current-release.json").is_file(), "adopt the existing deployment first")
    require(not (config / "deployment-pending.json").exists(), "operator recovery required")
    ledger = config / "last-attempted-release.json"
    last = (0, 0)
    if ledger.exists():
        last = sequence(json.loads(ledger.read_text())["tag"])
    with tempfile.TemporaryDirectory(dir=config) as tmp:
        directory = Path(tmp)
        tag = discover(directory)
        if tag is None:
            print("No published production release", flush=True)
            return
        if not check_sequence(tag, last):
            print("No new production release", flush=True)
            return
        for name, limit in zip(ASSETS, (8192, 8192, MAX_ARCHIVE)):
            download(DOWNLOAD + tag + "/" + name, directory / name, limit)
        doc = verify_bundle(*(directory / name for name in ASSETS), key, tag)
        revision = doc["revision"]
        previous = json.loads((config / "current-release.json").read_text())["revision"]
        verify_forward_revision(directory, previous, revision)
        # Validate archive contents and manifest binding before advancing the attempt ledger.
        with (directory / ASSETS[2]).open("rb") as stream:
            result = subprocess.run([sys.executable, str(ROOT / "scripts/production-release.py"),
                "--check-bundle", revision], stdin=stream, env=ENV, timeout=60)
        require(result.returncode == 0, "bundle validation rejected")
        if check_only:
            print("Signed production release verified (no deployment): " + tag, flush=True)
            return
        atomic_json(ledger, {"tag": tag, "revision": revision})
        status("deploying", tag, revision)
        try:
            with (directory / ASSETS[2]).open("rb") as stream:
                result = subprocess.run([sys.executable, str(ROOT / "scripts/production-release.py")],
                                        stdin=stream, env=ENV, timeout=3000)
            require(result.returncode == 0, "production deployment failed")
        except Exception:
            status("failed", tag, revision)
            raise
        status("healthy", tag, revision)

def main():
    os.umask(0o077)
    require(os.geteuid() == 0, "production poller requires root")
    require(sys.argv[1:] in ([], ["--check"]), "invalid arguments")
    with (ROOT / "config/poll.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        poll(check_only=sys.argv[1:] == ["--check"])

if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print("Production pull failed: " + (str(error) if isinstance(error, ProtocolError) else type(error).__name__), file=sys.stderr)
        sys.exit(1)
