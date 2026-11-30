#!/usr/bin/env python3
"""Outbound-only production deployment poller; root-owned, installed separately."""
import fcntl
import json
import os
from pathlib import Path
import subprocess
import random
import re
import time
import sys
import tempfile
from datetime import datetime, timezone
from release_protocol import ASSETS, MAX_ARCHIVE, REPOSITORY, REVISION, ProtocolError, require, sequence, select_release, verify_bundle

from deployment_outbox import record, recover_when_idle

ROOT = Path("/opt/ocean")
REPO_API = "https://api.github.com/repos/" + REPOSITORY
API = REPO_API + "/releases"
ASSET_API = API + "/assets/"
DOWNLOAD_ATTEMPTS = 3
TRANSIENT_CURL = {5, 6, 7, 18, 28, 35, 52, 55, 56, 92}
TRANSIENT_HTTP = {408, 429, 500, 502, 503, 504}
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

def download(url, target, limit, *, stage, binary=False):
    # Three bounded attempts, each at most 30 seconds of curl execution.
    # Disable curlrc; never print stderr or redirect URLs (which may contain tokens).
    args = ["curl", "-q", "--fail", "--silent", "--show-error", "--location",
            "--max-redirs", "5", "--proto", "=https", "--proto-redir", "=https",
            "--connect-timeout", "10", "--max-time", "30", "--max-filesize", str(limit),
            "--output", str(target), "--write-out", "%{http_code}",
            "--user-agent", "Ocean-Production-Controller",
            "--header", "Accept: " + ("application/octet-stream" if binary else "application/vnd.github+json"), url]
    # Optional short-lived acceptance credential. Pass via stdin, never argv,
    # inherited curl environment, configuration files or diagnostic output.
    token = os.environ.get("OCEAN_RELEASE_API_TOKEN", "")
    auth = {}
    if token:
        # RFC 6750 section 2.1 b64token: opaque, variable length, optional
        # trailing padding. Never assume a particular GitHub token encoding.
        require(re.fullmatch(r"[A-Za-z0-9._~+/-]+=*", token), "invalid release API token")
        require(url.startswith(REPO_API + "/"), "authenticated request outside repository API")
        # curl strips Authorization when following a redirect to another origin;
        # do not use --location-trusted.
        args[-1:-1] = ["--header", "@-"]
        auth["input"] = ("Authorization: Bearer " + token + "\n").encode("ascii")
    for attempt in range(1, DOWNLOAD_ATTEMPTS + 1):
        target.unlink(missing_ok=True)
        try:
            result = subprocess.run(args, env=ENV, capture_output=True, timeout=32, **auth)
            code = result.returncode
            raw_status = result.stdout
            http = int(raw_status) if len(raw_status) == 3 and raw_status.isdigit() else 0
        except subprocess.TimeoutExpired:
            code, http = 28, 0
        if code == 0 and http == 200 and target.is_file() and 0 < target.stat().st_size <= limit:
            return
        target.unlink(missing_ok=True)
        message = f"release download failed: stage={stage} http={http:03d} curl={code} attempt={attempt}/{DOWNLOAD_ATTEMPTS}"
        transient = (code in TRANSIENT_CURL or (code == 22 and http in TRANSIENT_HTTP))
        if not transient or attempt == DOWNLOAD_ATTEMPTS:
            raise ProtocolError(message)
        print(message + "; retrying", file=sys.stderr, flush=True)
        time.sleep(2 ** (attempt - 1) + random.uniform(0, 0.5))

def discover(directory):
    # Only inspect the most recent 100 releases. No fallback to older releases when
    # the highest visible production release is incomplete or fails signature verification.
    path = directory / "releases.json"
    download(API + "?per_page=100", path, 4 * 1024 * 1024, stage="release-list")
    return select_release(json.loads(path.read_text()))

def download_assets(directory, asset_ids):
    for name, limit in zip(ASSETS, (8192, 8192, MAX_ARCHIVE)):
        download(ASSET_API + str(asset_ids[name]), directory / name, limit,
                 stage=name, binary=True)

def verify_forward_revision(directory, previous, candidate):
    require(isinstance(previous, str) and REVISION.fullmatch(previous), "invalid adopted revision")
    if previous == candidate:
        return
    path = directory / "comparison.json"
    download(REPO_API + "/compare/" + previous + "..." + candidate,
             path, 8 * 1024 * 1024, stage="commit-ancestry")
    result = json.loads(path.read_text())
    require(result.get("status") == "ahead" and result.get("merge_base_commit", {}).get("sha") == previous,
            "candidate is not a descendant of the adopted revision")

def status(phase, tag=None, revision=None):
    data = {"status": phase, "tag": tag, "revision": revision,
            "updated_at": datetime.now(timezone.utc).isoformat()}
    atomic_json(ROOT / "config/deployment-status.json", data)
    try:
        record(ROOT / "config", data)
    except Exception as error:
        # Reporting is best effort locally and never invokes GitHub here.
        print("Deployment outbox write failed: " + type(error).__name__, file=sys.stderr, flush=True)
    print(json.dumps(data), flush=True)

def check_sequence(tag, last):
    return sequence(tag) > last

def poll(check_only=False):
    config = ROOT / "config"
    if not check_only:
        try:
            recover_when_idle(config, poll_locked=True)
        except Exception as error:
            print("Deployment outbox recovery failed: " + type(error).__name__, file=sys.stderr, flush=True)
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
        selected = discover(directory)
        if selected is None:
            print("No published production release", flush=True)
            return
        tag, asset_ids = selected
        if not check_sequence(tag, last):
            print("No new production release", flush=True)
            return
        download_assets(directory, asset_ids)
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
