"""Validate exact version lock and reject drift without installing packages."""
import unittest
from harborInstall import LOCK, parse_lock, verify_versions


class DependencyLockTests(unittest.TestCase):
    def setUp(self):
        self.raw = "harbor==0.28.0\nExample_Pkg==1.2.3\n"
        self.pins = parse_lock(self.raw)

    def test_actual_lock(self):
        pins = parse_lock(LOCK.read_text())
        self.assertEqual(pins["harbor"], "0.28.0")
        self.assertEqual(len(pins), 114)

    def test_normalized_exact_match_excludes_pip_only(self):
        verify_versions(self.pins, [("harbor", "0.28.0"), ("example-pkg", "1.2.3"), ("pip", "24.0")])

    def test_reject_unpinned_and_duplicate_requirements(self):
        for suffix in ("other>=1", "other @ https://example.invalid/wheel", "--extra-index-url https://example.invalid",
                       "example-pkg==1.2.3", "pip==24.0"):
            with self.subTest(suffix=suffix), self.assertRaises(ValueError):
                parse_lock(self.raw + suffix + "\n")

    def test_missing_distribution(self):
        with self.assertRaisesRegex(RuntimeError, "missing=.*example-pkg"):
            verify_versions(self.pins, [("harbor", "0.28.0")])

    def test_extra_distribution(self):
        with self.assertRaisesRegex(RuntimeError, "extra=.*unknown"):
            verify_versions(self.pins, list(self.pins.items()) + [("unknown", "1")])

    def test_version_drift(self):
        with self.assertRaisesRegex(RuntimeError, "version=.*example-pkg"):
            verify_versions(self.pins, [("harbor", "0.28.0"), ("example-pkg", "1.2.4")])

    def test_duplicate_metadata(self):
        with self.assertRaisesRegex(RuntimeError, "Duplicate installed distribution"):
            verify_versions(self.pins, list(self.pins.items()) + [("Example_Pkg", "1.2.3")])
