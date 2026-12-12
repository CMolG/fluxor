"""The systema skill's config schema, applied with the market's own validator (JAVA-2730).

Run: python3 -m unittest discover -s tools/tests
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "tools"))
import marketplace  # noqa: E402

SKILL = REPO / "skills" / "systema"


class SystemaConfigSchemaTest(unittest.TestCase):
    def errors(self, coverage: dict) -> list[str]:
        return marketplace.SchemaStore(SKILL).validate({"coverage": coverage}, "config.schema.json")

    def test_a_positive_e2e_budget_is_accepted(self):
        self.assertEqual(self.errors({"e2eBudgetMinutes": 20}), [])
        self.assertEqual(self.errors({"budgetMinutes": 30, "e2eBudgetMinutes": 1.5}), [])

    def test_a_budget_below_one_or_not_a_number_is_rejected(self):
        self.assertTrue(self.errors({"e2eBudgetMinutes": 0}))
        self.assertTrue(self.errors({"e2eBudgetMinutes": "20"}))

    def test_an_unknown_coverage_key_still_fails(self):
        self.assertTrue(self.errors({"e2eBudgetMinute": 20}))


if __name__ == "__main__":
    unittest.main()
