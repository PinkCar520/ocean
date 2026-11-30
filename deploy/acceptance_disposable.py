"""Manual real-image CD acceptance. Run ONLY on a disposable GitHub-hosted Linux runner."""
import base64
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time

from release_protocol import ASSETS, descriptor, sha256, verify_bundle

BASELINE = "29d4d08f934db47fe6458459b335c150b2e1666e"
PROJECT = "ocean-cd-acceptance"
ROOT = Path("/opt/ocean")
MARKER = "ocean-disposable-acceptance"

def require(ok, message):
    if not ok:
        raise RuntimeError(message)

def run(args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)

def output(args):
    return subprocess.check_output(args, text=True).strip()

def load_controller():
    spec = importlib.util.spec_from_file_location("controller", ROOT / "scripts/production-release.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

def pg(database, sql):
    return output(["docker", "exec", "ocean-postgres", "psql", "-X", "-v", "ON_ERROR_STOP=1",
                   "-U", "ocean", "-d", database, "-Atc", sql])

def check_marker(database):
    require(pg(database, "SELECT value FROM cd_acceptance.marker") == MARKER, "sentinel missing or changed")

def current():
    return json.loads((ROOT / "config/current-release.json").read_text())

def backup_files():
    return set((ROOT / "backups").glob("*.dump"))

def install(repo, baseline):
    require(os.geteuid() == 0 and os.environ.get("GITHUB_ACTIONS") == "true" and
            os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted", "disposable GitHub-hosted runner required")
    require(not ROOT.exists() and not output(["docker", "ps", "-aq"]), "refusing nonempty host")
    require(output(["git", "-c", "safe.directory=" + str(baseline), "-C", str(baseline), "rev-parse", "HEAD"]) == BASELINE, "wrong baseline checkout")
    os.umask(0o077)
    for name in ("scripts", "config", "secrets", "versions", "backups"):
        (ROOT / name).mkdir(parents=True)
    for name in ("production-release.py", "production-pull.py", "release_protocol.py", "deployment_outbox.py"):
        target = ROOT / "scripts" / name
        shutil.copyfile(repo / "deploy" / name, target)
        target.chmod(0o750)
    cd = load_controller()
    env = ROOT / "config/production.env"
    env.write_bytes(base64.b64decode(os.environ["BASELINE_ENV_B64"], validate=True))
    images, prefix = cd.baseline_images(env)
    require(prefix == "hkccr.ccs.tencentyun.com/ocean-app", "unexpected registry")
    require(env.read_text() == cd.release_env(images, prefix), "baseline must contain only canonical image references")
    key = ROOT / "config/release-signing.pub.pem"
    key.write_bytes(base64.b64decode(os.environ["PUBLIC_KEY_B64"], validate=True))
    run(["openssl", "pkey", "-pubin", "-in", str(key), "-noout"], capture_output=True)
    key.chmod(0o644)
    password, jwt = secrets.token_hex(32), secrets.token_hex(32)
    (ROOT / "secrets/compose.env").write_text(
        f"DATABASE_URL=postgresql://ocean:{password}@postgres:5432/ocean?schema=public\nPOSTGRES_PASSWORD={password}\n")
    for name in ("gateway", "worker"):
        p = ROOT / "secrets" / (name + ".env")
        p.write_text(f"JWT_SECRET={jwt}\nDEFAULT_AI_PROVIDER=local\n")
        os.chown(p, 0, 1000)
        p.chmod(0o640)
    (ROOT / "secrets/inference.env").touch()
    version = ROOT / "versions" / BASELINE
    version.mkdir()
    shutil.copyfile(baseline / "docker-compose.prod.yml", version / "docker-compose.prod.yml")
    shutil.copytree(baseline / "agents/skills", version / "agents/skills")
    for p in (version / "agents").rglob("*"):
        p.chmod(0o755 if p.is_dir() else 0o644)
    (version / "agents").chmod(0o755)
    (version / "secrets").symlink_to(ROOT / "secrets")
    (version / "release.env").write_text(cd.release_env(images, prefix))
    cd.config(PROJECT, version, images)
    cd.compose(PROJECT, version, "pull", timeout=1200)
    cd.up(PROJECT, version)
    run([sys.executable, str(ROOT / "scripts/production-release.py"), "--adopt", BASELINE])
    require(current() == {"project": PROJECT, "revision": BASELINE}, "baseline adoption mismatch")
    print("PASS: real baseline images healthy and adopted", flush=True)
    return cd, images

def verify_restore(backup, migration_count):
    run(["docker", "exec", "ocean-postgres", "createdb", "-U", "ocean", "-T", "template0", "ocean_cd_restore"])
    with backup.open("rb") as stream:
        run(["docker", "exec", "-i", "ocean-postgres", "pg_restore", "--exit-on-error",
             "-U", "ocean", "-d", "ocean_cd_restore"], stdin=stream)
    check_marker("ocean_cd_restore")
    require(pg("ocean_cd_restore", "SELECT count(*) FROM _prisma_migrations") == migration_count,
            "restored migration count differs")
    print("PASS: PostgreSQL custom-format backup restored into separate database; marker and migration count match", flush=True)

def failure_fixture(cd, revision, version, images):
    # Local test-only signature; NEVER use the production signing key or publish this fixture.
    fixture_rev = hashlib.sha1(("disposable-rollback:" + revision).encode()).hexdigest()
    manifest = {"revision": fixture_rev, "tag": fixture_rev[:12], "images": images}
    text = (version / "docker-compose.prod.yml").read_text()
    original = 'test: ["CMD", "node", "-e", "fetch(\'http://127.0.0.1:3000/\', { redirect: \'manual\' }).then(response => process.exit(response.status >= 200 && response.status < 400 ? 0 : 1), () => process.exit(1))"]'
    require(text.count(original) == 1, "web healthcheck fixture no longer matches")
    text = text.replace(original, 'test: ["CMD", "false"]', 1)
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        payload = root / "payload"
        payload.mkdir()
        (payload / "ocean-release.json").write_text(json.dumps(manifest))
        (payload / "docker-compose.prod.yml").write_text(text)
        shutil.copytree(version / "agents/skills", payload / "agents/skills")
        doc, sig, bundle = (root / name for name in ASSETS)
        with tarfile.open(bundle, "w:gz") as archive:
            for name in ("ocean-release.json", "docker-compose.prod.yml", "agents/skills"):
                archive.add(payload / name, arcname=name)
        private, public = root / "fixture-private.pem", root / "fixture-public.pem"
        run(["openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048", "-out", str(private)], capture_output=True)
        run(["openssl", "pkey", "-in", str(private), "-pubout", "-out", str(public)], capture_output=True)
        tag = "ocean-prod-1-1"
        doc.write_text(json.dumps(descriptor(tag, fixture_rev, sha256(bundle))))
        run(["openssl", "dgst", "-sha256", "-sign", str(private), "-out", str(sig), str(doc)], capture_output=True)
        verify_bundle(doc, sig, bundle, public, tag)
        controller = [sys.executable, str(ROOT / "scripts/production-release.py")]
        with bundle.open("rb") as stream:
            run(controller + ["--check-bundle", fixture_rev], stdin=stream)
        before = backup_files()
        start = int(time.time())
        with bundle.open("rb") as stream:
            result = subprocess.run(controller, stdin=stream, capture_output=True, text=True, timeout=1800)
        print(result.stdout, end="", flush=True)
        print(result.stderr, end="", flush=True)
        require(result.returncode != 0 and "restoring previous application release" in result.stdout,
                "failure did not exercise actual rollback")
        require(len(backup_files() - before) == 1, "rollback fixture did not create backup")
        events = output(["docker", "events", "--since", str(start), "--until", str(int(time.time()) + 1),
                         "--filter", "type=container", "--format", "{{json .}}"])
        require(any(e.get("Action") == "health_status: unhealthy" and
                    e.get("Actor", {}).get("Attributes", {}).get("name") == "ocean-web"
                    for e in map(json.loads, events.splitlines())), "injected unhealthy web event not observed")
    require(current()["revision"] == revision and not cd.pending_path().exists(), "rollback state incorrect")
    cd.verify(PROJECT, version, images)
    check_marker("ocean")
    print("PASS: actual unhealthy candidate rejected; prior application restored with persistent data intact", flush=True)

def api_preflight():
    # Use the exact production download functions and real Actions credential,
    # before TCR login or any image pulls. No Docker or deployment state required.
    require(os.environ.get("GITHUB_ACTIONS") == "true" and
            os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted", "disposable GitHub-hosted runner required")
    token = os.environ.pop("OCEAN_ACCEPTANCE_GITHUB_TOKEN", "")
    require(token, "missing short-lived GitHub Actions API token")
    spec = importlib.util.spec_from_file_location("production_pull", Path(__file__).with_name("production-pull.py"))
    pull = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(pull)
    require("OCEAN_RELEASE_API_TOKEN" not in os.environ, "unexpected inherited API credential")
    def authenticated(action, *args):
        os.environ["OCEAN_RELEASE_API_TOKEN"] = token
        try:
            return action(*args)
        finally:
            os.environ.pop("OCEAN_RELEASE_API_TOKEN", None)
    with tempfile.TemporaryDirectory() as tmp:
        directory = Path(tmp)
        key = directory / "release-signing.pub.pem"
        key.write_bytes(base64.b64decode(os.environ["PUBLIC_KEY_B64"], validate=True))
        selected = authenticated(pull.discover, directory)
        require(selected is not None, "no published production release")
        tag, ids = selected
        authenticated(pull.download_assets, directory, ids)
        doc = verify_bundle(*(directory / name for name in ASSETS), key, tag)
        authenticated(pull.verify_forward_revision, directory, BASELINE, doc["revision"])
    print("PASS: real Actions API authentication, all signed assets and ancestry verified before image pulls: " + tag, flush=True)

def main():
    repo, baseline = map(Path, sys.argv[1:])
    # Scope the ephemeral read-only token to poller subprocesses. Do not pass
    # it to Docker, PostgreSQL, the deployment controller or the fixture signer.
    token = os.environ.pop("OCEAN_ACCEPTANCE_GITHUB_TOKEN", "")
    require(token, "missing short-lived GitHub Actions API token")
    poll_env = dict(os.environ, OCEAN_RELEASE_API_TOKEN=token)
    cd, old_images = install(repo, baseline)
    pg("ocean", "CREATE SCHEMA cd_acceptance; CREATE TABLE cd_acceptance.marker(value text NOT NULL); "
       "INSERT INTO cd_acceptance.marker VALUES ('" + MARKER + "')")
    check_marker("ocean")
    migration_count = pg("ocean", "SELECT count(*) FROM _prisma_migrations")
    before = backup_files()
    poll = [sys.executable, str(ROOT / "scripts/production-pull.py")]
    run(poll + ["--check"], env=poll_env)
    require(not (ROOT / "config/last-attempted-release.json").exists(), "check modified attempt ledger")
    run(poll, env=poll_env)
    state = current()
    revision = state["revision"]
    require(state["project"] == PROJECT and revision != BASELINE, "no actual release update")
    version = ROOT / "versions" / revision
    images, _ = cd.baseline_images(version / "release.env")
    cd.verify(PROJECT, version, images)
    require(cd.config(PROJECT, ROOT / "versions" / BASELINE, old_images) == cd.config(PROJECT, version, images),
            "durable volume mapping changed")
    check_marker("ocean")
    status = json.loads((ROOT / "config/deployment-status.json").read_text())
    require(status["status"] == "healthy" and status["revision"] == revision, "poller status mismatch")
    new_backups = backup_files() - before
    require(len(new_backups) == 1, "expected exactly one new verified backup")
    print("PASS: real signed update " + status["tag"] + " revision=" + revision, flush=True)
    verify_restore(new_backups.pop(), migration_count)
    failure_fixture(cd, revision, version, images)
    run(poll, env=poll_env)
    require(current() == state, "replay changed current state")
    from deployment_outbox import events
    observed = events(ROOT / "config")
    require([(e["tag"], e["revision"], e["status"]) for e in observed] ==
            [(status["tag"], revision, "deploying"), (status["tag"], revision, "healthy")],
            "real poller outbox lifecycle mismatch")
    print("PASS: real production poller durable outbox lifecycle and no replay events", flush=True)
    print("PASS: signed update, real database restore, unhealthy-candidate rollback and replay protection", flush=True)

if __name__ == "__main__":
    if sys.argv[1:] == ["--api-preflight"]:
        api_preflight()
    else:
        main()
