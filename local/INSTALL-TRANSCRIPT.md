# One clean install, as a transcript

Walked on Linux (WSL, Ubuntu) on 2026-11-16 with `LOCAL_VERSION=0.1.1 sh local/smoke.sh`: a fresh install directory and
compose project, `setup --yes` (the one yes; it never approves hooks), then `doctor`, then `doctor` again with
the Fluxor API stopped. The only red on a healthy install is "hooks are consented", because consent is yours to give
with `fluxor-sync approve`.

The same check passed on macOS with locally built images on December 12, 2026. Windows PowerShell remains unverified.

```text
setup will do exactly this:
  1. write <tmp>/.env with generated tokens (owner-only permissions)
  2. start the containers: docker compose -p javadaba-local-smoke up -d (Officium on 8190, Fluxor on 18191)
  3. create the Officium project 'smoke' (SM) if it does not exist
  4. create the Fluxor harness project 'smoke' and apply the officium preset
  5. pull the harness into <tmp>
  6. print the two `claude mcp add` lines (claude is not on PATH)
register: claude mcp add --transport http officium-local ... (token in <tmp>/.env)
register: claude mcp add --transport http fluxor-local ... (token in <tmp>/.env)
Board: http://127.0.0.1:3190
Hooks are NOT approved yet. Review them with `fluxor-sync approve`, then approve what you accept.
smoke: doctor on the healthy install: only the hooks wait, because setup never consents for the person
ok   Docker is running
ok   Docker Compose v2
ok   port 8190 (Officium API) is ours
ok   port 3190 (Officium board) is ours
ok   port 18191 (Fluxor API) is ours
ok   Officium is ready
ok   Officium MCP answers
ok   Fluxor is ready
ok   Fluxor MCP answers
ok   the harness is pulled here
FAIL hooks are consented
     fix: ask to approve them: `fluxor-sync approve` lists what to say yes to
ok   fluxor-sync matches the Local Fluxor's
ok   a POSIX shell for the hooks
smoke: with fluxor-api stopped, doctor must fail and name it
 Container javadaba-local-smoke-fluxor-api-1  Stopping
 Container javadaba-local-smoke-fluxor-api-1  Stopped
smoke: ok
```
