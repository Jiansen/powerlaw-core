import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import vm from "node:vm";
import { activityWindows, sampleActivity, summarizeActivity } from "../src/activity-monitor.mjs";
import { validateSnapshotV1, validateSnapshotV11 } from "../src/sanitizer.mjs";
import { at, browserTurn, fixture } from "./helpers.mjs";

test("CLI reports the package version, a seven-day snapshot and structured Tune-up candidates", (t) => {
  const fx = fixture(t);
  const version = fx.cli(["--version"]);
  assert.equal(version.status, 0, version.stderr);
  assert.equal(version.stdout.trim(), "powerlaw 0.0.2");

  fx.write("sources/.codex/automations/idle/automation.toml", "fixture");
  fx.lines("tuneup/usage/runs.jsonl", [1, 2, 3].map((i) => ({
    kind: "automation_run", id: `run-${i}`, asset_id: "idle", timestamp: new Date(Date.now() - i * 1000).toISOString(),
    status: "silent", verified: true, bucket: "bot_cron_or_interbot",
  })));
  const result = fx.cli(["scan", "--window", "7", "--scope", "all"]);
  assert.equal(result.status, 0, result.stderr);
  const snapshot = JSON.parse(result.stdout);
  assert.ok(validateSnapshotV11(snapshot).ok);
  assert.equal(snapshot.schema_version, "1.1.0");
  assert.equal(snapshot.window_days, 7);
  assert.equal(snapshot.scope, "all");
  const list = fx.cli(["tuneup", "--list"]);
  assert.equal(list.status, 0, list.stderr);
  const { counts, candidates } = JSON.parse(list.stdout);
  assert.deepEqual(counts, snapshot.tuneup_candidates);
  assert.equal(counts.zombie_automations, 1);
  assert.equal(candidates.length, 1);
  assert.match(candidates[0].id, /^[a-f0-9]{24}$/);
  assert.equal(candidates[0].kind, "automation");
  assert.equal(candidates[0].reason, "repeated_ineffective_runs");
});

test("CLI defaults to v1.1, supports legacy scan, and emits a complete offline report", (t) => {
  const fx = fixture(t);
  fx.write("config.json", JSON.stringify({ targets: { drive: 1 } }));
  const now = new Date(Date.now() - 3000).toISOString();
  fx.lines("sources/.codex/sessions/events.jsonl", [{
    id: "one", kind: "turn", timestamp: now, session_id: "fixture", has_attachment: true, scope: "work",
    text: "Must remain confined to the fixture",
  }, ...["first", "second"].map((id) => ({
    id, kind: "tool_step", timestamp: now, session_id: "fixture", turn_id: "one", status: "success", scope: "work",
  }))]);
  fx.lines("tuneup/usage/outputs.jsonl", [{
    id: "verified-run", kind: "automation_run", timestamp: now, status: "success",
    verified: true, evidence_id: "fixture-output", scope: "work",
  }]);
  const scan = fx.cli(["scan", "--scope", "work", "--window", "14", "--html", "layer0.html"]);
  assert.equal(scan.status, 0, scan.stderr);
  const s = JSON.parse(scan.stdout);
  assert.equal(validateSnapshotV11(s).ok, true);
  assert.equal(s.instruction_breakdown.action_leverage, 10);
  assert.equal(s.instruction_breakdown.delegation_ratio, 1);
  const html = fs.readFileSync(fx.file("layer0.html"), "utf8");
  assert.match(html, /<dt>有效执行杠杆<\/dt><dd>10\.00x<\/dd>/);
  assert.match(html, /<dt>委派倍率<\/dt><dd>1\.00x<\/dd>/);
  assert.doesNotMatch(html, /(?:https?:)?\/\/[^\s<>"']+|<script\s+[^>]*src\s*=|<link\b|@import\b/i);
  assert.doesNotMatch(html, /Must remain confined/);
  for (const label of ["第一拍", "第二拍", "第三拍", "3 分钟现成小例", "我的顺手招数本", "调优与归档", "活动上下文",
    "90 天趋势", "个人纪录", "个人分享卡", "data-lap=\"yes\"", "200%", "navigator.clipboard", "powerlaw mission --start"]) {
    assert.ok(html.includes(label), label);
  }
  const share = html.match(/<section[^>]+aria-label="个人分享卡">([\s\S]*?)<\/section>/)[1];
  assert.equal([...share.matchAll(/<dt>/g)].length, 3);
  assert.equal([...html.matchAll(/<button type="button" data-stage="[1-5]"/g)].length, 5);
  assert.equal([...html.matchAll(/data-choice aria-pressed=/g)].length, 3);
  const legacy = fx.cli(["scan", "--schema-v1", "--html"]);
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.equal(validateSnapshotV1(JSON.parse(legacy.stdout)).ok, true);
  assert.equal(fs.existsSync(fx.file("powerlaw-report.html")), true);
  const active = fx.cli(["mission", "--start", "attachment_turn", "--session", "fixture"]);
  assert.equal(active.status, 0, active.stderr);
  assert.equal(JSON.parse(active.stdout).mission_state.status, "active");
  assert.equal(fx.cli(["scan", "--html"]).status, 0);
  const activeHtml = fs.readFileSync(fx.file("powerlaw-report.html"), "utf8");
  assert.match(activeHtml, /powerlaw mission --snooze/);
  assert.match(activeHtml, /powerlaw mission --switch attachment_summary/);
  assert.equal(JSON.parse(fx.cli(["mission", "--snooze"]).stdout).mission_state.status, "snoozed");
  assert.equal(fx.cli(["scan", "--window", "0"]).status, 2);
  assert.equal(fx.cli(["scan", "--scope", "unknown"]).status, 2);
});

test("MCP stdio handles JSON-RPC lifecycle, invalid requests and all five read-only tools", (t) => {
  const fx = fixture(t);
  const time = new Date(Date.now() - 1000).toISOString();
  fx.lines("browser-events/one.jsonl", [browserTurn(1, time)]);
  const rpc = (id, method, params) => JSON.stringify({ jsonrpc: "2.0", id, method, params });
  const names = ["get_snapshot", "get_mission_state", "list_playbook", "list_tuneup_candidates", "get_personal_records"];
  const response = fx.cli(["mcp"], { input: [
    rpc(1, "initialize", { protocolVersion: "2025-11-25", clientInfo: { name: "fixture", version: "0" }, capabilities: {} }),
    rpc(undefined, "notifications/initialized"), rpc(2, "ping"), rpc(3, "tools/list"),
    ...names.map((name, i) => rpc(4 + i, "tools/call", { name })),
    rpc(10, "tools/call", { name: "get_snapshot", arguments: { window_days: 0 } }),
    rpc(11, "tools/call", { name: "get_snapshot", arguments: { scope: null } }),
    rpc(12, "tools/call", { name: "archive_anything" }),
    rpc(13, "not-a-method"), "[]", "{{ bad json",
  ].join("\n") + "\n" });
  assert.equal(response.status, 0, response.stderr);
  assert.equal(response.stderr, "");
  const lines = response.stdout.trim().split("\n").map(JSON.parse);
  assert.deepEqual(lines.map((line) => line.id), [1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, null, null]);
  assert.equal(lines[0].result.protocolVersion, "2025-11-25");
  assert.deepEqual(lines[0].result.serverInfo, { name: "powerlaw", version: "0.0.2" });
  assert.deepEqual(lines[0].result.capabilities, { tools: {} });
  assert.ok(lines[2].result.tools.every(({ inputSchema }) =>
    inputSchema.type === "object" && inputSchema.additionalProperties === false));
  assert.deepEqual(lines[2].result.tools.map(({ name }) => name), names);
  assert.ok(lines[2].result.tools.every(({ annotations }) => annotations.readOnlyHint === true));
  const values = lines.slice(3, 8).map(({ result }) => JSON.parse(result.content[0].text));
  assert.equal(validateSnapshotV11(values[0]).ok, true);
  assert.deepEqual(values[1], values[0].mission_state);
  assert.deepEqual(values[2], []);
  assert.deepEqual(values[3], []);
  assert.deepEqual(values[4], values[0].personal_records);
  assert.deepEqual(lines.slice(8).map((line) => line.error.code), [-32602, -32602, -32602, -32601, -32600, -32700]);
  assert.equal(fs.existsSync(fx.file("state")), false);
  const viaCli = JSON.parse(fx.cli(["scan"]).stdout);
  const withoutTime = ({ generated_at, ...snapshot }) => snapshot;
  assert.deepEqual(withoutTime(values[0]), withoutTime(viaCli));
});

test("Chromium bridge receives only the allowed turn envelope and the CLI probes it immediately", (t) => {
  const fx = fixture(t);
  const frame = (data) => {
    const body = Buffer.from(JSON.stringify(data));
    const header = Buffer.alloc(4);
    if (os.endianness() === "LE") header.writeUInt32LE(body.length);
    else header.writeUInt32BE(body.length);
    return Buffer.concat([header, body]);
  };
  const turn = browserTurn(1, new Date(Date.now() - 1000).toISOString(), { has_attachment: true, practice_bound: true });
  const result = fx.cli(["bridge", "--native"], {
    encoding: null, input: Buffer.concat([frame({ ...turn, prompt: "sample" }), frame(turn), frame(turn)]),
  });
  assert.equal(result.status, 0, result.stderr.toString());
  const replies = [];
  let cursor = 0;
  while (cursor < result.stdout.length) {
    const size = os.endianness() === "LE" ? result.stdout.readUInt32LE(cursor) : result.stdout.readUInt32BE(cursor);
    replies.push(JSON.parse(result.stdout.subarray(cursor + 4, cursor + 4 + size).toString()));
    cursor += size + 4;
  }
  assert.deepEqual(replies, [{ ok: false }, { ok: true }, { ok: true }]);
  assert.equal(JSON.parse(fx.cli(["probe"]).stdout).status, "connected");
  assert.equal(JSON.parse(fx.cli(["scan"]).stdout).rings.drive.points, 1);
  const manifest = JSON.parse(fs.readFileSync(new URL("../extension/manifest.json", import.meta.url)));
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ["storage", "nativeMessaging", "alarms", "activeTab"]);
  assert.ok(!Object.hasOwn(manifest, "externally_connectable"));
});

test("the extension counts submitted user bubbles and binds only future turns in the current conversation", () => {
  const code = fs.readFileSync(new URL("../extension/content.js", import.meta.url), "utf8");
  const rows = [];
  const received = [];
  let now = 0;
  let changed;
  let message;
  class Element {
    constructor(id, hasAttachment = false) { this.id = id; this.hasAttachment = hasAttachment; }
    getAttribute() { return this.id; }
    matches() { return false; }
    querySelector() { return this.hasAttachment ? {} : null; }
    get textContent() { throw new Error("Extension must not read turn text"); }
  }
  rows.push(new Element("history"));
  const location = { hostname: "chatgpt.com", pathname: "/c/fixture-one" };
  vm.runInNewContext(code, {
    location, Date, Element, performance: { now: () => now },
    crypto: { randomUUID: () => "fixture-tab-token" },
    MutationObserver: class {
      constructor(callback) { changed = callback; }
      observe() {}
    },
    document: { querySelectorAll: () => rows, addEventListener() {}, documentElement: {} },
    chrome: { runtime: {
      onMessage: { addListener(callback) { message = callback; } },
      sendMessage(value) { received.push(JSON.parse(JSON.stringify(value))); return Promise.resolve(); },
    } },
  });
  changed();
  assert.equal(received.length, 0);
  now = 2000;
  message({ action: "practice_toggle", enabled: true }, {}, (state) => assert.equal(state.bound, true));
  rows.push(new Element("new-turn", true));
  changed();
  changed();
  assert.deepEqual(received, [{ action: "local_turn", record: {
    session_token: "fixture-tab-token", turn_seq: 1, has_attachment: true, practice_bound: true,
  } }]);
  location.pathname = "/c/fixture-two";
  rows.splice(0, rows.length, new Element("older-turn"));
  changed();
  message({ action: "practice_status" }, {}, (state) => assert.equal(state.bound, false));
  assert.equal(received.length, 1);
});

test("Activity Monitor only reports sampled process metadata and falls back without calling macOS on other systems", () => {
  const sample = (name, time) => sampleActivity({
    platform: "darwin", now: time, run(executable, args) {
      assert.equal(executable, "/usr/bin/osascript");
      assert.ok(args.at(-1).includes("frontmostApplication"));
      return JSON.stringify({ name, bundle: "example.app" });
    },
  });
  assert.equal(sampleActivity({ platform: "linux", run() { assert.fail("macOS command was invoked"); } }), null);
  assert.equal(sampleActivity({ platform: "win32", run() { assert.fail("macOS command was invoked"); } }), null);
  const samples = [
    sample("TencentMeeting", at(10, "08:00")), sample("TencentMeeting", at(10, "08:01")),
    sample("FreeCAD", at(10, "08:02")), sample("FreeCAD", at(10, "08:03")),
    sample("Preview", at(10, "08:04")), sample("Preview", at(10, "08:05")),
  ];
  const context = summarizeActivity(samples, activityWindows(samples));
  assert.deepEqual(context.tech_watch_apps, ["FreeCAD"]);
  assert.equal(context.tech_watch_minutes, 1);
  assert.equal(context.human_judgment_minutes, 2);
  assert.deepEqual(context.actionable_gap_signals, [{
    pattern_id: "meeting_followup_window", occurrences: 1, observed_foreground_minutes: 1,
  }]);
});

test("offline report invokes clipboard writes and switches between practice choices", async (t) => {
  const fx = fixture(t);
  const rendered = fx.cli(["scan", "--html", "interactions.html"]);
  assert.equal(rendered.status, 0, rendered.stderr);
  const html = fs.readFileSync(fx.file("interactions.html"), "utf8");
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  let onClick;
  let copied;
  const toast = { hidden: true };
  const attributes = [{}, {}, {}];
  const choices = attributes.map((attrs) => ({
    dataset: {}, hasAttribute: (name) => name === "data-choice",
    setAttribute(name, value) { attrs[name] = value; }, closest() { return this; },
  }));
  for (const choice of choices) choice.parentElement = { querySelectorAll: () => choices };
  vm.runInNewContext(script, {
    document: {
      getElementById(id) { assert.equal(id, "toast"); return toast; },
      querySelector(id) { assert.equal(id, "#starter"); return { textContent: "开场白测试" }; },
      addEventListener(name, listener) { assert.equal(name, "click"); onClick = listener; },
    },
    navigator: { clipboard: { async writeText(value) { copied = value; } } },
    setTimeout: () => 0, clearTimeout() {},
  });
  onClick({ target: choices[1] });
  assert.deepEqual(attributes, [{ "aria-pressed": "false" }, { "aria-pressed": "true" }, { "aria-pressed": "false" }]);
  onClick({ target: {
    dataset: { copy: "#starter" }, closest() { return this; }, hasAttribute: () => false,
  } });
  await new Promise(setImmediate);
  assert.equal(copied, "开场白测试");
  assert.equal(toast.textContent, "已复制");
  assert.equal(toast.hidden, false);
});
