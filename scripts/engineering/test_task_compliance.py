"""Exercise the exact workflow validator with isolated GitHub API responses."""
import contextlib
import io
import json
import os
from pathlib import Path
import unittest
from unittest.mock import mock_open, patch
import urllib.error

WORKFLOW = Path(__file__).resolve().parents[2] / ".github/workflows/task-compliance.yml"
source = WORKFLOW.read_text(encoding="utf-8")
START = "          python3 - <<'PY'\n"
END = "\n          PY"
validator = source.split(START, 1)[1].split(END, 1)[0]
script = compile("\n".join(line[10:] for line in validator.splitlines()), str(WORKFLOW), "exec")

class TaskComplianceTest(unittest.TestCase):
    def run_validator(self, body, issue=None, error=None):
        env = {
            "GITHUB_EVENT_PATH": "/unused/event.json",
            "GITHUB_API_URL": "https://api.github.com",
            "GITHUB_REPOSITORY": "example/ocean",
            "GH_TOKEN": "fake-test-token",
        }
        output = io.StringIO()
        with patch.dict(os.environ, env, clear=True), \
             patch("builtins.open", mock_open(read_data=json.dumps({"pull_request": {"body": body}}))), \
             patch("urllib.request.urlopen", side_effect=error) as request, \
             contextlib.redirect_stdout(output):
            request.return_value.__enter__.return_value = io.StringIO(json.dumps(issue or {}))
            status = 0
            try:
                exec(script, {"__name__": "__main__"})
            except SystemExit as exc:
                status = exc.code
            return status, output.getvalue(), request

    def test_open_issue(self):
        status, output, request = self.run_validator("## Task\n\nTask: #105\n", {"state": "open"})
        self.assertEqual(status, 0)
        self.assertIn("Verified open same-repository task issue #105.", output)
        request.assert_called_once()
        self.assertEqual(request.call_args.args[0].full_url, "https://api.github.com/repos/example/ocean/issues/105")
        self.assertEqual(request.call_args.kwargs["timeout"], 20)

    def test_invalid_references(self):
        for body in [None, "", "Task: #", "Task: #0", "Task: #105\nTask: #106", "Task: other/repo#105", "Task: https://github.com/other/repo/issues/105"]:
            with self.subTest(body=body):
                status, _, request = self.run_validator(body, {"state": "open"})
                self.assertEqual(status, 1)
                request.assert_not_called()

    def test_closed_issue_and_pr(self):
        for issue in [{"state": "closed"}, {"state": "open", "pull_request": {}}, {}]:
            with self.subTest(issue=issue):
                status, _, _ = self.run_validator("Task: #105", issue)
                self.assertEqual(status, 1)

    def test_api_failure(self):
        for error in [urllib.error.HTTPError("https://api.github.com", 404, "Not found", {}, None),
                      urllib.error.HTTPError("https://api.github.com", 403, "Forbidden", {}, None),
                      urllib.error.URLError("unavailable"), TimeoutError()]:
            with self.subTest(error=error):
                status, _, _ = self.run_validator("Task: #105", error=error)
                self.assertEqual(status, 1)

if __name__ == "__main__":
    unittest.main()
