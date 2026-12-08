# Powerlaw Core — Layer 0 Engineering Specification (Apache-2.0 · v2.3)

## 1. Objective & Hard Guardrails

Ship a zero-exfiltration, 100% automated, Apache-2.0 local collector, intuitive direct-addition Three-Ring engine, gentle 3-beat Mission & Playbook engine, personal-record tracker, safe archive/rollback Tune-up utility, read-only Manifest V3 browser extension, offline zero-CDN static HTML report (`--html`), and stdio MCP Server (`powerlaw mcp`) emitting `schema/snapshot.v1.1.json` (with `--schema-v1` legacy fallback for `schema/snapshot.v1.json`).

### Mandatory Guardrails (`npm run ci` MUST exit `0`)
- **Zero Outbound Network in Runtime**: `src/` and `bin/` MUST NOT invoke `fetch`, `http.request`, `https.request`, `WebSocket`, `XMLHttpRequest`, `sendBeacon`, or `net.connect`. Static HTML emitted by `--html` MUST be 100% offline with zero external CDN `<script>` or `<link>` tags.
- **Read-Only Collection, Reversible Cleanup**: Collection paths are 100% read-only. Cleanup archive actions (`powerlaw tuneup --archive`) run ONLY on explicit user confirmation, snapshot original files with SHA-256 checksums under `~/.powerlaw/archive/<timestamp>/`, and support byte-exact `--restore`.
- **Zero Surveillance / Zero System-Popup Permissions**: Activity Monitor MUST ONLY read frontmost application process / bundle names without macOS Accessibility or Screen Recording prompts (graceful fallback on Linux/Windows). Screen capture, OCR, window-title hooks, and keylogging APIs are strictly forbidden.
- **Zero Raw Prompts or Personal Paths in Output**: All emitted JSON and HTML outputs MUST pass `validateSnapshotV11` / `validateSnapshotV1` and `redactSensitiveText`. Never commit real `.sqlite`, `.db`, `.jsonl`, `.env`, or personal `/Users/<username>/` paths.
- **Zero LLM / API Key Coupling**: Prompt starters for Moves work standalone in external web or CLI AI tools (never asking a web AI to inspect local code diffs it cannot see).

---

## 2. Layer 0 Modules & Contract (`schema/snapshot.v1.1.json`)

1. **`src/watermark.mjs` — Incremental Cursor, Event Dedup & Source Health Store**
   - Persists per-file `{ inode, size, byteOffset, lastMtimeMs }`, SQLite cursors, event deduplication IDs (rescan-safe), `observed_days` coverage, and per-source `last_seen_at` health timestamps under `~/.powerlaw/state/` (overridable via `POWERLAW_HOME` for hermetic tests).
   - Never asserts `30d` staleness (`stale_skills_30d: null`) or `90d` trends when `observed_days` is shorter than the required window (`mtime > 30d` alone does not prove unused).

2. **`src/adapters/` — Local Read-Only Delta Collectors**
   - `codex.mjs`, `antigravity.mjs`, `cursor.mjs`, `claude-code.mjs`, `desktop-assistants.mjs`, `browser-bridge.mjs` (reads local JSONL/JSON metadata under `~/.powerlaw/browser-events/` with short-lived `session_token` + `turn_seq` for dedup).

3. **`src/classifier.mjs` — 4-Way Deterministic Classifier**
   - Mutually exclusive buckets: `auto_e2e_test` (0 pts), `bot_cron_or_interbot` (0 daily pts, tracked separately for idle audit), `ai_delegated` (deduplicated against parent intent), and `human_direct`.

4. **`src/scoring.mjs` — Intuitive Direct-Addition Three Rings & Personal Records**
   - **3-State Day Classification**:
     - `observed`: `>= 1` valid human AI event today.
     - `protected_rest`: Configured sources are healthy/connected and `human_direct === 0` (rest, full-day meetings, or specialized `tech_watch` software) -> zero penalty.
     - `source_unobserved`: No healthy source or disconnected extension -> explicitly flagged, never disguised as rest. Mixed-source days keep real counts and surface per-source `disconnected` status.
   - **Outer Ring — Drive (Daily Additive Points, Highest-Tier Delta Rule)**:
     - Per unique human intent (root turn + its child execution chain), award ONLY the **highest verified tier** (paying incremental delta if upgraded later, NEVER stacking `+1+2+5+10=18`):
       - `+1` standard interactive turn;
       - `+2` turn with document/code/image attachment;
       - `+5` turn driving `>= 3` non-failing autonomous tool steps (excluding consecutive failing retry loops);
       - `+10` delegated subagent / isolated worktree completion with verified terminal success (cancelled/failed runs do NOT earn `+10`; same root intent settles at most once).
     - `instruction_breakdown.leverage_ratio` is `null` for web-only profiles without tool-execution signals.
   - **Middle Ring — Flow (Daily Additive Smooth Completions)**:
     - `+1` per smoothly completed multi-turn session (`human_direct >= 2`, no `>= 5` consecutive error loop, no `> 35` turn same-target thrashing).
     - Distinguishes `evidence_level`: `verified_terminal` (desktop tools with explicit completion/exit state) vs `multi_turn_only` (web extension metadata only) vs `insufficient`. Zero-sample days report `0`.
   - **Inner Ring — Compounding (Weekly Additive Evolution Points)**:
     - Same evidence counts at most once (priority: Move step > new asset > explicit reuse):
       - `+1` explicit active reuse of a saved Playbook move / template / skill (daily cap `+2`; automatic global rule loading does NOT count);
       - `+2` verified Move consolidation rep OR newly created/updated local rule/skill/template;
       - `+1` weekly reflection opened (max once/week) or distinct Tune-up archive action (re-archiving after restore does not double-count).
   - **Personal Records (`personal_records`)**:
     - Tracks `longest_verified_active_minutes` (contiguous verified active execution excluding sleep, approval waits, and error-retry loops; human takeover breaks the segment — e.g., `1h / 4h / 12h` milestones), `longest_span_unverified_minutes` (when active intervals cannot be proven), `max_single_turn_steps`, `max_daily_drive_points` (absolute points, immune to lowering daily target), and `first_move_consolidated_at`.

5. **`src/missions.mjs` — Gentle 3-Beat Mission & Playbook Engine (Core Product Soul)**
   - Persists single-focus active Move state under `~/.powerlaw/state/mission.json` and graduated reusable moves under `~/.powerlaw/state/playbook.json`.
   - **3-Beat Gentle Rhythm (Never Force Premature Intensity Jumps)**:
     1. **Beat 1 (30s Example + 3-Choice Picker)**: Every Move ships with a short relatable example, 1 standalone copyable starter prompt, and a 3-choice context picker (`recent observed work` / `3-minute ready mini-example` / `current task in hand`).
     2. **Beat 2 (Try Once + Instant Warm Feedback)**: First verified rep immediately increments `consolidation_reps` (`0 -> 1`), awards points, and surfaces calm daily-cap reinforcement (`1–2` daily wins is enough — no nagging chain of chores).
     3. **Beat 3 (Consolidate `3/3` -> Graduate to My Playbook)**: Holds steady at the same Move for 3 gentle reps before graduating the Move into `playbook.json` as a reusable card; advancing from Stage `N` to `N+1` (`1..5`, Stages `4–5` optional) is strictly user-initiated.
   - **Layer 0 Verifiable Recipe Types**:
     - `attachment_turn`: bound practice session receives new human turn with attachment;
     - `opportunity_window`: foreground meeting app window followed within 15m by bound AI turn (at most 1 credit per meeting window);
     - `asset_reuse`: local asset created and explicitly invoked in a separate human task.
   - **Session Binding & Rescue Paths**:
     - Supports `powerlaw mission --start <move_id> [--session <token>]`, `--snooze`, `--switch <move_id>`, `--advance-stage`, and `--playbook`.
     - Rescues stuck users cleanly (lighter starter prompt / switch context / snooze with zero penalty), keeping Gate 0 research metrics honest (original vs rescued completion tracked separately).

6. **`src/activity-monitor.mjs` — Zero-Permission Foreground App Context**
   - Frontmost process / bundle name only (zero TCC prompt, zero screen capture, zero keylogging).
   - Emits `human_judgment_minutes`, `tech_watch_apps` + `tech_watch_minutes` (dynamically named by detected app), and `actionable_gap_signals` with neutral `observed_foreground_minutes` (never claiming "hours saved").

7. **`src/tuneup.mjs` — Safe Archive & Byte-Exact Rollback**
   - Requires evidence of repeated ineffective/silent runs before flagging `zombie_automations` (never penalizing healthy green-check monitors).
   - `powerlaw tuneup --list | --archive <id> | --restore <timestamp>`.

8. **`extension/` — Read-Only Manifest V3 Browser Extension & Connection Probe**
   - Metadata-only counter (`domain_enum`, `session_token`, `turn_seq`, `has_attachment`, `practice_bound`, `timestamp`) for `chatgpt.com`, `claude.ai`, `doubao.com`, `chat.deepseek.com`, `kimi.moonshot.cn`. Zero prompt capture, zero outbound network.
   - Includes a 1-click "Bind current chat for practice" toggle and supports `powerlaw probe` to confirm the first received turn immediately after install (probe turn earns `+1` Drive only, never counts as Move completion).

9. **`src/report-html.mjs`, `src/mcp-server.mjs` & `bin/powerlaw.mjs`**
   - `powerlaw scan [--window 14] [--scope all|work|personal] [--schema-v1] [--html [out.html]]`:
     - Emits strict `snapshot.v1.1.json` (or legacy `v1.0` with `--schema-v1`) and 100% offline zero-CDN static HTML (L1 summary + L2 three rings with `>100%` overlap + L3 collapsible drawers: 3-Beat Move with 3-choice picker, real clipboard copy, snooze, Playbook cards, Tune-up, Honest Activity, Trends, Personal Records, and standalone 3-element personal share card).
   - `powerlaw probe`, `powerlaw mission`, `powerlaw tuneup`, `powerlaw activity --sample`.
   - `powerlaw mcp`: Stdio JSON-RPC 2.0 read-only MCP Server (`get_snapshot`, `get_mission_state`, `list_playbook`, `list_tuneup_candidates`, `get_personal_records`) backed by the exact same `v1.1` computation.

---

## 3. Acceptance & Test Suite Requirements

- `npm run ci` (`npm run guardrails && npm test`) MUST exit `0`.
- `src/sanitizer.mjs` MUST implement strict `validateSnapshotV11` (alongside `validateSnapshotV1`), tested against both valid snapshots and rejected negative cases (unknown fields, leaked paths/secrets, invalid enums).
- Unit & integration tests in `tests/` MUST cover:
  - All local adapters against synthetic fixtures (never touching real `~/`).
  - Highest-tier-delta Drive scoring (never stacking `+18` on one intent; failed delegation gets `0` not `+10`), Flow `evidence_level` & zero-sample honest `0`, Compounding explicit reuse vs global auto-load exclusion, 3-state day classification (`observed` / `protected_rest` / `source_unobserved`), and active-interval PB duration (excluding sleep/wait/human takeover).
  - 3-Beat Mission lifecycle (`probe_required` -> `active` -> `1/3` -> `2/3` -> `3/3` -> Playbook graduation, rescan dedup, snooze, user-controlled stage advance).
  - Tune-up archive & byte-exact restore round-trip.
  - MCP stdio JSON-RPC & offline zero-CDN HTML verification.
