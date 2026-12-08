# Powerlaw Core — Layer 0 Technical Specification

## Objective
Ship a zero-exfiltration, 100% automated, Apache-2.0 local collector + CLI + MCP Server that produces a strict `schema/snapshot.v1.json` metadata snapshot across desktop AI tools, web AI (via read-only browser extension), and lightweight Activity Monitor signals.

## Components (Layer 0 Scope)
1. **Local Read-Only Adapters (Delta/Watermark)**
   - Codex (`~/.codex/state_5.sqlite`)
   - Antigravity (`~/.gemini/antigravity/brain/*/logs/transcript.jsonl`)
   - Cursor (`~/.cursor/projects/**/agent-transcripts/**`)
   - Claude Code (`~/.claude/projects/**/*.jsonl`)
   - WorkBuddy / Doubao local metadata
2. **4-Way Instruction Classifier (`src/classifier.mjs`)**
   - Separates `human_direct`, `ai_delegated`, `bot_cron_or_interbot`, and `auto_e2e_test`
   - Computes objective `leverage_ratio`
3. **Lightweight Activity Monitor (Zero Screen Capture, Zero Keylogging)**
   - Tracks foreground app active duration + co-active/alternating app pairs
   - Applies the 3-way honest classification:
     - `tech_watch` (professional tools where AI is not yet mature, e.g., CAD drafting — zero score penalty)
     - `human_judgment` (irreplaceable human meetings/negotiation — zero score penalty)
     - `actionable_gap` (e.g., long online meeting without post-meeting AI summary; rule-based spreadsheet repetition)
4. **Read-Only Browser Extension (Web AI Lv.1 Coverage)**
   - Metadata-only turn/file-attachment counters on `chatgpt.com`, `claude.ai`, `doubao.com`, `chat.deepseek.com`, `kimi.moonshot.cn`
   - Writes strictly to local collector storage; never sends prompts or page text over the network
5. **Privacy Firewall (`src/sanitizer.mjs`)**
   - Work-directory whitelist + case-insensitive CJK/Latin keyword blacklist
   - Secret, PII, and personal path redaction + strict `snapshot.v1.json` validation
6. **CLI & MCP Server (`bin/powerlaw.mjs`)**
   - `npx powerlaw scan` (JSON + optional static local HTML summary)
   - `npx powerlaw mcp` (standard read-only MCP Server for power users and custom local workflows)

## Non-Goals (Strictly Out of Scope)
- Cloud sync, user accounts, payments, or commercial dashboards
- Screen recording, OCR, screenshots, or keylogging
- Manual file upload or manual export workflows
