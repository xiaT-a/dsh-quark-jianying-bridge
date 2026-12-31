# Changelog

All notable changes to this project are documented here. The format is based
on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project
adheres to [Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-12-31

### Added

- DSH controller plugin `dsh-quark-jianying-bridge` (`plugin/`) with the
  `qj_*` tool set: status, preflight, Quark CLI proxy, Jianying MCP proxy,
  background download batches, publish with resume, task polling, job resume
  and job CRUD.
- `SKILL.md` describing the agent workflow, confirmation contract and safety
  boundaries.
- Usage guide `docs/usage.md`: conversation walkthroughs, per-tool parameters,
  job stages, troubleshooting and manual verification examples.
- Windows worker `qj-worker` (`qj-worker/worker.mjs`): authenticated
  HTTP API that wraps the official Quark CLI and the official Jianying MCP
  connector over stdio, with tool/command allowlists and automatic MCP
  restart.
- Reverse SSH tunnel setup, systemd/Startup notes and sanitized Windows
  service script templates.
- MIT license, security policy and CI syntax checks.
