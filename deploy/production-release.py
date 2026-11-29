#!/usr/bin/env python3
"""Root-owned production release controller. Only locally verified, signed production artifacts may reach stdin."""
import fcntl
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
from datetime import datetime, timezone

ROOT = Path("/opt/ocean")
SERVICES = ("gateway", "web", "inference", "postgres", "redis")
LONG_RUNNING = ("gateway", "worker", "web", "inference", "postgres", "redis")
ALL_SERVICES = set(LONG_RUNNING) | {"migrate"}
REVISION = re.compile(r"[0-9a-f]{40}")
PREFIX = re.compile(r"(?:hkccr|ccr)\.ccs\.tencentyun\.com/[a-z0-9][a-z0-9_-]{0,62}")
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
PROJECT = re.compile(r"[a-z0-9][a-z0-9_-]*")
MAX_BUNDLE = 32 * 1024 * 1024
MAX_FILES = 2000
# Ignore inherited overrides, including COMPOSE_PROJECT_NAME and Docker context.
COMMAND_ENV = {"PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "HOME": "/root"}

class ReleaseError(RuntimeError):
    pass

def require(condition, message):
    if not condition:
        raise ReleaseError(message)

def atomic_write(path, data):
    fd, temporary = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "w") as out:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)

def parse_manifest(data):
    require(isinstance(data, dict) and set(data) == {"revision", "tag", "images"}, "invalid release manifest")
    rev = data["revision"]
    require(isinstance(rev, str) and REVISION.fullmatch(rev), "invalid revision")
    require(isinstance(data["tag"], str) and rev.startswith(data["tag"]) and len(data["tag"]) >= 12, "invalid revision tag")
    images = data["images"]
    require(isinstance(images, dict) and set(images) == set(SERVICES), "expected five images")
    prefixes = set()
    for service, image in images.items():
        require(isinstance(image, str), "invalid image")
        match = re.fullmatch(r"(.+)/ocean-" + service + r"@(sha256:[0-9a-f]{64})", image)
        require(match and PREFIX.fullmatch(match[1]), "invalid immutable image reference")
        prefixes.add(match[1])
    require(len(prefixes) == 1, "mixed registries or namespaces")
    return rev, images, prefixes.pop()

def release_env(images, prefix):
    return "OCEAN_IMAGE_PREFIX=" + prefix + "\n" + "".join(
        "OCEAN_" + s.upper() + "_DIGEST=" + images[s].split("@")[1] + "\n" for s in SERVICES)

def read_env(path):
    values = {}
    for line in path.read_text().splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        key, sep, value = line.partition("=")
        require(sep and re.fullmatch(r"[A-Z_][A-Z0-9_]*", key) and key not in values, "invalid or duplicate configuration key")
        values[key] = value
    return values

def baseline_images(path):
    values = read_env(path)
    prefix = values.get("OCEAN_IMAGE_PREFIX", "")
    require(PREFIX.fullmatch(prefix), "invalid baseline prefix")
    images = {}
    for service in SERVICES:
        digest = values.get("OCEAN_" + service.upper() + "_DIGEST", "")
        require(DIGEST.fullmatch(digest), "invalid baseline digest")
        images[service] = prefix + "/ocean-" + service + "@" + digest
    return images, prefix

def unpack(stream, destination):
    seen = set()
    total = 0
    # Stream extraction, not extractall: reject traversal, links and special files.
    with tarfile.open(fileobj=stream, mode="r|gz") as archive:
        for entry in archive:
            name = entry.name
            p = PurePosixPath(name)
            require(not p.is_absolute() and ".." not in p.parts and name == str(p), "unsafe archive path")
            require(name in {"ocean-release.json", "docker-compose.prod.yml", "agents", "agents/skills"} or name.startswith("agents/skills/"), "unexpected archive path")
            require(name not in seen and len(seen) < MAX_FILES, "duplicate or excessive archive members")
            seen.add(name)
            target = destination.joinpath(*p.parts)
            if entry.isdir():
                require(name not in {"ocean-release.json", "docker-compose.prod.yml"}, "expected regular file")
                target.mkdir(parents=True, exist_ok=True)
            else:
                require(entry.isfile() and name not in {"agents", "agents/skills"}, "archive contains non-regular file")
                total += entry.size
                require(total <= MAX_BUNDLE, "release bundle too large")
                target.parent.mkdir(parents=True, exist_ok=True)
                with archive.extractfile(entry) as source, target.open("xb") as out:
                    shutil.copyfileobj(source, out)
                target.chmod(0o644)
    require((destination / "docker-compose.prod.yml").is_file() and (destination / "ocean-release.json").is_file() and (destination / "agents/skills").is_dir(), "incomplete release bundle")
    # Skills are mounted read-only and need to be accessible to node in the container.
    for path in (destination / "agents").rglob("*"):
        if path.is_dir():
            path.chmod(0o755)
    (destination / "agents").chmod(0o755)
    return parse_manifest(json.loads((destination / "ocean-release.json").read_text()))

def run(args, *, input_file=None, output_file=None, timeout=600):
    result = subprocess.run(args, stdin=input_file if input_file is not None else subprocess.DEVNULL,
                            stdout=output_file if output_file is not None else subprocess.PIPE,
                            stderr=subprocess.PIPE, env=COMMAND_ENV, timeout=timeout)
    # Never forward raw Docker output: it could contain secrets or expanded config.
    require(result.returncode == 0, "command failed: " + " ".join(args[:2]) + " (exit " + str(result.returncode) + ")")
    return result.stdout.decode().strip() if result.stdout is not None else ""

def compose(project, version, *args, **kwargs):
    require(PROJECT.fullmatch(project), "invalid project name")
    return run(["docker", "compose", "--project-name", project, "--project-directory", str(version),
                "-f", str(version / "docker-compose.prod.yml"),
                "--env-file", str(ROOT / "config/production.env"),
                "--env-file", str(version / "release.env"),
                "--env-file", str(ROOT / "secrets/compose.env"), *args], **kwargs)

def expected_images(images):
    return dict(images, worker=images["gateway"], migrate=images["gateway"])

def config(project, version, images):
    cfg = json.loads(compose(project, version, "config", "--format", "json"))
    services = cfg["services"]
    require(set(services) == ALL_SERVICES, "unexpected Compose service topology")
    require(all(not svc.get("build") for svc in services.values()), "production must not build images")
    require(all(services[s].get("image") == image for s, image in expected_images(images).items()), "Compose image mismatch")
    for service in ("postgres", "redis", "inference", "worker", "migrate"):
        require(not services[service].get("ports"), "unexpected internal service port")
    for service, published in (("web", "8081"), ("gateway", "3000")):
        ports = services[service].get("ports", [])
        require(len(ports) == 1 and ports[0].get("host_ip") == "127.0.0.1"
                and str(ports[0].get("published")) == published and str(ports[0].get("target")) == "3000"
                and ports[0].get("protocol", "tcp") == "tcp", "unexpected application port")
    # Compare durable storage names across releases; never silently create a fresh database.
    volumes = {}
    for service in ("postgres", "redis", "gateway"):
        mounts = services[service].get("volumes", [])
        volumes[service] = sorted((v["target"], cfg["volumes"][v["source"]]["name"])
                                  for v in mounts if v["type"] == "volume")
        require(volumes[service], "missing persistent volume for " + service)
    return volumes

def inspect_container(container):
    return json.loads(run(["docker", "inspect", "--format", '{"image":{{json .Config.Image}},"status":{{json .State.Status}},"health":{{if .State.Health}}{{json .State.Health.Status}}{{else}}"none"{{end}},"exit":{{json .State.ExitCode}},"project":{{json (index .Config.Labels "com.docker.compose.project")}}}', container]))

def verify(project, version, images):
    expected_volumes = config(project, version, images)
    for service, image in expected_images(images).items():
        ids = compose(project, version, "ps", "-a", "-q", service).splitlines()
        require(len(ids) == 1, "expected one container for " + service)
        info = inspect_container(ids[0])
        require(info["image"] == image and info["project"] == project, "running image/project mismatch: " + service)
        if service in expected_volumes:
            mounts = json.loads(run(["docker", "inspect", "--format", "{{json .Mounts}}", ids[0]]))
            actual = sorted((m["Destination"], m["Name"]) for m in mounts if m["Type"] == "volume")
            require(actual == expected_volumes[service], "running volume mismatch: " + service)
        if service == "migrate":
            require(info["status"] == "exited" and info["exit"] == 0, "migration did not exit successfully")
        else:
            require(info["status"] == "running" and info["health"] == "healthy", "unhealthy service: " + service)
    run(["curl", "--fail", "--silent", "--max-time", "10", "http://127.0.0.1:3000/api/metrics"])
    run(["curl", "--fail", "--silent", "--max-time", "10", "http://127.0.0.1:8081/"])

def migration_signature(image):
    result = run(["docker", "run", "--rm", "--network", "none", "--entrypoint", "sh", image,
                  "-ec", "find prisma/migrations -type f -exec sha256sum {} + | LC_ALL=C sort"])
    require(result, "missing migration files in image")
    return result

def schema_unchanged(previous, candidate):
    return previous == candidate

def backup(project, previous, revision):
    destination = ROOT / "backups" / (datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ") + "-" + revision + ".dump")
    temporary = destination.with_suffix(".partial")
    try:
        with temporary.open("xb") as out:
            compose(project, previous, "exec", "-T", "postgres", "sh", "-ec",
                    'pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"', output_file=out)
            out.flush()
            os.fsync(out.fileno())
        require(temporary.stat().st_size > 0, "empty database backup")
        with temporary.open("rb") as source:
            compose(project, previous, "exec", "-T", "postgres", "pg_restore", "--list", input_file=source)
        os.replace(temporary, destination)
        print("Database backup verified: " + destination.name, flush=True)
    finally:
        temporary.unlink(missing_ok=True)

def up(project, version):
    compose(project, version, "up", "-d", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "240", timeout=360)

def state_path():
    return ROOT / "config/current-release.json"

def pending_path():
    return ROOT / "config/deployment-pending.json"

def write_state(project, revision):
    atomic_write(state_path(), json.dumps({"project": project, "revision": revision}) + "\n")

def adopt(revision):
    require(REVISION.fullmatch(revision), "invalid baseline revision")
    require(not state_path().exists() and not pending_path().exists(), "release state already exists")
    version = ROOT / "versions" / revision
    project = inspect_container("ocean-gateway")["project"]
    require(PROJECT.fullmatch(project), "invalid running Compose project")
    images, prefix = baseline_images(ROOT / "config/production.env")
    require(version.is_dir() and (version / "secrets").resolve() == ROOT / "secrets", "baseline directory not assembled")
    atomic_write(version / "release.env", release_env(images, prefix))
    config(project, version, images)
    verify(project, version, images)
    write_state(project, revision)
    print("Adopted verified running release " + revision, flush=True)

def same_bundle(existing, staged):
    # Existing versions are immutable; allow retry only with byte-identical deployment payload.
    for name in ("docker-compose.prod.yml", "ocean-release.json", "release.env"):
        require((existing / name).read_bytes() == (staged / name).read_bytes(), "existing release differs")
    def files(root):
        return {str(p.relative_to(root)): p.read_bytes() for p in root.rglob("*") if p.is_file()}
    require(files(existing / "agents/skills") == files(staged / "agents/skills"), "existing skills differ")

def deploy(stream):
    require(state_path().exists(), "adopt the existing deployment first")
    require(not pending_path().exists(), "unresolved deployment; operator recovery required")
    state = json.loads(state_path().read_text())
    project, old_revision = state["project"], state["revision"]
    require(PROJECT.fullmatch(project) and REVISION.fullmatch(old_revision), "invalid current release state")
    previous = ROOT / "versions" / old_revision
    old_images, old_prefix = baseline_images(previous / "release.env")
    verify(project, previous, old_images)
    with tempfile.TemporaryDirectory(dir=ROOT / "versions") as directory:
        staged = Path(directory)
        revision, images, prefix = unpack(stream, staged)
        require(prefix == old_prefix, "registry change requires operator review")
        require(all(images[s] == old_images[s] for s in ("postgres", "redis")), "database/cache image changes require separate upgrade")
        if revision == old_revision:
            require(images == old_images, "current revision digest mismatch")
            print("Release already healthy: " + revision, flush=True)
            return
        atomic_write(staged / "release.env", release_env(images, prefix))
        (staged / "secrets").symlink_to(ROOT / "secrets", target_is_directory=True)
        candidate = ROOT / "versions" / revision
        if candidate.exists():
            same_bundle(candidate, staged)
        else:
            staged.rename(candidate)
        require((candidate / "secrets").resolve() == ROOT / "secrets", "incorrect secret mount")
    require(config(project, previous, old_images) == config(project, candidate, images), "persistent volume layout changed")
    compose(project, candidate, "pull", timeout=1200)
    compatible = schema_unchanged(migration_signature(old_images["gateway"]), migration_signature(images["gateway"]))
    atomic_write(pending_path(), json.dumps({"previous": old_revision, "candidate": revision, "schema_unchanged": compatible}) + "\n")
    migration_may_have_run = False
    try:
        # Quiesce writers before the backup and any migration.
        compose(project, previous, "stop", "web", "gateway", "worker")
        backup(project, previous, old_revision)
        migration_may_have_run = True
        up(project, candidate)
        verify(project, candidate, images)
        write_state(project, revision)
    except Exception:
        if compatible or not migration_may_have_run:
            print("Deployment failed; restoring previous application release", flush=True)
            up(project, previous)
            verify(project, previous, old_images)
            pending_path().unlink()
        else:
            # The database may have changed. Never blindly run old application code.
            try:
                compose(project, candidate, "stop", "web", "gateway", "worker")
            except Exception:
                pass
            print("Migration state requires operator recovery; verified backup retained", flush=True)
        raise
    pending_path().unlink()
    print("Production release healthy: " + revision, flush=True)

def main():
    os.umask(0o077)
    require(os.geteuid() == 0, "deployment controller requires root")
    require(len(sys.argv) == 1 or (len(sys.argv) == 3 and sys.argv[1] in {"--adopt", "--check-bundle"}), "invalid arguments")
    if len(sys.argv) == 3 and sys.argv[1] == "--check-bundle":
        require(REVISION.fullmatch(sys.argv[2]), "invalid expected revision")
        with tempfile.TemporaryDirectory(dir=ROOT / "versions") as directory:
            revision, _, _ = unpack(sys.stdin.buffer, Path(directory))
            require(revision == sys.argv[2], "manifest revision differs from signed descriptor")
        return
    with (ROOT / "config/deploy.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if len(sys.argv) == 3:
            adopt(sys.argv[2])
        else:
            deploy(sys.stdin.buffer)

if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Do not expose arbitrary exception payloads or expanded secrets.
        print("Deployment rejected: " + (str(error) if isinstance(error, ReleaseError) else type(error).__name__), file=sys.stderr)
        sys.exit(1)
