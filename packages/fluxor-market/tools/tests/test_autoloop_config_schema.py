"""The shipped autoloop interval uses the runtime's positive numeric contract (JAVA-2851)."""

import sys
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "tools"))
import marketplace  # noqa: E402

SKILL = REPO / "skills" / "autoloop"


class AutoloopConfigSchemaTest(unittest.TestCase):
    def errors(self, config):
        return marketplace.SchemaStore(SKILL).validate(config, "config.schema.json")

    def test_positive_intervals_including_fractions_are_accepted(self):
        for minutes in (30, 0.5, 0.000001):
            with self.subTest(minutes=minutes):
                self.assertEqual(self.errors({"envCheckMinutes": minutes}), [])

    def test_zero_negative_and_nonnumeric_intervals_are_rejected(self):
        for minutes in (0, -1, "30", True, None, {}, []):
            with self.subTest(minutes=minutes):
                self.assertTrue(self.errors({"envCheckMinutes": minutes}))

    def test_omitting_the_interval_keeps_the_default(self):
        self.assertEqual(self.errors({}), [])

    def test_unknown_keys_are_still_rejected(self):
        self.assertTrue(self.errors({"envCheckMinute": 30}))

    def test_the_shipped_schema_uses_only_enforced_keywords(self):
        store = marketplace.SchemaStore(SKILL)
        self.assertEqual(marketplace.unsupported_keywords(store.load("config.schema.json")), [])


if __name__ == "__main__":
    unittest.main()
