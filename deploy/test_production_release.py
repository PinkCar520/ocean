import importlib.util
import io
import json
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

def archive(extra=None):
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode="w:gz") as t:
        for name, value in {"ocean-release.json": json.dumps(MANIFEST), "docker-compose.prod.yml": "services: {}", "agents/skills/test/SKILL.md": "skill"}.items():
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

if __name__ == "__main__":
    unittest.main()
