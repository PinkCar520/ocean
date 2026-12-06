"""Install and verify the shared Harbor version lock in a fresh CPython 3.12 venv."""
import hashlib
import importlib.metadata
import platform
import re
import subprocess
import sys
import venv
from pathlib import Path

LOCK = Path(__file__).with_name("harborRequirements.lock")
BOOTSTRAP = {"pip"}


def normalize(name):
    return re.sub(r"[-_.]+", "-", name).lower()


def parse_lock(raw):
    pins = {}
    for line in raw.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        match = re.fullmatch(r"([A-Za-z0-9][A-Za-z0-9_.-]*)==([0-9][A-Za-z0-9.+!_-]*)", line)
        if not match:
            raise ValueError("Only exact version pins are allowed")
        name, version = normalize(match[1]), match[2]
        if name in pins or name in BOOTSTRAP:
            raise ValueError("Duplicate or bootstrap dependency pin")
        pins[name] = version
    if pins.get("harbor") != "0.28.0":
        raise ValueError("Expected Harbor 0.28.0")
    return pins


def verify_versions(pins, installed):
    actual = {}
    for name, version in installed:
        name = normalize(name)
        if name in BOOTSTRAP:
            continue
        if name in actual:
            raise RuntimeError("Duplicate installed distribution: " + name)
        actual[name] = version
    missing = sorted(pins.keys() - actual.keys())
    extra = sorted(actual.keys() - pins.keys())
    mismatched = sorted(name for name in pins.keys() & actual.keys() if pins[name] != actual[name])
    if missing or extra or mismatched:
        raise RuntimeError(f"Harbor dependency lock mismatch: missing={missing}, extra={extra}, version={mismatched}")


def require_platform():
    if sys.implementation.name != "cpython" or sys.version_info[:2] != (3, 12) or sys.platform != "linux" or platform.machine() != "x86_64":
        raise RuntimeError("Harbor lock requires CPython 3.12 on Linux x86_64")


def verify_environment():
    require_platform()
    if sys.prefix == sys.base_prefix:
        raise RuntimeError("Harbor lock requires an isolated virtual environment")
    raw = LOCK.read_bytes()
    pins = parse_lock(raw.decode("utf-8"))
    verify_versions(pins, ((d.metadata["Name"], d.version) for d in importlib.metadata.distributions()))
    print(f"Harbor dependency lock: {len(pins)}/{len(pins)} pinned versions verified; sha256={hashlib.sha256(raw).hexdigest()}", flush=True)


def install(target):
    require_platform()
    parse_lock(LOCK.read_text())
    target = Path(target).resolve()
    # Do not let a prior venv's contents satisfy this lock.
    if target.exists():
        raise RuntimeError("Harbor installation requires a new virtual environment")
    venv.create(target, with_pip=True, system_site_packages=False)
    python = target / "bin" / "python"
    subprocess.run([str(python), "-I", "-m", "pip", "--disable-pip-version-check",
                    "--require-virtualenv", "install", "--only-binary=:all:", "--no-deps",
                    "-r", str(LOCK)], check=True)
    subprocess.run([str(python), "-I", "-m", "pip", "check"], check=True)
    subprocess.run([str(python), "-I", str(Path(__file__).resolve()), "--verify"], check=True)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Usage: harborInstall.py VENV_DIRECTORY | --verify")
    if sys.argv[1] == "--verify":
        verify_environment()
    else:
        install(sys.argv[1])
