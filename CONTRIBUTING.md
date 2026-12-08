# Contributing to Powerlaw Core

Thank you for helping build an honest, local-first, auditable collector for AI-era workflows!

## High-Impact Contributions
- **New local read-only adapters** (e.g., additional coding agents, desktop agents, or IDEs)
- **Improved 4-way instruction classification heuristics** (`human_direct`, `ai_delegated`, `bot_cron_or_interbot`, `auto_e2e_test`)
- **Privacy sanitizer edge cases** (new secret formats, CJK/multilingual path & keyword edge cases)
- **MCP server tools & schema documentation**

## Mandatory Rules
1. Read [AGENTS.md](./AGENTS.md) before making changes.
2. Never add outbound network requests, analytics, screen capture, or keylogging APIs to `src/` or `bin/`.
3. Never commit real logs, `.sqlite`/`.db`/`.jsonl` files, or personal filesystem paths.
4. Run `npm run ci` and verify all guardrails and unit tests pass before submitting a PR.
