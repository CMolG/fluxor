# officium-refactor-tests: A Refactor Keeps Its Tests

The check that refuses a card's move to review is not running in this client, so run it yourself.
Before you move a `refactor` card to review, run the backlog skill's
`scripts/refactor_tests.py check --card <KEY> --transcript <path>`. A test that existed before the
card and that one of its commits modified, deleted or renamed is restored (`git checkout <base> --
<file>`); the existing tests are the proof that behavior stayed identical. If the behavior really
changes, the card is not a refactor: reclassify it. Only then move the card.
