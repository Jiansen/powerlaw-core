import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { readJson, Watermark } from "../src/watermark.mjs";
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

test("fast-index SQLite adapters read Codex, Antigravity and Cursor indexes without leaking raw text", (t) => {
  const fx = fixture(t);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const nowSql = nowIso.replace("T", " ").replace("Z", "123+00:00");

  const codexDb = fx.file("sources/.codex/state_5.sqlite");
  fs.mkdirSync(path.dirname(codexDb), { recursive: true });
  execFileSync("sqlite3", [codexDb,
    `CREATE TABLE threads (id TEXT, created_at INTEGER, updated_at INTEGER, created_at_ms INTEGER, updated_at_ms INTEGER,
      cwd TEXT, title TEXT, first_user_message TEXT, preview TEXT, has_user_event INTEGER, tokens_used INTEGER,
      archived INTEGER, attached_thread_parent_id TEXT, source TEXT, thread_source TEXT);
     CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT, status TEXT);
     INSERT INTO threads VALUES ('t-1', ${Math.floor(nowMs / 1000)}, ${Math.floor(nowMs / 1000)}, ${nowMs}, ${nowMs},
      '/work/app', 'Build onboarding', '${privateFixtureText}', '', 0, 42000, 0, NULL, 'cli', 'cli');
     INSERT INTO thread_spawn_edges VALUES ('t-1', 't-child', 'completed');`,
  ]);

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
  assert.equal(res.snapshot.sources.find((s) => s.id === "codex").status, "active");
  assert.equal(res.snapshot.sources.find((s) => s.id === "antigravity").status, "active");
  assert.equal(res.snapshot.sources.find((s) => s.id === "cursor").status, "active");
  assert.equal(res.snapshot.instruction_breakdown.human_direct, 3);
  assert.equal(res.snapshot.rings.drive.points, 16); // Codex delegate (+10) + Antigravity multi-step (+5) + Cursor (+1)
  const persisted = fs.readFileSync(fx.file("state/watermark.json"), "utf8");
  assert.equal(persisted.includes(privateFixtureText) || JSON.stringify(res.snapshot).includes(privateFixtureText), false);

  const scanCodex = (options = {}) => fx.scan({ now: nowIso, scope: "work", ...options }).snapshot.instruction_breakdown;
  assert.equal(scanCodex().action_leverage, 11); // Baseline and one real delegation edge, no token-derived steps.
  assert.equal(scanCodex().leverage_ratio, 2);
  const oldWatermark = JSON.parse(persisted);
  for (const cursor of Object.values(oldWatermark.sqlite)) {
    cursor.signature = JSON.stringify(JSON.parse(cursor.signature).slice(0, 2));
  }
  for (const event of Object.values(oldWatermark.events)) delete event.indexEstimate;
  fx.write("state/watermark.json", JSON.stringify(oldWatermark));
  assert.equal(scanCodex({ persist: true }).action_leverage, 11);
  execFileSync("sqlite3", [codexDb, "UPDATE thread_spawn_edges SET status = NULL"]);
  assert.equal(scanCodex({ persist: true }).action_leverage, 1);
  execFileSync("sqlite3", [codexDb, "UPDATE thread_spawn_edges SET status = 'completed'"]);
  assert.equal(scanCodex({ persist: true }).action_leverage, 11);

  fx.lines(codexPath, [
    { id: "root", kind: "turn", timestamp: nowIso, session_id: "t-1" },
    ...Array.from({ length: 50 }, (_, i) => ({
      id: `step-${i}`, kind: "tool_step", timestamp: nowIso, session_id: "t-1", turn_id: "root", exit_code: 0,
    })),
  ]);
  assert.equal(scanCodex({ scanMode: "full" }).action_leverage, 60);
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
