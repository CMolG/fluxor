# Check reported test runs

In a loop session, the hook reads the Checks run table in a card comment and in the finishing note of a completed epic checkpoint. A passing row requires a successful queue run for the named card and command against the same working files. The worker may commit the tested edits before posting. Legacy queue rows without a content receipt need a fresh run. The queue excludes its generated .ci/proofs/ and .ci/local-tests.json outputs from the receipt.

For a suite run with local-tests.mjs --only, a compatible project's proof ledger can also supply a green result for the current inputs. Its watched paths and ledger entries are read as data. A project can use queue receipts without a ledger. A refused report names the command that needs evidence. Run it through the queue or mark the row as not run with the reason. Comments outside the loop and rows marked fail or not run pass through.

The approved hook pins the digest of its checker in the backlog skill. When the installed checker and hook are out of step, a passing claim prompts the worker to update the skill. New queue receipts require the matching autoloop update.

Before a `cards.move` to Review, the hook reads the whole card through MCP and rechecks its latest `Checks run:` report since the last send-back. Later ordinary comments do not hide that report. Query and direct calls use the same check. A source change after posting invalidates the earlier evidence. Other moves make no board request.

The board read uses the existing final-reply credential pattern: `OFFICIUM_MCP_TOKEN`, or the first line of `OFFICIUM_MCP_TOKEN_FILE`, default `~/.config/officium/mcp-token`. It uses `OFFICIUM_MCP_URL`, the backlog config’s `mcpUrl`, or the API base plus `/officium/mcp`. An unreadable card, missing credential or outdated checker denies Review with exit 2. Outside a loop, the hook remains off.
