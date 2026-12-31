# Security Policy

## Supported versions

Only the latest `main` branch is supported with security fixes.

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's
[Security Advisories](https://github.com/xiaT-a/dsh-quark-jianying-bridge/security/advisories/new)
(do not open a public issue with exploit details or secrets).

Include:

- a short description of the issue and its impact
- steps to reproduce
- affected files or versions

## Secrets and deployment hygiene

This repository intentionally contains **no** credentials, tokens, server
addresses or personal paths.

- `qj-worker/worker-token.txt` is generated locally on first start and is
  git-ignored. Never commit it. Prefer setting `QJ_TOKEN` in the environment.
- The controller plugin accepts `workerToken` via its config or the
  `QJ_WORKER_TOKEN` environment variable.
- Keep the worker bound to `127.0.0.1` and expose it only through an SSH
  reverse tunnel or another authenticated private channel. Never publish port
  `18080` to the public internet.
- Use a random token of at least 32 bytes and rotate it if it may have leaked.
- Local service scripts (`qj-worker/*.cmd`) are git-ignored; sanitized
  templates are available under `qj-worker/deploy/`.
