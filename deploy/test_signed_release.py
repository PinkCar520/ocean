import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parent))
import release_protocol as protocol

def load(name, path):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(path))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

pull = load("production_pull", "production-pull.py")
controller = load("production_release", "production-release.py")
pack = load("production_package", "package-production-release.py")
TAG = "ocean-prod-210-1"
REV = "a" * 40

class SignedReleaseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.key_dir = tempfile.TemporaryDirectory()
        cls.private = Path(cls.key_dir.name) / "private.pem"
        cls.public = Path(cls.key_dir.name) / "public.pem"
        subprocess.run(["openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048", "-out", str(cls.private)], check=True, capture_output=True)
        subprocess.run(["openssl", "pkey", "-in", str(cls.private), "-pubout", "-out", str(cls.public)], check=True, capture_output=True)

    @classmethod
    def tearDownClass(cls):
        cls.key_dir.cleanup()

    def sign(self, document, sig):
        subprocess.run(["openssl", "dgst", "-sha256", "-sign", str(self.private), "-out", str(sig), str(document)], check=True, capture_output=True)

    def test_real_signature_and_tampering(self):
        with tempfile.TemporaryDirectory() as directory:
            doc, sig, bundle = (Path(directory) / name for name in protocol.ASSETS)
            bundle.write_bytes(b"test bundle")
            descriptor = protocol.descriptor(TAG, REV, protocol.sha256(bundle))
            doc.write_text(json.dumps(descriptor))
            self.sign(doc, sig)
            self.assertEqual(protocol.verify_bundle(doc, sig, bundle, self.public, TAG), descriptor)
            bundle.write_bytes(b"tampered archive")
            with self.assertRaisesRegex(protocol.ProtocolError, "digest mismatch"):
                protocol.verify_bundle(doc, sig, bundle, self.public, TAG)
            bundle.write_bytes(b"test bundle")
            doc.write_text(json.dumps(dict(descriptor, revision="b" * 40)))
            with self.assertRaisesRegex(protocol.ProtocolError, "signature rejected"):
                protocol.verify_bundle(doc, sig, bundle, self.public, TAG)

    def test_signed_wrong_channel_and_tag_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            doc, sig, bundle = (Path(directory) / name for name in protocol.ASSETS)
            bundle.write_bytes(b"archive")
            data = protocol.descriptor(TAG, REV, protocol.sha256(bundle))
            doc.write_text(json.dumps(dict(data, channel="staging")))
            self.sign(doc, sig)
            with self.assertRaises(protocol.ProtocolError):
                protocol.verify_bundle(doc, sig, bundle, self.public, TAG)
            doc.write_text(json.dumps(data))
            self.sign(doc, sig)
            with self.assertRaises(protocol.ProtocolError):
                protocol.verify_bundle(doc, sig, bundle, self.public, "ocean-prod-211-1")

    def test_select_highest_completed_production_release(self):
        def release(tag, **kwargs):
            return dict(tag_name=tag, assets=[{"name": name} for name in protocol.ASSETS], **kwargs)
        releases = [release("v1.0.0"), release("ocean-prod-99-9"), release(TAG), release("ocean-prod-211-1", draft=True), release("ocean-prod-212-1", prerelease=True)]
        self.assertEqual(protocol.select_release(releases), TAG)
        releases.append({"tag_name": "ocean-prod-213-1", "assets": []})
        with self.assertRaisesRegex(protocol.ProtocolError, "incomplete"):
            protocol.select_release(releases)

    def test_replay_and_attempt_order(self):
        self.assertFalse(pull.check_sequence(TAG, (210, 1)))
        self.assertFalse(pull.check_sequence("ocean-prod-209-9", (210, 1)))
        self.assertTrue(pull.check_sequence("ocean-prod-210-2", (210, 1)))
        self.assertTrue(pull.check_sequence("ocean-prod-211-1", (210, 9)))

    def test_compare_blocks_downgrade_and_divergence(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            for status in ("behind", "diverged", "ahead"):
                def download(url, target, limit):
                    target.write_text(json.dumps({"status": status, "merge_base_commit": {"sha": REV}}))
                with patch.object(pull, "download", side_effect=download):
                    if status == "ahead":
                        pull.verify_forward_revision(path, REV, "b" * 40)
                    else:
                        with self.assertRaises(protocol.ProtocolError):
                            pull.verify_forward_revision(path, REV, "b" * 40)
            with patch.object(pull, "download") as download:
                pull.verify_forward_revision(path, REV, REV)
                download.assert_not_called()

    def test_real_package_signature_and_controller_unpack(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            repo = root / "repo"
            repo.mkdir()
            def git(*args):
                return subprocess.check_output(["git", "-C", str(repo), *args], text=True, stderr=subprocess.DEVNULL).strip()
            git("init")
            git("config", "user.email", "test@example.invalid")
            git("config", "user.name", "Test")
            (repo / "docker-compose.prod.yml").write_text("services: {}\n")
            (repo / "agents/skills/example").mkdir(parents=True)
            (repo / "agents/skills/example/SKILL.md").write_text("test")
            git("add", ".")
            git("commit", "-m", "fixture")
            revision = git("rev-parse", "HEAD")
            prefix = "hkccr.ccs.tencentyun.com/ocean-app"
            images = {s: prefix + "/ocean-" + s + "@sha256:" + "b" * 64 for s in controller.SERVICES}
            (repo / "ocean-release.json").write_text(json.dumps({"revision": revision, "tag": revision[:12], "images": images}))
            output = root / "release"
            output.mkdir()
            old_cwd = Path.cwd()
            try:
                os.chdir(repo)
                with patch.dict(os.environ, {"GITHUB_SHA": revision, "GITHUB_RUN_NUMBER": "210", "GITHUB_RUN_ATTEMPT": "1", "GITHUB_REPOSITORY": protocol.REPOSITORY, "GITHUB_REF": "refs/heads/main"}):
                    pack.package(output, self.private)
            finally:
                os.chdir(old_cwd)
            doc = protocol.verify_bundle(*(output / name for name in protocol.ASSETS), self.public, TAG)
            self.assertEqual(doc["revision"], revision)
            staged = root / "staged"
            staged.mkdir()
            with (output / protocol.ASSETS[2]).open("rb") as stream:
                self.assertEqual(controller.unpack(stream, staged), (revision, images, prefix))
            self.assertFalse((staged / "private.pem").exists())

    def test_poller_verify_before_apply_and_failed_attempt_not_retried(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(pull, "ROOT", Path(directory)):
            root = Path(directory)
            config = root / "config"
            config.mkdir()
            (config / "release-signing.pub.pem").write_bytes(self.public.read_bytes())
            (config / "current-release.json").write_text(json.dumps({"revision": REV}))
            bundle = b"fixture bundle"
            source = root / "signed"
            source.mkdir()
            doc, sig, archive = (source / name for name in protocol.ASSETS)
            archive.write_bytes(bundle)
            doc.write_text(json.dumps(protocol.descriptor(TAG, REV, protocol.sha256(archive))))
            self.sign(doc, sig)
            def download(url, target, limit):
                target.write_bytes((source / url.rsplit("/", 1)[-1]).read_bytes())
            with patch.object(pull, "discover", return_value=TAG), patch.object(pull, "download", side_effect=download), patch.object(pull.subprocess, "run", wraps=subprocess.run) as run:
                # Signature uses the same subprocess module. Keep real openssl,
                # intercept only controller calls, including preflight.
                real_run = run._mock_wraps
                calls = []
                def command(args, **kwargs):
                    if args[0] == "openssl":
                        return real_run(args, **kwargs)
                    calls.append(args)
                    return subprocess.CompletedProcess(args, 0 if "--check-bundle" in args else 1)
                run.side_effect = command
                pull.poll(check_only=True)
                self.assertEqual(len(calls), 1)
                self.assertFalse((config / "last-attempted-release.json").exists())
                with self.assertRaisesRegex(protocol.ProtocolError, "deployment failed"):
                    pull.poll()
                self.assertEqual(len(calls), 3)
                self.assertEqual(json.loads((config / "deployment-status.json").read_text())["status"], "failed")
                pull.poll()
                self.assertEqual(len(calls), 3)

if __name__ == "__main__":
    unittest.main()
