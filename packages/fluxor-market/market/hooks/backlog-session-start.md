# backlog-session-start: Start From the Board

When `config/backlog.json` sets `officiumAccess` to `isolated-agent`, delegate each Officium call to a fresh Haiku or Luna. An `OFFICIUM_SINGLE_CALL` child executes its assigned operation once and returns the compact result. The Officium adapter describes the request and receipt.

Before you pick any work, follow the `backlog` skill's "A session, in order", with the project and
the machine name its `config/backlog.json` gives: who is working on what, the cards this machine left
unfinished (finish those first), the cards a person edited, the walls waiting on a person, and only
then the next card. Pass the machine name on every backlog call that takes one.
