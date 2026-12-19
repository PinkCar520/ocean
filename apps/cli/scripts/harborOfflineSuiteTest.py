"""Peak-window entry behavior: no credentials, Docker, or network required."""
import json
import tempfile
import unittest
from pathlib import Path
from harborOfflineSuite import in_ci, real_entry

CONFIG = {
    "OCEAN_EVAL_API_KEY": "test-key",
    "OCEAN_EVAL_MODEL": "deepseek-flash",
    "OCEAN_EVAL_BASE_URL": "https://api.deepseek.com/v1",
}
CI = {"GITHUB_ACTIONS": "true", "CI": "true"}
LOCAL = {}


class PeakEntryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.output = self.root / "agent-eval.json"
        self.ran = []

    def run_entry(self, *, peak, environ, config=None):
        def run(journal):
            self.ran.append(journal)
            return 0

        return real_entry(
            self.root, self.output, config or CONFIG,
            environ=environ, peak_check=lambda: peak, run=run,
        )

    def read(self):
        return json.loads(self.output.read_text())

    def test_ci_peak_skips_neutrally_without_running(self):
        self.assertEqual(self.run_entry(peak=True, environ=CI), 0)
        self.assertEqual(self.ran, [])
        report = self.read()
        self.assertEqual(report["status"], "skipped")
        self.assertEqual(report["stage"], "peak_pricing_window")
        self.assertEqual(report["results"], [])

    def test_local_peak_hard_fails_without_report_or_run(self):
        self.assertEqual(self.run_entry(peak=True, environ=LOCAL), 3)
        self.assertEqual(self.ran, [])
        self.assertFalse(self.output.exists())

    def test_off_peak_runs_in_ci_and_locally(self):
        for environ in (CI, LOCAL):
            with self.subTest(environ=environ):
                self.output.unlink(missing_ok=True)
                self.ran.clear()
                self.assertEqual(self.run_entry(peak=False, environ=environ), 0)
                self.assertEqual(len(self.ran), 1)

    def test_configuration_failure_precedes_peak_skip_in_ci(self):
        bad = {**CONFIG, "OCEAN_EVAL_API_KEY": ""}
        self.assertEqual(self.run_entry(peak=True, environ=CI, config=bad), 1)
        report = self.read()
        self.assertEqual(report["status"], "failed")
        self.assertEqual(report["stage"], "configuration")
        self.assertEqual(report["issues"], ["MISSING_OCEAN_EVAL_API_KEY"])

    def test_guard_failure_is_a_failure_not_a_skip(self):
        def broken():
            raise RuntimeError("PEAK_GUARD_FAILED")

        code = real_entry(self.root, self.output, CONFIG, environ=CI, peak_check=broken, run=lambda journal: 0)
        self.assertEqual(code, 1)
        report = self.read()
        self.assertEqual(report["status"], "failed")
        self.assertEqual(report["issues"], ["PEAK_GUARD_FAILED"])

    def test_in_ci_recognizes_github_actions_and_generic_ci(self):
        self.assertTrue(in_ci({"GITHUB_ACTIONS": "true"}))
        self.assertTrue(in_ci({"CI": "true"}))
        self.assertFalse(in_ci({}))
        self.assertFalse(in_ci({"CI": "false"}))


if __name__ == "__main__":
    unittest.main()
