"""The URL audit reads the document title only, never an inline SVG label.

Run from the repository root:
    python3 -m unittest discover -s packages/fluxor-market/skills/product-hunt-launch-readiness/tests
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import audit_url  # noqa: E402


def title_of(html: str) -> str:
    parser = audit_url.PageParser()
    parser.feed(html)
    return audit_url.norm(parser.title)


class DocumentTitleTest(unittest.TestCase):
    def test_svg_labels_after_the_head_title_are_ignored(self):
        html = (
            "<html><head><title>Acme: a short title</title></head><body>"
            "<svg><title>Refine: 3 sides</title></svg>"
            "<svg><title>To do: 4 sides</title></svg></body></html>"
        )
        self.assertEqual(title_of(html), "Acme: a short title")

    def test_svg_label_before_the_document_title_is_not_taken_for_it(self):
        html = "<body><svg><title>Sprite</title></svg></body><title>Acme</title>"
        self.assertEqual(title_of(html), "Acme")

    def test_only_the_first_title_outside_svg_counts(self):
        html = "<title>First</title><body><title>Second</title></body>"
        self.assertEqual(title_of(html), "First")

    def test_self_closing_svg_does_not_swallow_the_title(self):
        html = "<body><svg/><title>Acme</title></body>"
        self.assertEqual(title_of(html), "Acme")


if __name__ == "__main__":
    unittest.main()
