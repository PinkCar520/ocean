#!/usr/bin/env python3
"""Package the exact verified CI checkout; no production secrets in the archive."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
from release_protocol import descriptor, sha256, require, MAX_ARCHIVE

def package(output, signing_key):
    revision = os.environ["GITHUB_SHA"]
    tag = "ocean-prod-" + os.environ["GITHUB_RUN_NUMBER"] + "-" + os.environ["GITHUB_RUN_ATTEMPT"]
    require(os.environ["GITHUB_REPOSITORY"] == "PinkCar520/ocean" and os.environ["GITHUB_REF"] == "refs/heads/main", "not trusted main")
    require(subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip() == revision, "checkout revision mismatch")
    manifest = json.loads(Path("ocean-release.json").read_text())
    require(manifest["revision"] == revision, "manifest revision mismatch")
    archive = output / "ocean-production.tar.gz"
    with tarfile.open(archive, "w:gz") as stream:
        for path in ("ocean-release.json", "docker-compose.prod.yml", "agents/skills"):
            def regular_only(info):
                require(info.isfile() or info.isdir(), "release archive contains unsupported file type")
                return info
            stream.add(path, arcname=path, filter=regular_only)
    require(archive.stat().st_size <= MAX_ARCHIVE, "oversized production bundle")
    document = output / "ocean-production.json"
    document.write_text(json.dumps(descriptor(tag, revision, sha256(archive)), sort_keys=True) + "\n")
    subprocess.run(["openssl", "dgst", "-sha256", "-sign", str(signing_key), "-out",
                    str(output / "ocean-production.sig"), str(document)], check=True, timeout=15)

if __name__ == "__main__":
    package(Path(sys.argv[1]), Path(sys.argv[2]))
