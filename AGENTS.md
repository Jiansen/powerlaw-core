# AGENTS.md — Repository Boundary & Hard Rules (`powerlaw-core`)

> **READ THIS FIRST — MANDATORY FOR ALL HUMANS, AI AGENTS, AND CI BOTS.**
> This repository (`powerlaw-core`) is **PUBLIC** and licensed under **Apache 2.0**.
> It is physically separated from the private commercial repository (`powerlaw-app`).
> Even when both repositories are opened inside the same multi-root workspace, **NEVER cross this boundary.**

---

## 1. What BELONGS in `powerlaw-core` (Allowed Scope)

Only transparent, auditable, 100% local-first data collection and sanitization primitives belong here:
1. **Read-only local adapters** (delta/watermark readers for Codex, Antigravity, Cursor, Claude Code, WorkBuddy, Doubao, and community-contributed adapters).
2. **Lightweight zero-surveillance Activity Monitor** (foreground app name + co-active app pairs + idle detection ONLY).
3. **Read-only browser extension** (metadata-only session/turn signals on web AI sites, stored locally only).
4. **4-way instruction classifier** (`human_direct`, `ai_delegated`, `bot_cron_or_interbot`, `auto_e2e_test`).
5. **Privacy firewall & sanitizer** (work-directory whitelist, keyword blacklist, secret/PII redaction).
6. **Public contract schema** (`schema/snapshot.v1.json`) — the **ONLY** interface consumed by external clients and MCP tools.
7. **Local CLI snapshot & standard MCP Server** (`npx powerlaw`).

---

## 2. Strictly FORBIDDEN in `powerlaw-core` (Hard CI Failures)

Any PR, commit, or agent edit introducing ANY of the following MUST be rejected immediately (enforced by `npm run guardrails`):

1. **NO cross-repo contamination**: NEVER copy, import, or mention proprietary code, commercial pricing, B2B sales funnels, consulting/training offers, cloud billing, or team admin dashboards from the private commercial app repository.
2. **NO customer or personal data**: NEVER include customer names, private project names, client contracts, local absolute paths (such as `/Users/<name>/...` or `C:\Users\<name>\...`), `.sqlite`/`.db`/`.jsonl` real logs, or personal transcripts.
3. **NO outbound network exfiltration or telemetry in `src/` or `bin/`**: The open-source collector MUST remain strictly offline/local-first. Outbound `fetch`, `http.request`, `https.request`, `WebSocket`, `sendBeacon`, or analytics SDKs are forbidden in collector runtime code.
4. **NO screen recording, OCR, screenshots, or keylogging**: NEVER invoke OS screen-capture or keyboard-hook APIs (`ScreenCaptureKit`, `SCStream`, `CGDisplayCreateImage`, `BitBlt`, `SetWindowsHookEx`, `CGEventTapCreate`). Activity Monitor must stay metadata-only.
5. **NO manual upload / manual export flows**: All metrics must be collected 100% automatically via local delta readers or read-only extensions.
6. **NO secrets**: Never commit `.env` files, API keys, OAuth tokens, or private keys.

---

## 3. Contract Discipline (`schema/snapshot.v1.json`)

- All outputs emitted by CLI or MCP MUST conform strictly to `schema/snapshot.v1.json` (`additionalProperties: false`).
- Raw user prompts, source code snippets, and file contents MUST NEVER appear in any schema field.
- Any schema change MUST be accompanied by updated edge-case tests in `tests/privacy-sanitizer.test.mjs`.

---

## 4. Verification Before Every Commit / PR

Before finishing any change, run:
```bash
npm run ci
```
Both `npm run guardrails` and `npm test` MUST exit `0`.
