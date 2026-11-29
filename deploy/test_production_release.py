import importlib.util
import io
import json
import os
import subprocess
import shutil
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("production_release", Path(__file__).with_name("production-release.py"))
cd = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cd)

REV = "a" * 40
PREFIX = "hkccr.ccs.tencentyun.com/ocean-app"
IMAGES = {s: PREFIX + "/ocean-" + s + "@sha256:" + "b" * 64 for s in cd.SERVICES}
MANIFEST = {"revision": REV, "tag": REV[:12], "images": IMAGES}

def archive(extra=None, manifest=MANIFEST):
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode="w:gz") as t:
        for name, value in {"ocean-release.json": json.dumps(manifest), "docker-compose.prod.yml": "services: {}", "agents/skills/test/SKILL.md": "skill"}.items():
            info = tarfile.TarInfo(name)
            raw = value.encode()
            info.size = len(raw)
            t.addfile(info, io.BytesIO(raw))
        if extra:
            t.addfile(extra)
    data.seek(0)
    return data

class ReleaseTests(unittest.TestCase):
    def test_manifest_and_env_round_trip(self):
        self.assertEqual(cd.parse_manifest(MANIFEST), (REV, IMAGES, PREFIX))
        with tempfile.TemporaryDirectory() as directory:
            p = Path(directory) / "release.env"
            p.write_text(cd.release_env(IMAGES, PREFIX))
            self.assertEqual(cd.baseline_images(p), (IMAGES, PREFIX))

    def test_reject_tag_and_mixed_registry(self):
        for image in (PREFIX + "/ocean-web:latest", IMAGES["web"].replace("hkccr", "ccr"), IMAGES["gateway"]):
            with self.subTest(image=image), self.assertRaises(cd.ReleaseError):
                cd.parse_manifest(dict(MANIFEST, images=dict(IMAGES, web=image)))

    def test_reject_missing_image_and_invalid_revision(self):
        with self.assertRaises(cd.ReleaseError):
            cd.parse_manifest(dict(MANIFEST, revision="../escape"))
        with self.assertRaises(cd.ReleaseError):
            cd.parse_manifest(dict(MANIFEST, images={"web": IMAGES["web"]}))

    def test_archive_and_skill_permissions(self):
        with tempfile.TemporaryDirectory() as directory:
            p = Path(directory)
            self.assertEqual(cd.unpack(archive(), p), (REV, IMAGES, PREFIX))
            self.assertEqual((p / "agents/skills/test/SKILL.md").read_text(), "skill")
            self.assertEqual((p / "agents/skills/test").stat().st_mode & 0o777, 0o755)

    def test_reject_traversal_and_symlink(self):
        for name in ("../escape", "/etc/passwd", "agents/skills/link"):
            with tempfile.TemporaryDirectory() as directory:
                entry = tarfile.TarInfo(name)
                entry.type = tarfile.SYMTYPE
                entry.linkname = "/etc/passwd"
                with self.assertRaises(cd.ReleaseError):
                    cd.unpack(archive(entry), Path(directory))

    def test_compose_keeps_project_and_env_order(self):
        with patch.object(cd, "run", return_value="") as run:
            cd.compose("existing-project", Path("/opt/ocean/versions/" + REV), "ps")
            args = run.call_args.args[0]
            self.assertEqual(args[args.index("--project-name") + 1], "existing-project")
            envs = [args[i+1] for i, arg in enumerate(args) if arg == "--env-file"]
            self.assertTrue(envs[1].endswith("/release.env"))
            self.assertTrue(envs[2].endswith("/secrets/compose.env"))

    def test_migration_comparison_fails_closed(self):
        self.assertTrue(cd.schema_unchanged("same", "same"))
        self.assertFalse(cd.schema_unchanged("old", "new"))

    def test_pending_blocks_deploy_before_any_docker_call(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(cd, "ROOT", Path(directory)), patch.object(cd, "run") as run:
            (Path(directory) / "config").mkdir()
            cd.state_path().touch()
            cd.pending_path().touch()
            with self.assertRaises(cd.ReleaseError):
                cd.deploy(io.BytesIO())
            run.assert_not_called()

    def test_actual_compose_layout_is_stable_across_versions(self):
        # The hosted runner installs Docker CLI plugins under its own HOME.
        # The production controller instead deliberately runs as root with HOME=/root.
        # Exercise real Compose argv and parsed output using synthetic credentials only.
        def real_config(args, **kwargs):
            self.assertEqual(args[:2], ["docker", "compose"])
            self.assertEqual(args[-3:], ["config", "--format", "json"])
            result = subprocess.run(args, env=os.environ.copy(), capture_output=True, text=True, timeout=60)
            self.assertEqual(result.returncode, 0, result.stderr)
            return result.stdout.strip()
        with tempfile.TemporaryDirectory() as directory, patch.object(cd, "ROOT", Path(directory)), patch.object(cd, "run", side_effect=real_config):
            root = Path(directory)
            (root / "config").mkdir()
            (root / "secrets").mkdir()
            (root / "config/production.env").write_text(cd.release_env(IMAGES, PREFIX))
            (root / "secrets/compose.env").write_text("DATABASE_URL=postgresql://ocean:dummy@postgres:5432/ocean\nPOSTGRES_PASSWORD=dummy\n")
            for service in ("gateway", "worker", "inference"):
                (root / "secrets" / (service + ".env")).touch()
            layouts = []
            for rev in ("a" * 40, "c" * 40):
                version = root / "versions" / rev
                version.mkdir(parents=True)
                (version / "agents/skills").mkdir(parents=True)
                (version / "secrets").symlink_to(root / "secrets")
                shutil.copyfile(Path(__file__).resolve().parent.parent / "docker-compose.prod.yml", version / "docker-compose.prod.yml")
                (version / "release.env").write_text(cd.release_env(IMAGES, PREFIX))
                layouts.append(cd.config("existing-project", version, IMAGES))
            self.assertEqual(layouts[0], layouts[1])
            self.assertIn(("/var/lib/postgresql/data", "existing-project_ocean_postgres_data"), layouts[0]["postgres"])

    def scenario(self, *, compatible, fail_update=False, fail_backup=False, fail_rollback=False):
        new_revision = "c" * 40
        new_images = dict(IMAGES, gateway=PREFIX + "/ocean-gateway@sha256:" + "d" * 64)
        manifest = dict(MANIFEST, revision=new_revision, tag=new_revision[:12], images=new_images)
        with tempfile.TemporaryDirectory() as directory, patch.object(cd, "ROOT", Path(directory)):
            root = Path(directory)
            (root / "config").mkdir()
            (root / "secrets").mkdir()
            previous = root / "versions" / REV
            previous.mkdir(parents=True)
            (previous / "release.env").write_text(cd.release_env(IMAGES, PREFIX))
            cd.write_state("existing-project", REV)
            candidate = root / "versions" / new_revision
            events = []
            def verify(project, version, images):
                events.append(("verify", version.name))
            def compose(project, version, *args, **kwargs):
                events.append((args[0], version.name))
            def backup(*args):
                events.append(("backup", REV))
                if fail_backup:
                    raise cd.ReleaseError("backup failed")
            def up(project, version):
                events.append(("up", version.name))
                if version == candidate and fail_update:
                    raise cd.ReleaseError("candidate failed")
                if version == previous and fail_rollback:
                    raise cd.ReleaseError("rollback failed")
            with patch.object(cd, "verify", side_effect=verify), patch.object(cd, "compose", side_effect=compose), \
                 patch.object(cd, "backup", side_effect=backup), patch.object(cd, "up", side_effect=up), \
                 patch.object(cd, "config", return_value={"postgres": [("data", "existing-project_ocean_postgres_data")]}), \
                 patch.object(cd, "migration_signature", side_effect=["old", "old" if compatible else "new"]):
                if fail_update or fail_backup:
                    with self.assertRaises(cd.ReleaseError):
                        cd.deploy(archive(manifest=manifest))
                else:
                    cd.deploy(archive(manifest=manifest))
            state = json.loads(cd.state_path().read_text())["revision"]
            return events, state, cd.pending_path().exists()

    def test_success_updates_pointer_only_after_verify(self):
        events, state, pending = self.scenario(compatible=True)
        self.assertEqual(state, "c" * 40)
        self.assertFalse(pending)
        self.assertLess(events.index(("backup", REV)), events.index(("up", state)))
        self.assertEqual(events[-1], ("verify", state))

    def test_failed_compatible_release_rolls_back_but_fails_job(self):
        events, state, pending = self.scenario(compatible=True, fail_update=True)
        self.assertEqual(state, REV)
        self.assertFalse(pending)
        self.assertEqual(events[-2:], [("up", REV), ("verify", REV)])

    def test_failed_migration_does_not_boot_old_application(self):
        events, state, pending = self.scenario(compatible=False, fail_update=True)
        self.assertEqual(state, REV)
        self.assertTrue(pending)
        self.assertNotIn(("up", REV), events)
        self.assertEqual(events[-1], ("stop", "c" * 40))

    def test_failed_backup_does_not_attempt_candidate_even_with_changed_schema(self):
        events, state, pending = self.scenario(compatible=False, fail_backup=True)
        self.assertEqual(state, REV)
        self.assertFalse(pending)
        self.assertNotIn(("up", "c" * 40), events)
        self.assertIn(("up", REV), events)

    def test_failed_rollback_retains_pending_marker(self):
        events, state, pending = self.scenario(compatible=True, fail_update=True, fail_rollback=True)
        self.assertEqual(state, REV)
        self.assertTrue(pending)

if __name__ == "__main__":
    unittest.main()
