import os
import tempfile
import unittest
from pathlib import Path
from harborVerifier import snapshot, write_evidence


class SnapshotTests(unittest.TestCase):
    def test_regular_and_unsafe_entries(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            directory = root / "app"
            directory.mkdir()
            candidate = directory / "solution.cjs"
            candidate.write_bytes(b"module.exports = 1")
            self.assertEqual(snapshot(root, candidate), b"module.exports = 1")
            link = directory / "link"
            link.symlink_to(candidate)
            with self.assertRaises((OSError, RuntimeError)):
                snapshot(root, link)
            alias = root / "alias"
            alias.symlink_to(directory, target_is_directory=True)
            with self.assertRaises((OSError, RuntimeError)):
                snapshot(root, alias / candidate.name)
            hard = directory / "hard"
            os.link(candidate, hard)
            with self.assertRaises(RuntimeError):
                snapshot(root, candidate)
            hard.unlink()
            candidate.write_bytes(b"x" * 65537)
            with self.assertRaises(RuntimeError):
                snapshot(root, candidate)
            fifo = directory / "fifo"
            os.mkfifo(fifo)
            with self.assertRaises(RuntimeError):
                snapshot(root, fifo)

    def test_no_reward_redirect_or_overwrite(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            reward = root / "ocean-oracle.json"
            sentinel = root / "sentinel"
            sentinel.write_text("untouched")
            reward.symlink_to(sentinel)
            with self.assertRaises(OSError):
                write_evidence(root, {"reward": 1})
            self.assertEqual(sentinel.read_text(), "untouched")
            reward.unlink()
            write_evidence(root, {"reward": 0})
            with self.assertRaises(FileExistsError):
                write_evidence(root, {"reward": 1})
            self.assertEqual(reward.read_text(), '{"reward": 0}')
