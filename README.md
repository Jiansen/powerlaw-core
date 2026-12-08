# Powerlaw Core

> **Local-first, read-only AI workflow collector, privacy sanitizer, and MCP server** — the open-source foundation of [Powerlaw](https://powerlaw.app).

Powerlaw stands on the shoulders of the AI tools you already use (Codex, Antigravity, Cursor, Claude Code, WorkBuddy, Doubao, and web AI via a read-only extension). It helps you see your real work honestly, lighten stale tool overhead, and turn everyday AI usage into compounding leverage — **without ever uploading your prompts, code, or files**.

## Core Guarantees (Enforced in CI)

1. **100% Local & Offline by Construction**: CI guardrails fail automatically if any outbound network call (`fetch`, `http.request`, `WebSocket`, etc.) is introduced into `src/` or `bin/`.
2. **Zero Surveillance**: Lightweight Activity Monitor tracks foreground app metadata and co-active app pairs only — screen capture, OCR, screenshots, and keylogging APIs are strictly forbidden in CI.
3. **100% Automated Metrics**: No manual file exports, no zip uploads, no manual checklists.
4. **Strict Metadata-Only Contract**: Everything emitted by CLI and MCP conforms to [`schema/snapshot.v1.json`](./schema/snapshot.v1.json) (`additionalProperties: false`).
5. **Apache 2.0 Licensed**: Transparent, enterprise-IT friendly, and extensible via MCP and community adapters.

## Quick Start

```bash
npx powerlaw scan
npx powerlaw schema
```

## Contributing & Bot-Safe CI

Every push and pull request runs `npm run ci`, which executes:
- `npm run guardrails` — anti-contamination, zero-exfil, zero-surveillance, secret & license checks;
- `npm test` — privacy firewall edge cases, 4-way instruction classifier tests, and negative guardrail tests.

See [AGENTS.md](./AGENTS.md) and [CONTRIBUTING.md](./CONTRIBUTING.md) before opening a PR.

## License

Apache License 2.0 — see [LICENSE](./LICENSE).
