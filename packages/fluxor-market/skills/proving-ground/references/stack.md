# The isolated stack and the network check

`up` builds `javadaba-api` from the trial's branch, copies the Quarkus app to `<runDir>/api`, creates
database `pg_<runId>` in `javadaba-postgres`, and starts the API and the Officium web app on free ports
at or above 20000 (never 8088, 18081+offset or 8081+offset). Every pid, port, database and folder is
written to `<runDir>/stack.json`; `down` reads only that file.

The smoke run starts a recording proxy (`scripts/proxy.mjs`) and puts it in the trial's
`HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY`. It refuses any host that is not loopback and records it; the run
fails when any was seen. The trial's sessions load only the local Officium MCP (`--strict-mcp-config`),
and the clone's `.harness/fluxor.json` is `{declined:true}`.

`smoke.mjs` args: `<runDir> <poolRepo> <baseSha> <goldenCard.json> <markdown>`. The golden card JSON holds
`key`, `hiddenTests` (path to body), `install` and `commands`. The clone path is fixed per slot, so Claude
Code's workspace trust is accepted once by the owner.
