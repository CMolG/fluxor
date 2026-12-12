<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.png">
  <img src=".github/assets/banner-light.png" alt="Fluxor. The harness your AI agents work with." width="100%">
</picture>

<p align="center">
  <a href="#quick-start"><strong>Quick start</strong></a> ·
  <a href="#compare-two-profiles">Compare profiles</a> ·
  <a href="#product-tour">Product tour</a> ·
  <a href="#local-or-cloud">Local or Cloud</a> ·
  <a href="https://javadaba.com/fluxor/app">Open Fluxor ↗</a>
</p>

**Which instructions actually help your agent?** Save a set of roles, rules, skills and hooks as a project harness. Change one piece, try the same task again and keep the configuration that produces better work.

![Fluxor Local selects two skills, pulls the harness, publishes a private skill and syncs revision two](.github/assets/sync.gif)

*One run of the [Local smoke test](scripts/smoke.sh), with commands shortened. The first pull installed two skills. Adding a third downloaded one new file.*

## Quick start

**Fluxor Local** runs the catalog, MCP server and sync API on your machine. Use Git and Docker Compose v2 to build the current source. The sync client uses Python 3.

```sh
git clone https://github.com/CMolG/fluxor.git
cd fluxor
docker compose up -d --build
```

Connect an HTTP MCP client to `http://127.0.0.1:18191/api/fluxor/mcp`. For Codex, run

```sh
codex mcp add fluxor-local --url http://127.0.0.1:18191/api/fluxor/mcp
```

Open your working repository in a new agent session and ask it to do this.

> Create a harness project called Website. Add the atoms and review-harness skills. Use harness.bootstrap to show me the setup commands for this repository.

Run the returned commands in your project. Look in `.harness/skills/` for the two skills. To see the installed revision and pull later changes, run

```sh
python3 .harness/bin/fluxor-sync.py status
python3 .harness/bin/fluxor-sync.py pull
```

The default enrollment code is `local` on loopback. Set `FLUXOR_LOCAL_TOKEN` before starting Compose to require a bearer token for MCP and use that token for enrollment. Review hooks on each machine with `fluxor-sync approve` before allowing them to run.

<details>
<summary>Install both products from a published release</summary>

Use these commands **only when the [latest release](https://github.com/CMolG/fluxor/releases) lists the installers** and both products have matching container images. To try the current source, use Quick start above.

The installer needs Docker Compose v2 and Python 3. Review the [shell script](local/install.sh) or [PowerShell script](local/install.ps1) first. Setup shows the changes to your repository and MCP configuration before asking for permission.

```sh
curl -fsSL https://github.com/CMolG/fluxor/releases/latest/download/install.sh | sh
```

```powershell
irm https://github.com/CMolG/fluxor/releases/latest/download/install.ps1 | iex
```

Run `python3 javadaba-local.pyz doctor` from `~/.javadaba-local` to check the installation. Hooks wait for separate approval. See the [installation transcript](local/INSTALL-TRANSCRIPT.md).

</details>

## Compare two profiles

1. **Set a baseline.** Keep the same task, starting commit, tests and model. Save the harness revision with the result.
2. **Change one instruction.** For example, give the reviewer a checklist for regressions. Keep the two configurations in separate harness projects so you can switch back.
3. **Run both on clean checkouts.** Record the checks that pass, review findings, elapsed time and token usage from your agent. Repeat before choosing a default.

The [catalog](packages/fluxor-market/) includes roles, modifiers, steps, flows, skills and hooks. A role sets the agent's job. A modifier adds a constraint. A skill supplies instructions when a task calls for them. A hook can run code on your machine.

## Product tour

The screenshots use sample projects. The web tools are part of **Fluxor Cloud**. The first row shows how the harness relates to a repository and to [Officium](https://github.com/CMolG/officium).

| What the agent reads | Work in Officium |
| --- | --- |
| [![Startup context estimate and files loaded on demand](.github/assets/reads.png)](.github/assets/reads.png) | [![Officium board with two active agent tasks](.github/assets/autoloop.png)](.github/assets/autoloop.png) |
| Inspect the actual files and estimated startup cost before pulling. | Use the optional autoloop skill to work from a project board. |
| **Marketplace** | **Project harness** |
| [![Code reviewer role open in the marketplace](.github/assets/market.png)](.github/assets/market.png) | [![A Website profile with a role, skill, directive and hook](.github/assets/harness.png)](.github/assets/harness.png) |
| Inspect a role and fork it into your library. | Choose what belongs in this project and track its revision. |
| **Flow designer** | **Step inspector** |
| [![A router sends questions and feature requests to different steps](.github/assets/canvas.png)](.github/assets/canvas.png) | [![Instructions and route settings for the selected step](.github/assets/inspect.png)](.github/assets/inspect.png) |
| Route questions to an answer and feature requests to a spec. | Review the instructions and inputs for one step. |

Use the [web designer](https://javadaba.com/fluxor/app/flow) to import, edit and export flows. The [SDK and MCP page](https://javadaba.com/fluxor/sdk) explains the integration options and SDK availability.

## Local or Cloud

| | Local | [Cloud](https://javadaba.com/fluxor) |
| --- | --- | --- |
| Harness projects, base catalog and sync | Included | Included |
| Access | Local API, MCP and Python client | Hosted API, MCP, client and web app |
| Sharing | Your own installation | Team harnesses and community marketplace |
| Visual flow designer and harness previews | Web app required | Included |

## Connect Officium

Fluxor controls how agents work. [Officium](https://github.com/CMolG/officium) tracks the project, acceptance criteria and review evidence. You can use either independently.

With both Local services running on their default ports, create a board in Officium. Copy the project ID from the board URL. Ask your agent to run `harness.preset.apply` with the Fluxor project ID, its current `expectedRevision`, the key `officium` and the board's `officiumProjectId`. Pull the harness again.

Check `.harness/config/backlog.json` for the board URL and project ID. The [autoloop skill](packages/fluxor-market/skills/autoloop/SKILL.md) describes the worker setup, worktrees and control branch. Starting a real loop uses the configured model provider.

To exercise Local without a model, run `bash scripts/smoke.sh` from this clone. It creates a temporary Fluxor stack. If an Officium API is listening on port 8190, it also creates test data there and can run two simulated workers. Use a disposable board instance for that check.

## Background

Fluxor carries the harness of FIERCE, a framework for software development where agents carry the
implementation and a few experts guide the work.

> Molina Galindo, C. (2026). *FIERCE: Fast Implementation Ensuring Results by Capable Experts.*
> [doi:10.5281/zenodo.23972303](https://doi.org/10.5281/zenodo.23972303)

## Repository layout

- `server/`: the API (Java, Quarkus): sync under `/api/fluxor/v1`, MCP under `/api/fluxor/mcp`.
  `fluxor-sync.py` ships inside it and is served at `/api/fluxor/v1/writer/fluxor-sync.py`.
- `packages/fluxor-market/`: the base catalog, its schemas and `tools/marketplace.py`.
- `scripts/seed-catalog.mjs`: regenerates the server's catalog seed from the catalog.
- `scripts/smoke.sh`: an end-to-end check, from `docker compose up` to a pulled harness.

See [CONTRIBUTING](CONTRIBUTING.md) to report an issue and [SECURITY](SECURITY.md) for private security reports.

## License

Fluxor Local is source-available under the [Elastic License 2.0](LICENSE). See [NOTICE](NOTICE).
