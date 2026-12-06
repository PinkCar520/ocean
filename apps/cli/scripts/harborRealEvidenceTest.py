"""No provider credentials, Docker, or external network required."""
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from harborRealEvidence import RealJournal

FIRST = {"id": "bug-fix", "passed": True, "cleanupVerified": True}
SECOND = {"id": "feature", "passed": False, "failure": {"code": "ORACLE_ASSERTION_FAILED"}}


class JournalTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / "result.json"

    def read(self):
        return json.loads(self.path.read_text())

    def test_completed_results_survive_infrastructure_failure(self):
        journal = RealJournal(self.path)
        journal.begin("bug-fix")
        journal.complete(FIRST)
        journal.begin("feature")
        journal.account("feature", {"requests": 1})
        journal.fail("HARBOR_INFRASTRUCTURE_FAILED")
        data = self.read()
        self.assertEqual(data["results"], [FIRST])
        self.assertEqual(data["passed"], 1)
        self.assertEqual(data["attempts"][1], {"id": "feature", "status": "outcome_unknown", "hostAccounting": {"requests": 1}})
        self.assertFalse(data["cleanupVerified"])

    def test_existing_evidence_cannot_be_overwritten(self):
        journal = RealJournal(self.path)
        journal.begin("bug-fix")
        before = self.path.read_bytes()
        with self.assertRaises(FileExistsError):
            RealJournal(self.path)
        self.assertEqual(self.path.read_bytes(), before)

    def test_completed_failure_is_not_an_infrastructure_failure(self):
        journal = RealJournal(self.path)
        journal.begin("bug-fix")
        journal.complete(FIRST)
        journal.begin("feature")
        journal.complete(SECOND)
        journal.finish({"results": [FIRST, SECOND], "passed": 1, "cleanupVerified": True})
        data = self.read()
        self.assertEqual(data["status"], "failed")
        self.assertEqual(data["stage"], "complete")
        self.assertEqual([a["status"] for a in data["attempts"]], ["completed", "completed"])

    def test_incomplete_attempt_cannot_finish(self):
        journal = RealJournal(self.path)
        journal.begin("bug-fix")
        journal.complete(FIRST)
        with self.assertRaises(RuntimeError):
            journal.finish({"results": [FIRST], "passed": 1, "cleanupVerified": True})

    def run_signal(self, sig):
        script = """
import asyncio, sys
from harborRealEvidence import RealJournal, supervise_real
journal = RealJournal(sys.argv[1])
async def work():
    journal.begin("bug-fix")
    journal.complete({"id":"bug-fix","passed":True})
    journal.begin("feature")
    try:
        await asyncio.Event().wait()
    finally:
        journal.account("feature", {"requests": 1})
sys.exit(asyncio.run(supervise_real(journal, work)))
"""
        proc = subprocess.Popen([sys.executable, "-c", script, str(self.path)],
                                env={**os.environ, "PYTHONPATH": str(Path(__file__).parent)},
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline:
                if self.path.exists() and self.read()["attempts"][1]["status"] == "running":
                    break
                if proc.poll() is not None:
                    self.fail("Child exited before signal")
                time.sleep(0.02)
            else:
                self.fail("Child did not enter active attempt")
            proc.send_signal(sig)
            out, err = proc.communicate(timeout=10)
            data = self.read()
            self.assertEqual(data["results"], [{"id":"bug-fix","passed":True}])
            self.assertEqual(data["passed"], 1)
            self.assertFalse(data["cleanupVerified"])
            if sig == signal.SIGKILL:
                self.assertEqual(proc.returncode, -sig)
                self.assertEqual(data["status"], "running")
                self.assertEqual(data["attempts"][1]["status"], "running")
            else:
                self.assertEqual(proc.returncode, 128 + sig, (out, err))
                self.assertEqual(data["status"], "interrupted")
                self.assertEqual(data["issues"], ["HARBOR_INTERRUPTED_" + sig.name])
                self.assertEqual(data["attempts"][1], {"id":"feature","status":"interrupted","hostAccounting":{"requests":1}})
            with self.assertRaises(FileExistsError):
                RealJournal(self.path)
        finally:
            if proc.poll() is None:
                proc.kill()
            proc.communicate(timeout=5)

    def test_sigint_preserves_evidence(self):
        self.run_signal(signal.SIGINT)

    def test_sigterm_preserves_evidence(self):
        self.run_signal(signal.SIGTERM)

    def test_sigkill_leaves_unresolved_attempt_not_success(self):
        self.run_signal(signal.SIGKILL)
