import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { readJson, Watermark } from "../src/watermark.mjs";
import { eventFrom } from "../src/adapters/common.mjs";
import { collectCursor } from "../src/adapters/cursor.mjs";
import { createCollectorRegistry } from "../src/adapters/registry.mjs";
import { at, browserTurn, fixture } from "./helpers.mjs";

const privateFixtureText = "synthetic prompt that must stay in the source";
const codexPath = "sources/.codex/sessions/rollout.jsonl";
const codexRow = (time, type, payload) => ({ timestamp: at(10, time), type, payload });

test("all adapters project read-only metadata and missing sources stay unobserved", (t) => {
  const fx = fixture(t);
  const codex = fx.lines(codexPath, [
    codexRow("08:00", "session_meta", { id: "codex-session", cwd: "/work/design" }),
    codexRow("08:00", "event_msg", { type: "task_started", turn_id: "turn-one" }),
    codexRow("08:01", "event_msg", { type: "user_message", message: privateFixtureText, images: ["discarded"] }),
    codexRow("08:02", "event_msg", { type: "exec_command_end", call_id: "one", exit_code: 0 }),
    codexRow("08:03", "event_msg", { type: "task_complete", turn_id: "turn-one" }),
    codexRow("08:05", "event_msg", { type: "task_started", turn_id: "turn-two" }),
    codexRow("08:06", "event_msg", { type: "item_completed", item: { type: "UserMessage" } }),
    codexRow("08:07", "event_msg", { type: "task_complete", turn_id: "turn-two" }),
  ]);
  fx.lines("sources/.claude/projects/fixture/chat.jsonl", [
    { type: "user", sessionId: "claude-session", uuid: "claude-turn", cwd: "/work/design", timestamp: at(10),
      message: { content: [{ type: "text", text: privateFixtureText }, { type: "document" }] } },
    ...["tool1", "tool2", "tool3"].map((id, i) => ({
      type: "user", sessionId: "claude-session", uuid: id, timestamp: at(10, `10:0${i + 1}`),
      message: { content: [{ type: "tool_result", tool_use_id: id }] },
    })),
  ]);
  fx.write("sources/.gemini/antigravity/metadata/sample.json", JSON.stringify({ events: [
    { type: "user_turn", conversation_id: "ag-session", event_id: "ag-turn", timestamp: at(10), scope: "personal" },
  ] }));
  fx.lines("sources/.config/WorkBuddy/sessions/work.jsonl", [
    { role: "user", conversation_id: "wb-session", message_id: "wb-turn", created_at: at(10), text: privateFixtureText },
  ]);
  fx.lines("sources/Library/Application Support/Doubao/sessions/chat.jsonl", [
    { kind: "turn", session_id: "doubao-session", id: "doubao-turn", timestamp: at(10) },
  ]);
  fx.lines("sources/AppData/Roaming/Claude/metadata/chat.jsonl", [
    { kind: "turn", session_id: "desktop-session", id: "desktop-turn", timestamp: at(10) },
  ]);
  fx.lines("sources/.cursor/projects/sample/agent-transcripts/cursor.jsonl", [
    { role: "user", sessionId: "cursor-session", id: "cursor-turn", timestamp: at(10), message: { content: privateFixtureText } },
  ]);
  fx.lines("browser-events/bridge.jsonl", [
    browserTurn(1, at(10), { has_attachment: true, practice_bound: true }),
    browserTurn(1, at(10, "10:01")),
    browserTurn(2, at(10, "10:03"), { has_attachment: true }),
    { ...browserTurn(3, at(10)), prompt: privateFixtureText },
  ]);
  fx.write("config.json", JSON.stringify({ workDirs: ["/work"] }));
  const before = fs.readFileSync(codex);
  const result = fx.scan({ persist: true });
  const { snapshot: s } = result;
  assert.equal(s.instruction_breakdown.human_direct, 10);
  assert.equal(s.rings.drive.points, 16);
  assert.equal(s.rings.flow.completions, 1);
  assert.equal(s.rings.flow.evidence_level, "verified_terminal");
  assert.equal(s.sources.find(({ id }) => id === "activity_monitor").status, "unobserved");
  assert.equal(s.sources.find(({ id }) => id === "browser_web_ai").last_seen_at, at(10, "10:03"));
  for (const id of ["codex", "claude_code", "antigravity", "cursor", "workbuddy", "doubao", "claude_desktop", "browser_web_ai"]) {
    assert.equal(s.sources.find((source) => source.id === id).status, "active", id);
  }
  assert.equal(fx.scan({ scope: "personal" }).snapshot.instruction_breakdown.human_direct, 1);
  assert.equal(fx.scan({ scope: "work" }).snapshot.instruction_breakdown.human_direct, 3);
  assert.deepEqual(fs.readFileSync(codex), before);
  const persisted = fs.readFileSync(fx.file("state/watermark.json"), "utf8");
  for (const raw of [privateFixtureText, "practice-token", "/work/design", "codex-session"]) {
    assert.equal(persisted.includes(raw) || JSON.stringify(s).includes(raw), false);
  }
});

test("JSONL cursors retain partial lines and survive rotation, truncation and repeated events", (t) => {
  const fx = fixture(t);
  const first = { kind: "turn", id: "one", session_id: "test-session", timestamp: at(10, "10:00") };
  const next = { ...first, id: "two", timestamp: at(10, "10:05") };
  const third = { ...first, id: "three", timestamp: at(10, "10:10") };
  const encoded = JSON.stringify(next);
  const marker = encoded.indexOf("timestamp");
  const file = fx.write(codexPath, JSON.stringify(first) + "\n" + encoded.slice(0, marker));
  const scan = () => fx.scan({ persist: true }).snapshot.instruction_breakdown.human_direct;
  assert.equal(scan(), 1);
  const [cursor] = Object.values(readJson(fx.file("state/watermark.json")).files);
  assert.equal(cursor.byteOffset, Buffer.byteLength(JSON.stringify(first) + "\n"));
  assert.ok(cursor.size > cursor.byteOffset && cursor.inode && cursor.lastMtimeMs);
  fs.appendFileSync(file, encoded.slice(marker) + "\n");
  assert.equal(scan(), 2);
  assert.equal(scan(), 2);
  fs.renameSync(file, file.replace("rollout", "rotated"));
  fx.lines(codexPath, [next, third]);
  assert.equal(scan(), 3);
  fx.lines(codexPath, [{ ...third, id: "four", timestamp: at(10, "10:11") }]);
  assert.equal(scan(), 4);
  assert.equal(scan(), 4);
});

test("Cursor reads a SQLite fixture without mutating it and handles a missing SQLite tool", (t) => {
  const fx = fixture(t);
  const db = fx.file("sources/.config/Cursor/User/globalStorage/state.vscdb");
  fs.mkdirSync(path.dirname(db), { recursive: true });
  const sql = (query) => execFileSync("sqlite3", ["-batch", "-init", process.platform === "win32" ? "NUL" : "/dev/null", db, query], { cwd: fx.home });
  const bubble = (type, time) => JSON.stringify({ type, createdAt: at(10, time), text: privateFixtureText });
  sql(`CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO cursorDiskKV VALUES ('bubbleId:cursor-s:first', '${bubble(1, "10:00")}');
    INSERT INTO cursorDiskKV VALUES ('other-key', 'excluded');`);
  const before = fs.readFileSync(db);
  assert.equal(fx.scan({ persist: true }).snapshot.rings.drive.points, 1);
  assert.deepEqual(fs.readFileSync(db), before);
  assert.deepEqual(fs.readdirSync(path.dirname(db)), ["state.vscdb"]);
  assert.ok(Object.values(readJson(fx.file("state/watermark.json")).sqlite)[0].rowid > 0);
  assert.equal(fx.scan({ persist: true }).snapshot.rings.drive.points, 1);
  sql(`INSERT INTO cursorDiskKV VALUES ('bubbleId:cursor-s:second', '${bubble(2, "10:03")}');`);
  assert.equal(fx.scan({ persist: true }).snapshot.rings.drive.points, 1);
  sql(`UPDATE cursorDiskKV SET value = '${bubble(1, "10:03")}' WHERE key = 'bubbleId:cursor-s:second';`);
  assert.equal(fx.scan({ persist: true }).snapshot.rings.drive.points, 2);
  const missing = collectCursor(new Watermark(fx.file("isolated")), {
    sourceHome: fx.file("sources"), config: {}, sqlite() { throw Object.assign(new Error(), { code: "ENOENT" }); },
  });
  assert.equal(missing, false);
});

test("privacy filters recognized sessions and detects opaque or missing installations", (t) => {
  const fx = fixture(t);
  fx.write("config.json", JSON.stringify({ privacy: { whitelistDirs: ["/work"], blacklistKeywords: ["synthetic-secret"] } }));
  fx.lines(codexPath, [
    codexRow("09:00", "session_meta", { id: "session", cwd: "/work/a" }),
    codexRow("09:01", "event_msg", { type: "user_message", message: "synthetic-secret" }),
  ]);
  fx.write("sources/.gemini/antigravity/conversations/opaque.binary", Buffer.from([0, 1, 2]));
  const first = fx.scan({ persist: true }).snapshot;
  assert.equal(first.instruction_breakdown.human_direct, 0);
  assert.equal(first.sources.find((source) => source.id === "antigravity").status, "unobserved");
  assert.equal(first.day_state, "protected_rest");
  fs.unlinkSync(fx.file(codexPath));
  assert.equal(fx.scan({ now: at(11) }).snapshot.day_state, "source_unobserved");
});

test("Codex native wait evidence distinguishes verified completion from shutdown", (t) => {
  const fx = fixture(t);
  fx.lines(codexPath, [
    codexRow("08:00", "session_meta", { id: "codex-session", cwd: "/work/design" }),
    codexRow("08:01", "event_msg", { type: "turn_started", turn_id: "root" }),
    codexRow("08:02", "event_msg", { type: "item_completed", item: { type: "UserMessage" } }),
    codexRow("08:03", "event_msg", { type: "item_completed", item: {
      type: "CollabAgentToolCall", tool: "wait", agents_states: { "agent-1": "shutdown" },
    } }),
  ]);
  assert.equal(fx.scan({ persist: true }).snapshot.rings.drive.points, 1);
  fs.appendFileSync(fx.file(codexPath), JSON.stringify(codexRow("08:05", "event_msg", {
    type: "item_completed", item: { type: "CollabAgentToolCall", tool: "wait", agents_states: { "agent-2": { completed: null } } },
  })) + "\n");
  assert.equal(fx.scan({ persist: true }).snapshot.rings.drive.points, 10);
});

test("a live writer lock is respected and a departed writer's lock can be recovered", (t) => {
  const fx = fixture(t);
  const lock = fx.write("state/.write-lock", String(process.pid));
  assert.throws(() => fx.scan({ persist: true }), /locked by another writer/);
  assert.equal(fs.readFileSync(lock, "utf8"), String(process.pid));
  fs.writeFileSync(lock, "2147483647");
  assert.equal(fx.scan({ persist: true }).snapshot.schema_version, "1.1.0");
  assert.equal(fs.existsSync(lock), false);
});

test("Cursor observes committed WAL frames without changing the database or its sidecars", (t) => {
  const fx = fixture(t);
  const db = fx.file("sources/.config/Cursor/User/globalStorage/state.vscdb");
  const dir = path.dirname(db);
  fs.mkdirSync(dir, { recursive: true });
  const insert = JSON.stringify({ type: 1, createdAt: at(10, "10:00") });
  execFileSync("sqlite3", [
    "-batch", "-bail", "-init", process.platform === "win32" ? "NUL" : "/dev/null", db,
    "PRAGMA journal_mode=WAL; CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT);",
    "PRAGMA wal_checkpoint(TRUNCATE);", ".dbconfig no_ckpt_on_close on",
    `INSERT INTO cursorDiskKV VALUES ('bubbleId:cursor-s:wal-turn', '${insert}');`,
  ], { cwd: fx.home });
  const capture = () => Object.fromEntries(fs.readdirSync(dir).map((name) => {
    const file = path.join(dir, name);
    return [name, { bytes: fs.readFileSync(file), mtime: fs.statSync(file).mtimeMs }];
  }));
  const before = capture();
  assert.ok(before["state.vscdb-wal"].bytes.length > 32);
  assert.equal(fx.scan({ persist: true }).snapshot.instruction_breakdown.human_direct, 1);
  assert.deepEqual(capture(), before);
});

function codexIndex(fx, nowMs) {
  const codexDb = fx.file("sources/.codex/state_5.sqlite");
  fs.mkdirSync(path.dirname(codexDb), { recursive: true });
  execFileSync("sqlite3", ["-batch", "-init", process.platform === "win32" ? "NUL" : "/dev/null", codexDb,
    `CREATE TABLE threads (id TEXT, created_at INTEGER, updated_at INTEGER, created_at_ms INTEGER, updated_at_ms INTEGER,
      cwd TEXT, title TEXT, first_user_message TEXT, preview TEXT, has_user_event INTEGER, tokens_used INTEGER,
      archived INTEGER, attached_thread_parent_id TEXT, source TEXT, thread_source TEXT);
     CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT, status TEXT);
     INSERT INTO threads VALUES ('t-1', ${Math.floor(nowMs / 1000)}, ${Math.floor(nowMs / 1000)}, ${nowMs}, ${nowMs},
      '/work/app', 'Build onboarding', '${privateFixtureText}', '', 1, 25001, 0, NULL, 'cli', 'cli');
     INSERT INTO thread_spawn_edges VALUES ('t-1', 't-child', 'open');`,
  ]);
  return codexDb;
}

test("Codex counts six JSONL messages identically with an index, without node:sqlite and without the index", (t) => {
  const fx = fixture(t);
  const now = new Date().setUTCHours(12, 0, 0, 0);
  const db = codexIndex(fx, now);
  const before = fs.readFileSync(db);
  const message = (i) => ({
    timestamp: now - (6 - i) * 1000, type: "event_msg",
    payload: { type: "user_message", message: privateFixtureText, turn_id: `turn-${i}` },
  });
  fx.lines(codexPath, [
    { timestamp: now - 7000, type: "session_meta", payload: { id: "t-1" } },
    ...Array.from({ length: 6 }, (_, i) => message(i)),
  ]);
  // Each read starts with an empty watermark, so no branch can borrow another's results.
  const scan = (options) => fx.scan({ now, windowDays: 7, ...options }).snapshot;
  const indexed = scan();
  assert.equal(indexed.instruction_breakdown.human_direct, 6);
  assert.equal(indexed.instruction_breakdown.ai_delegated, 0);
  assert.equal(indexed.instruction_breakdown.delegation_ratio, null);
  assert.equal(indexed.rings.drive.points, 6);
  assert.equal(indexed.rings.flow.completions, 0);
  assert.equal(indexed.rings.flow.evidence_level, "insufficient");
  assert.equal(indexed.personal_records.max_single_turn_steps, 0);
  assert.equal(indexed.personal_records.longest_verified_active_minutes, 0);
  assert.equal(indexed.personal_records.max_daily_drive_points, 6);
  assert.deepEqual(scan({ scanMode: "full" }), indexed);
  assert.deepEqual(fs.readFileSync(db), before);
  if (typeof process.getBuiltinModule === "function") {
    const getBuiltin = process.getBuiltinModule;
    const mock = t.mock.method(process, "getBuiltinModule", (name) =>
      name === "node:sqlite" ? undefined : getBuiltin(name));
    assert.deepEqual(scan(), indexed);
    mock.mock.restore();
  }
  fs.unlinkSync(db);
  assert.deepEqual(scan({ persist: true }), indexed);
  const events = new Watermark(fx.home).events;
  assert.equal(events.length, 6);
  assert.ok(events.every((event) => event.kind === "turn" && !event.verified));
});

test("Codex reads unindexed turns and explicit results incrementally even with an unchanged index", (t) => {
  const fx = fixture(t);
  codexIndex(fx, Date.parse(at(10)));
  const file = fx.lines("sources/.codex/archived_sessions/rollout.jsonl", [
    codexRow("08:00", "session_meta", { id: "other" }),
    codexRow("08:01", "event_msg", { type: "user_message", message: "one" }),
    codexRow("08:02", "event_msg", { type: "user_message", message: "two" }),
  ]);
  const scan = () => fx.scan({ persist: true }).snapshot;
  const initial = scan();
  assert.equal(initial.instruction_breakdown.human_direct, 2);
  assert.equal(initial.rings.flow.evidence_level, "insufficient");
  fs.appendFileSync(file, [
    codexRow("08:03", "event_msg", { type: "exec_command_end", call_id: "a", exit_code: 0 }),
    codexRow("08:04", "event_msg", { type: "task_complete" }),
  ].map((row) => JSON.stringify(row)).join("\n") + "\n");
  const completed = scan();
  assert.equal(completed.personal_records.max_single_turn_steps, 1);
  assert.equal(completed.rings.flow.completions, 1);
  assert.equal(completed.rings.flow.evidence_level, "verified_terminal");
  assert.deepEqual(scan(), completed);
});

test("Codex retains simultaneous unkeyed messages and leaves unresolved waits unverified", (t) => {
  const fx = fixture(t);
  const messages = Array.from({ length: 6 }, (_, i) =>
    codexRow("08:01", "event_msg", { type: "user_message", message: `sample ${i}` }));
  const file = fx.lines(codexPath, [
    codexRow("08:00", "session_meta", { id: "t-1" }), ...messages.slice(0, 3),
  ]);
  const scan = () => fx.scan({ persist: true }).snapshot;
  assert.equal(scan().instruction_breakdown.human_direct, 3);
  fs.appendFileSync(file, [
    ...messages.slice(3),
    codexRow("08:02", "event_msg", { type: "collab_wait_end", agent_statuses: { one: "open", two: null } }),
  ].map((row) => JSON.stringify(row)).join("\n") + "\n");
  const result = scan();
  assert.equal(result.instruction_breakdown.human_direct, 6);
  assert.equal(result.rings.drive.points, 6);
  assert.equal(result.rings.flow.evidence_level, "insufficient");
  const waits = new Watermark(fx.home).events.filter(({ kind }) => kind === "delegate");
  assert.equal(waits.length, 2);
  assert.ok(waits.every((event) => !event.verified && event.status !== "success"));
  fs.renameSync(file, file.replace("rollout", "rotated"));
  assert.deepEqual(scan(), result);
});

test("Codex counts follow-ups within a turn once and deduplicates the mirrored user item", (t) => {
  const fx = fixture(t);
  fx.lines(codexPath, [
    codexRow("08:00", "session_meta", { id: "t-1" }),
    codexRow("08:00", "event_msg", { type: "turn_started", turn_id: "root" }),
    codexRow("08:01", "event_msg", { type: "user_message", message: "first" }),
    codexRow("08:01", "event_msg", { type: "item_completed", item: { type: "UserMessage", id: "mirror" } }),
    ...Array.from({ length: 5 }, (_, i) =>
      codexRow(`08:0${i + 2}`, "event_msg", { type: "user_message", message: `follow-up ${i}` })),
  ]);
  const { instruction_breakdown, rings } = fx.scan().snapshot;
  assert.equal(instruction_breakdown.human_direct, 6);
  assert.equal(rings.drive.points, 1); // One root intent, six distinct inputs.
  assert.equal(rings.flow.evidence_level, "insufficient");
});

test("Codex marks estimated metadata without crediting turns, completions or records", (t) => {
  const fx = fixture(t);
  const base = { session_id: "t-1", timestamp: at(10), turn_id: "root" };
  const estimate = { ...base, indexEstimate: true, verified: true, status: "success", timestamp: at(10, "10:01") };
  fx.lines(codexPath, [
    { ...base, kind: "turn", id: "root" },
    { ...base, kind: "turn", id: "second", turn_id: "second" },
    { ...estimate, kind: "turn", id: "extra" },
    ...["a", "b", "c"].map((id) => ({ ...estimate, kind: "tool_step", id })),
    { ...estimate, kind: "terminal", id: "done" },
    { ...estimate, kind: "delegate", id: "child" },
  ]);
  const { instruction_breakdown, personal_records, rings } = fx.scan({ persist: true }).snapshot;
  assert.equal(instruction_breakdown.human_direct, 2);
  assert.equal(personal_records.max_single_turn_steps, 0);
  assert.equal(personal_records.max_daily_drive_points, 2);
  assert.equal(rings.flow.evidence_level, "insufficient");
  assert.equal(rings.flow.completions, 0);
  const [cursor] = Object.values(new Watermark(fx.home).data.files);
  assert.equal(cursor.context.hasUnverifiedEstimates, true);
});

test("Codex replays unchanged rollouts after a legacy index scan even if the database is gone", (t) => {
  const fx = fixture(t);
  fx.lines(codexPath, [
    { kind: "turn", session_id: "t-1", id: "real", timestamp: at(10) },
    { kind: "tool_step", session_id: "t-1", turn_id: "real", id: "call", timestamp: at(10), exit_code: 0 },
  ]);
  const expected = fx.scan({ persist: true }).snapshot;
  const old = new Watermark(fx.home);
  for (const cursor of Object.values(old.data.files)) delete cursor.projection;
  old.setSqliteCursor(fx.file("sources/.codex/state_5.sqlite"), { signature: "[[],null,2]", supported: true });
  for (const [kind, id] of [["turn", "idx:t-1"], ["tool_step", "idx:t-1:step:1"],
    ["terminal", "idx:t-1:done"], ["delegate", "edge:t-1:child"]]) {
    const event = eventFrom("codex", {
      kind, id, session_id: "t-1", turn_id: "idx:t-1", timestamp: at(10, "10:01"), status: "success", verified: true,
    }, {});
    if (kind === "turn" || kind === "tool_step") event.indexEstimate = true;
    old.add(event);
  }
  old.save();
  assert.deepEqual(fx.scan().snapshot, expected);
  assert.deepEqual(fx.scan({ persist: true }).snapshot, expected);
  assert.equal(new Watermark(fx.home).events.length, 2);
});

test("SQLite alone supplies no Codex activity and other indexes still work without leaking raw text", (t) => {
  const fx = fixture(t);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const nowSql = nowIso.replace("T", " ").replace("Z", "123+00:00");

  const codexDb = codexIndex(fx, nowMs);
  const agDb = fx.file("sources/.gemini/antigravity/conversation_summaries.db");
  fs.mkdirSync(path.dirname(agDb), { recursive: true });
  execFileSync("sqlite3", [agDb,
    `CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, preview TEXT, step_count INTEGER,
      last_modified_time TEXT, last_user_input_time TEXT, status TEXT, parent_conversation_id TEXT, nesting_depth INTEGER, killed INTEGER);
     INSERT INTO conversation_summaries VALUES ('ag-1', 'Design ADR', '${privateFixtureText}', 5,
      '${nowSql}', '${nowSql}', 'DONE', NULL, 0, 0);`,
  ]);

  const cursorDb = fx.file("sources/.config/Cursor/User/globalStorage/conversation-search.db");
  fs.mkdirSync(path.dirname(cursorDb), { recursive: true });
  execFileSync("sqlite3", [cursorDb,
    `CREATE TABLE conversations (id TEXT, title TEXT, updated_at INTEGER, source TEXT, is_archived INTEGER);
     INSERT INTO conversations VALUES ('c-1', '${privateFixtureText}', ${nowMs}, 'composer', 0);`,
  ]);

  fx.write("config.json", JSON.stringify({ sourceScopes: { codex: "work" } }));
  const res = fx.scan({ persist: true, now: nowIso });
  assert.equal(res.snapshot.sources.find((s) => s.id === "codex").status, "unobserved");
  assert.equal(res.snapshot.sources.find((s) => s.id === "antigravity").status, "active");
  assert.equal(res.snapshot.sources.find((s) => s.id === "cursor").status, "active");
  assert.equal(res.snapshot.instruction_breakdown.human_direct, 2);
  assert.equal(res.snapshot.rings.drive.points, 6); // Antigravity multi-step (+5) + Cursor (+1)
  const persisted = fs.readFileSync(fx.file("state/watermark.json"), "utf8");
  assert.equal(persisted.includes(privateFixtureText) || JSON.stringify(res.snapshot).includes(privateFixtureText), false);

  const scanCodex = (options = {}) => fx.scan({ now: nowIso, scope: "work", ...options }).snapshot;
  for (const status of ["NULL", "'completed'"]) {
    execFileSync("sqlite3", [codexDb, `UPDATE thread_spawn_edges SET status = ${status}`]);
    const isolated = scanCodex({ persist: true });
    assert.equal(isolated.instruction_breakdown.human_direct, 0);
    assert.equal(isolated.instruction_breakdown.action_leverage, null);
    assert.equal(isolated.instruction_breakdown.leverage_ratio, null);
    assert.equal(isolated.rings.flow.evidence_level, "insufficient");
    assert.equal(isolated.personal_records.max_daily_drive_points, 0);
    assert.equal(isolated.personal_records.max_single_turn_steps, 0);
  }

  fx.lines(codexPath, [
    { id: "root", kind: "turn", timestamp: nowIso, session_id: "t-1" },
    ...Array.from({ length: 50 }, (_, i) => ({
      id: `step-${i}`, kind: "tool_step", timestamp: nowIso, session_id: "t-1", turn_id: "root", exit_code: 0,
    })),
  ]);
  assert.equal(scanCodex().instruction_breakdown.action_leverage, 50);
  assert.equal(scanCodex({ scanMode: "full" }).instruction_breakdown.action_leverage, 50);
});

test("collector plugin registry supports reversible register and dispose", () => {
  const reg = createCollectorRegistry();
  const dispose = reg.register({
    id: "custom_agent",
    label: "Custom Agent",
    kind: "local_cli",
    collect: () => true,
  });
  assert.deepEqual(reg.list().map((p) => p.id), ["custom_agent"]);
  const out = reg.collectAll({}, {});
  assert.equal(out.healthy.custom_agent, true);
  dispose();
  assert.deepEqual(reg.list(), []);
});

test("Antigravity brain transcript.jsonl USER_INPUT and PLANNER_RESPONSE work without SQLite", (t) => {
  const fx = fixture(t);
  fx.lines("sources/.gemini/antigravity/brain/conv-uuid-1/.system_generated/logs/transcript.jsonl", [
    { step_index: 0, type: "USER_INPUT", status: "DONE", created_at: at(10, "09:00"), content: privateFixtureText },
    { step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", created_at: at(10, "09:01"), tool_calls: [{ id: "tc-1" }, { id: "tc-2" }] },
    { step_index: 2, type: "PLANNER_RESPONSE", status: "DONE", created_at: at(10, "09:02"), tool_calls: [] },
  ]);
  const res = fx.scan({ persist: true, now: at(10, "10:00") });
  const ag = res.snapshot.sources.find((s) => s.id === "antigravity");
  assert.equal(ag.status, "active");
  assert.equal(ag.session_count, 1);
  assert.equal(res.snapshot.instruction_breakdown.human_direct, 1);
  assert.equal(res.snapshot.rings.flow.completions, 1);
  assert.equal(res.snapshot.rings.flow.evidence_level, "verified_terminal");
  const persisted = fs.readFileSync(fx.file("state/watermark.json"), "utf8");
  assert.equal(persisted.includes(privateFixtureText) || JSON.stringify(res.snapshot).includes(privateFixtureText), false);
});
