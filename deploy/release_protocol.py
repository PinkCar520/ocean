"""Versioned signed production release protocol shared by publisher and pull client."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

REPOSITORY = "PinkCar520/ocean"
CHANNEL = "production"
TAG = re.compile(r"ocean-prod-([1-9][0-9]{0,11})-([1-9][0-9]{0,5})")
REVISION = re.compile(r"[a-f0-9]{40}")
SHA256 = re.compile(r"[a-f0-9]{64}")
ASSETS = ("ocean-production.json", "ocean-production.sig", "ocean-production.tar.gz")
MAX_ARCHIVE = 32 * 1024 * 1024

class ProtocolError(RuntimeError):
    pass

def require(condition, message):
    if not condition:
        raise ProtocolError(message)

def sha256(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()

def sequence(tag):
    match = TAG.fullmatch(tag) if isinstance(tag, str) else None
    require(match, "invalid production release tag")
    return tuple(map(int, match.groups()))

def descriptor(tag, revision, digest):
    seq, attempt = sequence(tag)
    require(isinstance(revision, str) and REVISION.fullmatch(revision), "invalid revision")
    require(isinstance(digest, str) and SHA256.fullmatch(digest), "invalid bundle digest")
    return {"version": 1, "repository": REPOSITORY, "channel": CHANNEL, "tag": tag,
            "sequence": seq, "attempt": attempt, "revision": revision, "sha256": digest}

def parse_descriptor(raw, expected_tag):
    data = json.loads(raw)
    require(isinstance(data, dict) and set(data) == {"version", "repository", "channel", "tag", "sequence", "attempt", "revision", "sha256"}, "invalid descriptor fields")
    require(type(data["version"]) is int and type(data["sequence"]) is int and type(data["attempt"]) is int, "invalid descriptor numeric fields")
    require(data == descriptor(expected_tag, data["revision"], data["sha256"]), "descriptor does not match trusted channel or release tag")
    return data

def verify_signature(public_key, document, signature):
    result = subprocess.run(["openssl", "dgst", "-sha256", "-verify", str(public_key),
                             "-signature", str(signature), str(document)], capture_output=True, timeout=15,
                            env={k: v for k, v in os.environ.items() if k != "OCEAN_RELEASE_API_TOKEN"})
    require(result.returncode == 0, "production release signature rejected")

def verify_bundle(document, signature, bundle, public_key, expected_tag):
    require(Path(document).stat().st_size <= 8192 and Path(signature).stat().st_size <= 8192, "oversized release metadata")
    verify_signature(public_key, document, signature)
    data = parse_descriptor(Path(document).read_bytes(), expected_tag)
    require(0 < Path(bundle).stat().st_size <= MAX_ARCHIVE, "invalid archive size")
    require(sha256(bundle) == data["sha256"], "production bundle digest mismatch")
    return data

def select_release(releases):
    require(isinstance(releases, list), "invalid GitHub releases response")
    candidates = []
    for release in releases:
        require(isinstance(release, dict), "invalid release record")
        if release.get("draft") or release.get("prerelease"):
            continue
        tag = release.get("tag_name")
        if isinstance(tag, str) and TAG.fullmatch(tag):
            candidates.append((sequence(tag), release))
    if not candidates:
        return None
    candidates.sort(key=lambda item: item[0], reverse=True)
    require(len(candidates) == 1 or candidates[0][0] != candidates[1][0], "duplicate production sequence")
    chosen = candidates[0][1]
    assets = chosen.get("assets")
    require(isinstance(assets, list) and all(isinstance(asset, dict) for asset in assets),
            "production release assets incomplete")
    ids = {}
    for name in ASSETS:
        matches = [asset for asset in assets if asset.get("name") == name]
        require(len(matches) == 1, "production release assets incomplete or duplicate")
        asset = matches[0]
        asset_id = asset.get("id")
        require(type(asset_id) is int and 0 < asset_id < 2**63 and asset_id not in ids.values(),
                "invalid or duplicate production asset ID")
        require(asset.get("state") == "uploaded", "production release asset not uploaded")
        ids[name] = asset_id
    # Never consume URLs supplied by the API response.
    return chosen["tag_name"], ids
