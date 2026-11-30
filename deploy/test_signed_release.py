import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from contextlib import redirect_stderr
import io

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
ASSET_IDS = dict(zip(protocol.ASSETS, (101, 102, 103)))

def assets():
    return [{"name": name, "id": asset_id, "state": "uploaded",
             "url": "https://untrusted.invalid/ignored"} for name, asset_id in ASSET_IDS.items()]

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
            return dict(tag_name=tag, assets=assets(), **kwargs)
        releases = [release("v1.0.0"), release("ocean-prod-99-9"), release(TAG), release("ocean-prod-211-1", draft=True), release("ocean-prod-212-1", prerelease=True)]
        self.assertEqual(protocol.select_release(releases), (TAG, ASSET_IDS))
        releases.append({"tag_name": "ocean-prod-213-1", "assets": []})
        with self.assertRaisesRegex(protocol.ProtocolError, "incomplete"):
            protocol.select_release(releases)

    def test_reject_malformed_and_duplicate_asset_metadata(self):
        variants = [
            assets()[:-1], assets() + [assets()[0]], [None],
            [dict(assets()[0], id=True), *assets()[1:]],
            [dict(assets()[0], id=-1), *assets()[1:]],
            [dict(assets()[0], id="101"), *assets()[1:]],
            [dict(assets()[0], id=102), *assets()[1:]],
            [dict(assets()[0], state="new"), *assets()[1:]],
        ]
        for invalid in variants:
            with self.subTest(assets=invalid), self.assertRaises(protocol.ProtocolError):
                protocol.select_release([{"tag_name": TAG, "assets": invalid}])

    def test_download_retries_and_cleans_partial_bytes(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "asset"
            outcomes = [(28, b"000"), (22, b"503"), (0, b"200")]
            def command(args, **kwargs):
                self.assertFalse(target.exists())
                self.assertEqual(args[:2], ["curl", "-q"])
                self.assertIn("Accept: application/octet-stream", args)
                self.assertEqual(args[-1], pull.ASSET_API + "101")
                self.assertEqual(kwargs["timeout"], 32)
                code, status = outcomes.pop(0)
                target.write_bytes(b"partial" if code else b"valid")
                return subprocess.CompletedProcess(args, code, stdout=status, stderr=b"secret redirect URL")
            logs = io.StringIO()
            with patch.object(pull.subprocess, "run", side_effect=command) as run, patch.object(pull.time, "sleep") as sleep, redirect_stderr(logs):
                pull.download(pull.ASSET_API + "101", target, 8192, stage=protocol.ASSETS[0], binary=True)
            self.assertEqual(run.call_count, 3)
            self.assertEqual(sleep.call_count, 2)
            self.assertEqual(target.read_bytes(), b"valid")
            self.assertIn("http=503 curl=22", logs.getvalue())
            self.assertNotIn("secret redirect URL", logs.getvalue())

    def test_download_fails_closed_and_bounds_retries(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "asset"
            for code, http, size, attempts in [(22, b"404", 0, 1), (60, b"000", 0, 1),
                                               (63, b"200", 0, 1), (0, b"200", 0, 1),
                                               (0, b"200", 9, 1), (22, b"429", 0, 3),
                                               (28, b"000", 1, 3)]:
                def command(args, **kwargs):
                    target.write_bytes(b"x" * size)
                    return subprocess.CompletedProcess(args, code, stdout=http, stderr=b"private")
                with self.subTest(code=code, http=http, size=size), patch.object(pull.subprocess, "run", side_effect=command) as run, patch.object(pull.time, "sleep"), redirect_stderr(io.StringIO()):
                    with self.assertRaisesRegex(protocol.ProtocolError, f"stage=release-list http={int(http):03d} curl={code}"):
                        pull.download(pull.API, target, 8, stage="release-list")
                    self.assertEqual(run.call_count, attempts)
                    self.assertFalse(target.exists())

    def test_optional_api_auth_is_scoped_and_not_in_argv_or_logs(self):
        token = "ghs_test_only_123"
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "asset"
            def command(args, **kwargs):
                self.assertEqual(args[-2], "@-")
                self.assertIn("--location", args)
                self.assertNotIn("--location-trusted", args)
                self.assertNotIn(token, " ".join(args))
                self.assertNotIn(token, str(kwargs["env"]))
                self.assertEqual(kwargs["input"], ("Authorization: Bearer " + token + "\n").encode())
                target.write_bytes(b"valid")
                return subprocess.CompletedProcess(args, 0, stdout=b"200", stderr=b"")
            with patch.dict(os.environ, {"OCEAN_RELEASE_API_TOKEN": token}), patch.object(pull.subprocess, "run", side_effect=command) as run:
                pull.download(pull.ASSET_API + "101", target, 8192, stage="asset", binary=True)
                self.assertEqual(run.call_count, 1)
                with self.assertRaisesRegex(protocol.ProtocolError, "outside repository API"):
                    pull.download("https://example.invalid/file", target, 8192, stage="asset")
                self.assertEqual(run.call_count, 1)
            with patch.dict(os.environ, {"OCEAN_RELEASE_API_TOKEN": "bad\nheader"}), patch.object(pull.subprocess, "run") as run:
                with self.assertRaisesRegex(protocol.ProtocolError, "invalid release API token"):
                    pull.download(pull.API, target, 8192, stage="release-list")
                run.assert_not_called()
            logs = io.StringIO()
            with patch.dict(os.environ, {"OCEAN_RELEASE_API_TOKEN": token}), patch.object(pull.subprocess, "run", return_value=subprocess.CompletedProcess([], 22, stdout=b"403", stderr=token.encode())), redirect_stderr(logs):
                with self.assertRaisesRegex(protocol.ProtocolError, "http=403") as error:
                    pull.download(pull.API, target, 8192, stage="release-list")
                self.assertNotIn(token, str(error.exception) + logs.getvalue())

    def test_bearer_token_accepts_opaque_variable_length_credentials(self):
        # Synthetic examples only, including a JWT-shaped token well over the old cap.
        valid = ["ghs_legacy_123", "ghs_123_eyJhbGciOiJSUzI1NiJ9." + "a" * 640 + ".signature",
                 "opaque._~+/-==", "x" * 4096]
        invalid = ["bad\rheader", "bad\nheader", "bad\r\nX-Test: yes", "bad\tvalue",
                   "bad value", "bad\x00value", "badé", "bad=value", "=padding", "bad:header"]
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "asset"
            for token in valid:
                def command(args, **kwargs):
                    self.assertNotIn(token, args)
                    self.assertEqual(kwargs["input"], ("Authorization: Bearer " + token + "\n").encode("ascii"))
                    target.write_bytes(b"valid")
                    return subprocess.CompletedProcess(args, 0, stdout=b"200", stderr=b"")
                with self.subTest(length=len(token)), patch.dict(os.environ, {"OCEAN_RELEASE_API_TOKEN": token}), patch.object(pull.subprocess, "run", side_effect=command) as run:
                    pull.download(pull.API + "?per_page=100", target, 8192, stage="release-list")
                    run.assert_called_once()
            for token in invalid:
                # NUL cannot be inserted in a real process environment; mock getenv.
                with self.subTest(invalid=repr(token)), patch.object(pull.os.environ, "get", return_value=token), patch.object(pull.subprocess, "run") as run:
                    with self.assertRaisesRegex(protocol.ProtocolError, "invalid release API token"):
                        pull.download(pull.API + "?per_page=100", target, 8192, stage="release-list")
                    run.assert_not_called()

    def test_default_api_download_is_anonymous(self):
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {"OCEAN_RELEASE_API_TOKEN": ""}):
            target = Path(directory) / "asset"
            def command(args, **kwargs):
                self.assertNotIn("@-", args)
                self.assertNotIn("input", kwargs)
                target.write_bytes(b"valid")
                return subprocess.CompletedProcess(args, 0, stdout=b"200", stderr=b"")
            with patch.object(pull.subprocess, "run", side_effect=command):
                pull.download(pull.API, target, 8192, stage="release-list")

    def test_replay_and_attempt_order(self):
        self.assertFalse(pull.check_sequence(TAG, (210, 1)))
        self.assertFalse(pull.check_sequence("ocean-prod-209-9", (210, 1)))
        self.assertTrue(pull.check_sequence("ocean-prod-210-2", (210, 1)))
        self.assertTrue(pull.check_sequence("ocean-prod-211-1", (210, 9)))

    def test_compare_blocks_downgrade_and_divergence(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            for status in ("behind", "diverged", "ahead"):
                def download(url, target, limit, **kwargs):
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
            def download(url, target, limit, **kwargs):
                name = next(name for name, asset_id in ASSET_IDS.items() if url == pull.ASSET_API + str(asset_id))
                self.assertEqual(kwargs, {"stage": name, "binary": True})
                target.write_bytes((source / name).read_bytes())
            with patch.object(pull, "discover", return_value=(TAG, ASSET_IDS)), patch.object(pull, "download", side_effect=download), patch.object(pull.subprocess, "run", wraps=subprocess.run) as run:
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
