# Changelog

All notable changes to Fluxor Local are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

- `docker compose up -d` pulls the released multi-arch images from `ghcr.io/cmolg` and builds nothing; `--build` still builds from source.
- A tag `v<version>` builds, smokes and promotes the images, then publishes a GitHub Release.
- Fluxor Local ships as a public, self-hosted repository under the Elastic License 2.0.
- The `officium` preset wires a repository to Officium Local, never to the Cloud.
- Added a visual tour, a source build quick start and a guide to comparing agent profiles.
- Updated the Local catalog, including the backlog and autoloop skills.
- Removed workspace-only instruction files that referenced an external harness.
- Added `CONTRIBUTING.md`, `SECURITY.md`, this changelog and issue templates.

## [0.1.0] - 2026-11-08

- First public export of Fluxor Local.
