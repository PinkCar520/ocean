import base64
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
import deployment_outbox as outbox
import deployment_reporter as reporter
import github_deployments as github

A, B, C = "a" * 40, "b" * 40, "c" * 40
T1, T2, T3 = "ocean-prod-215-1", "ocean-prod-216-1", "ocean-prod-217-1"

def event(tag=T1, revision=A, phase="deploying"):
    return {"tag": tag, "revision": revision, "status": phase,
            "updated_at": "2026-11-29T15:30:28+00:00"}

class FakeClient:
    def __init__(self):
        self.objects = {}
        self.statuses = []
        self.create_calls = 0
        self.status_calls = 0
        self.create_error = None
        self.status_error = None
        self.lose_create_response = False
        self.lose_status_response = False

    def find(self, tag, revision):
        return self.objects.get((tag, revision))

    def create(self, tag, revision):
        self.create_calls += 1
        if self.create_error:
            raise self.create_error
        identity = (tag, revision)
        if identity in self.objects:
            raise AssertionError("duplicate remote deployment")
        self.objects[identity] = len(self.objects) + 1
        if self.lose_create_response:
            self.lose_create_response = False
            raise github.ApiError()
        return self.objects[identity]

    def has_status(self, target, state, description):
        return (target, state, description) in self.statuses

    def set_status(self, target, state, description):
        self.status_calls += 1
        if self.status_error:
            raise self.status_error
        self.statuses.append((target, state, description))
        if self.lose_status_response:
            self.lose_status_response = False
            raise github.ApiError()

class OutboxTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.config = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def local(self, tag=T1, revision=A, phase="deploying"):
        outbox.atomic_json(self.config / "deployment-status.json", event(tag, revision, phase))
        outbox.atomic_json(self.config / "last-attempted-release.json", {"tag": tag, "revision": revision})
        outbox.atomic_json(self.config / "current-release.json", {"project": "ocean", "revision": revision})

    def test_idempotent_events_and_numeric_order(self):
        outbox.record(self.config, event(T2, B, "healthy"))
        outbox.record(self.config, event())
        outbox.record(self.config, event())
        outbox.record(self.config, event(phase="failed"))
        self.assertEqual([(e["tag"], e["status"]) for e in outbox.events(self.config)],
                         [(T1, "deploying"), (T1, "failed"), (T2, "healthy")])
        with self.assertRaises(ValueError):
            outbox.record(self.config, event(phase="healthy"))
        with self.assertRaises(Exception):
            outbox.record(self.config, event("../outside"))

    def test_recover_terminal_after_status_write_and_interrupted_without_false_success(self):
        self.local(phase="healthy")
        outbox.recover_when_idle(self.config)
        self.assertEqual([e["status"] for e in outbox.events(self.config)], ["healthy"])
        self.local(T2, B)
        outbox.atomic_json(self.config / "deployment-pending.json", {"candidate": B})
        outbox.recover_when_idle(self.config)
        outbox.recover_when_idle(self.config)
        self.assertEqual([e["status"] for e in outbox.events(self.config)], ["healthy", "deploying", "interrupted"])
        self.assertEqual(outbox.read(self.config / "deployment-status.json")["status"], "deploying")

    def test_active_controller_is_not_marked_interrupted(self):
        import fcntl
        self.local()
        for lockname in ("poll.lock", "deploy.lock"):
            with (self.config / lockname).open("a") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                outbox.recover_when_idle(self.config)
                self.assertEqual(outbox.events(self.config), [])

    def test_unverified_current_revision_is_not_reported_healthy(self):
        self.local(phase="healthy")
        outbox.atomic_json(self.config / "current-release.json", {"project": "ocean", "revision": B})
        outbox.recover_when_idle(self.config)
        self.assertEqual(outbox.events(self.config), [])

    def test_poller_reporting_failure_does_not_break_authoritative_status(self):
        spec = importlib.util.spec_from_file_location("pull_reporter_test", Path(__file__).with_name("production-pull.py"))
        pull = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(pull)
        config = self.config / "config"
        config.mkdir()
        with patch.object(pull, "ROOT", self.config), patch.object(pull, "record", side_effect=OSError("private")):
            pull.status("healthy", T1, A)
        self.assertEqual(outbox.read(config / "deployment-status.json")["status"], "healthy")
        self.assertEqual(outbox.read(config / "deployment-status.json")["revision"], A)

class ReporterTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.config = Path(self.tmp.name)
        self.client = FakeClient()

    def tearDown(self):
        self.tmp.cleanup()

    def add(self, tag, rev, *phases):
        for phase in phases:
            outbox.record(self.config, event(tag, rev, phase))

    def state(self):
        return reporter.load_state(outbox.directory(self.config) / "reporter-state.json")

    def test_success_failure_rollback_and_new_success(self):
        self.add(T1, A, "deploying", "healthy")
        self.add(T2, B, "deploying", "failed")
        reporter.sync(self.config, self.client)
        self.assertEqual(self.state()["active"], T1)
        self.assertFalse(any(s[1] == "inactive" for s in self.client.statuses))
        self.add(T3, C, "deploying", "healthy")
        reporter.sync(self.config, self.client)
        self.assertEqual(self.state()["active"], T3)
        self.assertIn((1, "inactive", "Ocean superseded by " + T3), self.client.statuses)
        self.assertNotIn((2, "inactive", "Ocean superseded by " + T3), self.client.statuses)
        calls = self.client.create_calls, self.client.status_calls
        reporter.sync(self.config, self.client)
        self.assertEqual((self.client.create_calls, self.client.status_calls), calls)

    def test_lost_create_response_recovers_by_stable_identity_after_restart(self):
        self.add(T1, A, "deploying", "healthy")
        self.client.lose_create_response = True
        with self.assertRaises(github.ApiError):
            reporter.sync(self.config, self.client)
        self.assertTrue(self.state()["attempts"][T1]["create_pending"])
        reporter.sync(self.config, self.client)
        self.assertEqual(self.client.create_calls, 1)
        self.assertEqual(self.state()["active"], T1)

    def test_lost_status_response_recovers_without_duplicate(self):
        self.add(T1, A, "deploying", "healthy")
        self.client.lose_status_response = True
        with self.assertRaises(github.ApiError):
            reporter.sync(self.config, self.client)
        self.assertIsNotNone(self.state()["attempts"][T1]["pending_status"])
        reporter.sync(self.config, self.client)
        self.assertEqual(self.client.status_calls, 2)
        self.assertEqual(self.state()["active"], T1)

    def test_ambiguous_missing_create_blocks_blind_retry_and_later_events(self):
        self.add(T1, A, "deploying", "healthy")
        self.add(T2, B, "deploying", "healthy")
        self.client.create_error = github.ApiError()
        with self.assertRaises(github.ApiError):
            reporter.sync(self.config, self.client)
        self.client.create_error = None
        with self.assertRaisesRegex(RuntimeError, "uncertain deployment creation"):
            reporter.sync(self.config, self.client)
        self.assertEqual(self.client.create_calls, 1)
        self.assertNotIn(T2, self.state()["attempts"])

    def test_definite_rate_limit_retries_without_event_loss(self):
        self.add(T1, A, "deploying", "healthy")
        self.client.create_error = github.ApiError(429)
        with self.assertRaises(github.ApiError):
            reporter.sync(self.config, self.client)
        self.assertFalse(self.state()["attempts"][T1]["create_pending"])
        self.client.create_error = None
        reporter.sync(self.config, self.client)
        self.assertEqual(self.state()["active"], T1)

    def test_lost_inactive_response_is_recovered_without_new_success_write(self):
        self.add(T1, A, "healthy")
        reporter.sync(self.config, self.client)
        self.add(T2, B, "healthy")
        original = self.client.set_status
        def fail_inactive(target, state, description):
            original(target, state, description)
            if state == "inactive":
                raise github.ApiError()
        with patch.object(self.client, "set_status", side_effect=fail_inactive):
            with self.assertRaises(github.ApiError):
                reporter.sync(self.config, self.client)
        count = self.client.status_calls
        reporter.sync(self.config, self.client)
        self.assertEqual(self.client.status_calls, count)
        self.assertEqual(self.state()["active"], T2)

class GitHubTests(unittest.TestCase):
    def test_real_rsa_jwt_and_scoped_installation_token(self):
        with tempfile.TemporaryDirectory() as tmp:
            key, pub, sig = (Path(tmp) / name for name in ("key.pem", "pub.pem", "sig"))
            subprocess.run(["openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048", "-out", str(key)], check=True, capture_output=True)
            subprocess.run(["openssl", "pkey", "-in", str(key), "-pubout", "-out", str(pub)], check=True, capture_output=True)
            raw = github.jwt("123", key, now=1000)
            head, claims, signature = raw.split(".")
            def decode(value):
                return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
            self.assertEqual(json.loads(decode(claims)), {"iat": 940, "exp": 1540, "iss": "123"})
            sig.write_bytes(decode(signature))
            subprocess.run(["openssl", "dgst", "-sha256", "-verify", str(pub), "-signature", str(sig)],
                           input=(head + "." + claims).encode(), check=True, capture_output=True)
            result = {"token": "ghs_123.header." + "a" * 640 + ".sig", "permissions": {"deployments": "write", "metadata": "read"},
                      "repositories": [{"full_name": "PinkCar520/ocean"}]}
            with patch.object(github, "request", return_value=result) as request:
                self.assertEqual(github.installation_token("123", 456, key), result["token"])
                args = request.call_args.args
                self.assertEqual(args[:2], ("POST", "/app/installations/456/access_tokens"))
                self.assertEqual(args[3], {"repositories": ["ocean"], "permissions": {"deployments": "write"}})
                result["permissions"]["contents"] = "write"
                with self.assertRaisesRegex(RuntimeError, "permissions"):
                    github.installation_token("123", 456, key)

    def test_create_exact_sha_without_merge_and_lookup_identity(self):
        client = github.Client("fake")
        with patch.object(client, "call", return_value={"id": 7, "sha": A, "environment": "production"}) as call:
            self.assertEqual(client.create(T1, A), 7)
            payload = call.call_args.args[2]
            self.assertEqual(payload["ref"], A)
            self.assertFalse(payload["auto_merge"])
            self.assertEqual(payload["required_contexts"], [])
            self.assertEqual(payload["payload"], github.marker(T1, A))
        row = {"id": 7, "sha": A, "environment": "production", "task": github.TASK, "payload": json.dumps(github.marker(T1, A))}
        with patch.object(client, "pages", return_value=iter([dict(row, task="deploy"), row])):
            self.assertEqual(client.find(T1, A), 7)
        with patch.object(client, "pages", return_value=iter([row, dict(row, id=8)])):
            with self.assertRaisesRegex(RuntimeError, "duplicate"):
                client.find(T1, A)

    def test_status_never_auto_inactivates_unrelated_records(self):
        client = github.Client("fake")
        with patch.object(client, "call", return_value={"state": "success", "description": "verified"}) as call:
            client.set_status(7, "success", "verified")
            self.assertFalse(call.call_args.args[2]["auto_inactive"])

if __name__ == "__main__":
    unittest.main()
