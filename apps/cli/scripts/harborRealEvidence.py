"""Trusted host-only atomic evidence for one real-model evaluation invocation."""
import asyncio
import json
import os
import signal
import tempfile
from pathlib import Path

TASKS = ("bug-fix", "feature")


def atomic_report(path, report, *, initial=False):
    # Publish only a complete JSON document. First publication cannot overwrite
    # an existing invocation (including an interrupted or successful one).
    path = Path(path)
    fd, temporary = tempfile.mkstemp(prefix=".ocean-eval-", dir=path.parent)
    try:
        with os.fdopen(fd, "w") as stream:
            json.dump(report, stream, indent=2)
            stream.flush()
            os.fsync(stream.fileno())
        if initial:
            os.link(temporary, path)
        else:
            os.replace(temporary, path)
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        Path(temporary).unlink(missing_ok=True)


class RealJournal:
    def __init__(self, path):
        self.path = Path(path)
        self.data = {
            "schemaVersion": 1, "mode": "real", "usageKind": "actual",
            "status": "running", "stage": "harbor_setup_or_execution",
            "cleanupVerified": False, "total": len(TASKS), "passed": 0,
            "attempts": [{"id": task, "status": "not_started"} for task in TASKS],
            "results": [],
        }
        atomic_report(self.path, self.data, initial=True)

    def save(self):
        atomic_report(self.path, self.data)

    def begin(self, task):
        attempt = next(a for a in self.data["attempts"] if a["id"] == task)
        if attempt["status"] != "not_started" or any(a["status"] == "running" for a in self.data["attempts"]):
            raise RuntimeError("Invalid attempt transition")
        attempt["status"] = "running"
        # A hard kill after this point leaves an explicitly unresolved attempt.
        self.save()

    def account(self, task, accounting):
        if accounting:
            attempt = next(a for a in self.data["attempts"] if a["id"] == task)
            if attempt["status"] != "running":
                raise RuntimeError("Invalid accounting transition")
            attempt["hostAccounting"] = accounting
            self.save()

    def complete(self, result):
        attempt = next(a for a in self.data["attempts"] if a["id"] == result["id"])
        if attempt["status"] != "running" or type(result["passed"]) is not bool:
            raise RuntimeError("Invalid result transition")
        attempt["status"] = "completed"
        attempt["passed"] = result["passed"]
        self.data["results"].append(result)
        self.data["passed"] = sum(r["passed"] for r in self.data["results"])
        self.save()

    def finish(self, report):
        if not all(a["status"] == "completed" for a in self.data["attempts"]):
            raise RuntimeError("Missing completed attempts")
        if report["results"] != self.data["results"] or report["passed"] != self.data["passed"] or report["cleanupVerified"] is not True:
            raise RuntimeError("Final evidence mismatch")
        self.data.update(report)
        self.data.update({"status": "success" if self.data["passed"] == len(TASKS) else "failed", "stage": "complete"})
        self.save()

    def fail(self, code, *, interrupted=False):
        # Never replace completed evidence with an empty failure report.
        for attempt in self.data["attempts"]:
            if attempt["status"] == "running":
                attempt["status"] = "interrupted" if interrupted else "outcome_unknown"
        self.data.update({"status": "interrupted" if interrupted else "failed",
                          "cleanupVerified": False, "issues": [code]})
        self.save()


async def supervise_real(journal, operation):
    """Convert the first OS signal into one cooperative cancellation."""
    loop = asyncio.get_running_loop()
    running = asyncio.current_task()
    received = None

    def stop(sig):
        nonlocal received
        if received is None:
            received = sig
            running.cancel()

    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, stop, sig)
    try:
        return await operation()
    except (asyncio.CancelledError, Exception):
        # Cleanup may itself raise; retain the signal classification if set.
        if received is not None:
            code = "HARBOR_INTERRUPTED_" + received.name
            journal.fail(code, interrupted=True)
            print("Real-model evaluation interrupted [" + code + "]", flush=True)
            return 128 + received.value
        journal.fail("HARBOR_INFRASTRUCTURE_FAILED")
        print("Real-model evaluation blocked [HARBOR_INFRASTRUCTURE_FAILED]", flush=True)
        return 1
    finally:
        for sig in (signal.SIGINT, signal.SIGTERM):
            loop.remove_signal_handler(sig)
