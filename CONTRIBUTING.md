# Contributing to Fluxor Local

Issues are welcome: a bug, a question, or a rough edge in the first install. Use the issue
templates and say what you ran, what you expected and what happened.

## Pull requests

This repository is published from the private monorepo where Fluxor is developed, so a pull request
cannot be merged here. It is read as a proposal: the change is re-implemented in the monorepo and
ships with the next export, and no contributor code is copied. For that reason there is no CLA to
sign. Open an issue first when the change is large.

## Running the smoke

`scripts/smoke.sh` is an end-to-end check against the real containers. It needs Fluxor: `bash`, `docker` (compose v2), `python3`, `git` and `curl`.
It runs in bash on Linux, macOS, WSL and Git Bash.

```sh
scripts/smoke.sh
```

**Warning:** Fluxor's smoke removes only a stack it started itself, with `docker compose down -v`, which deletes that stack's database volume. Set `KEEP=1` to leave the containers running.
