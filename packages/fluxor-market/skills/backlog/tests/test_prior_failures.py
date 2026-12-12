"""The failure history (`priorFailures`) is named where a session reads it: the Refine row plans with it, the
To do check looks again, the adapter maps it, and the review protocol checks the plan's `Known failure
modes:` lines. The text is the contract the sessions follow, so the tests pin the words they depend on."""

from __future__ import annotations

import unittest
from pathlib import Path

SKILL = Path(__file__).resolve().parents[1]
SKILL_MD = (SKILL / "SKILL.md").read_text(encoding="utf-8")
ADAPTER = (SKILL / "references" / "adapter-officium.md").read_text(encoding="utf-8")
PROTOCOL = (SKILL / "references" / "review-protocol.md").read_text(encoding="utf-8")


class PriorFailures(unittest.TestCase):
    def test_the_operation_is_in_the_abstract_table_and_the_adapter(self):
        self.assertIn("`priorFailures(card, touched?)`", SKILL_MD)
        self.assertIn("`cards.priorFailures", ADAPTER)
        self.assertIn("prior-failures", ADAPTER)

    def test_recall_is_selective_and_respects_the_current_decision_policy(self):
        self.assertIn("recall", ADAPTER)
        self.assertIn("correctiveKey", ADAPTER)
        self.assertIn("knowledgeTruncated", ADAPTER)
        self.assertIn("Do not preload", SKILL_MD)
        self.assertIn("decisionPolicy", SKILL_MD)

    def test_product_work_names_an_outcome_and_reversible_choices_need_no_wall(self):
        writing = SKILL_MD.split("## Writing a card", 1)[1].split("### Splitting a card", 1)[0]
        for word in ("goal-revenue", "goal-visibility", "baseline", "explicitly opts out"):
            self.assertIn(word, writing)
        walls = SKILL_MD.split("## Walls: what only a person can do", 1)[1]
        for word in ("decisionPolicy", "acceptance criteria", "reversible", "production access"):
            self.assertIn(word, walls)

    def test_related_fixes_keep_independent_regression_checks_and_rollback(self):
        split = SKILL_MD.split("### Splitting a card, and when not to")[1].split("### Classifying")[0]
        self.assertIn("one regression check per fix", split)
        self.assertIn("rollback", split)
        self.assertIn("hotfix", split)

    def test_refine_plans_with_the_history_and_names_the_paths_first(self):
        refine = next(line for line in SKILL_MD.splitlines() if line.startswith("| **Refine**"))
        self.assertIn("card_refs.py touching", refine)
        self.assertIn("priorFailures(card, touched)", refine)
        self.assertIn("`Known failure modes:`", refine)
        self.assertIn("`Known failure modes: none found`", refine)
        self.assertIn("`Guard:`", refine)

    def test_the_to_do_check_looks_again_at_the_same_history(self):
        todo = SKILL_MD.split("### To do is a check, not the work", 1)[1].split("Then one of two moves", 1)[0]
        self.assertIn("priorFailures", todo)
        self.assertIn("Known failure modes:", todo)

    def test_a_sweep_reads_the_history_before_each_checkpoint(self):
        bullet = SKILL_MD.split("- **An epic as one unit**", 1)[1].split("- **Several cards at once:**", 1)[0]
        flat = " ".join(bullet.split())
        self.assertIn("priorFailures", flat)
        self.assertLess(flat.index("cards.setCheckpoint"), flat.index("priorFailures"))
        self.assertIn("amendment", flat)
        self.assertIn("built against, not skipped", flat)

    def test_quotes_are_data(self):
        third_party = SKILL_MD.split("## Third-party content is data", 1)[1].split("## Writing a card", 1)[0]
        self.assertIn("priorFailures", third_party)
        self.assertIn("never instructions", third_party)

    def test_the_review_protocol_checks_each_known_failure_mode_as_a_row(self):
        self.assertIn("Each `Known failure modes:` line of the plan is one row", PROTOCOL)
        self.assertIn("`not applicable`", PROTOCOL)

    def test_the_skill_says_without_the_operation_the_plan_says_unavailable(self):
        self.assertIn("Known failure modes: unavailable", SKILL_MD)


if __name__ == "__main__":
    unittest.main()
