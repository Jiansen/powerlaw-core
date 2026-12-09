import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { daysEnding } from "../src/time.mjs";
import { readJson } from "../src/watermark.mjs";
import { at, fixture } from "./helpers.mjs";

const inv = (entries) => JSON.stringify({ entries });

test("an old mtime gives no stale verdict until all 30 days of actual usage coverage exist", (t) => {
  const fx = fixture(t);
  const target = fx.write("assets/template.md", "fixture template\n");
  const when = new Date("2026-08-15T12:00:00Z");
  fs.utimesSync(target, when, when);
  assert.equal(fx.scan().snapshot.tuneup_candidates.stale_skills_30d, null);
  assert.equal(fx.scan().trends90d, null);
  const days = daysEnding("2026-12-10", 90);
  const source = "sources/.codex/sessions/coverage.jsonl";
  const coverage = (dates) => dates.map((date) => ({
    kind: "usage_coverage", area: "skills", id: date, verified: true, timestamp: date + "T08:00:00Z",
  }));
  fx.lines(source, coverage(days.slice(-29)));
  assert.equal(fx.scan({ windowDays: 90 }).snapshot.tuneup_candidates.stale_skills_30d, null);
  fx.lines(source, coverage(days.slice(-30)));
  let result = fx.scan({ windowDays: 90 });
  assert.equal(result.snapshot.observed_days, 30);
  assert.equal(result.snapshot.tuneup_candidates.stale_skills_30d, 1);
  assert.equal(result.snapshot.tuneup_candidates.idle_tools_30d, null);
  assert.equal(result.trends90d, null);
  fx.lines(source, [...coverage(days), {
    kind: "asset_reused", id: "used", session_id: "session", timestamp: at(10),
    asset_id: "assets/template.md", explicit: true,
  }]);
  result = fx.scan({ windowDays: 90 });
  assert.equal(result.snapshot.observed_days, 90);
  assert.deepEqual(result.trends90d, { earlier: 0, recent: 0 });
  assert.equal(result.snapshot.tuneup_candidates.stale_skills_30d, 0);
});

test("Tune-up excludes healthy monitors and archives and restores exact bytes with checksum validation", (t) => {
  const fx = fixture(t);
  const bytes = Buffer.from([0, 10, 13, 255, 128, 96, 0, 5]);
  const original = fx.write("assets/idle.toml", bytes);
  fs.chmodSync(original, 0o640);
  fx.write("assets/monitor.toml", "fixture");
  fx.write("assets/green.toml", "fixture");
  fx.write("tuneup/inventory.json", inv([
    { root: "assets", file: "idle.toml", kind: "automation", identity: "idle" },
    { root: "assets", file: "monitor.toml", kind: "automation", identity: "monitor" },
    { root: "assets", file: "green.toml", kind: "automation", identity: "green" },
    { root: "assets", file: "../config.json", kind: "automation", identity: "idle" },
  ]));
  const runs = [];
  for (const [asset, status, healthy_monitor] of [["idle", "silent", false], ["monitor", "silent", true], ["green", "success", false]]) {
    for (let i = 1; i <= 3; i++) {
      runs.push({
        kind: "automation_run", id: `${asset}-${i}`, run_id: `${asset}-${i}`, asset_id: asset,
        timestamp: at(10, `08:0${i}`), status, healthy_monitor, verified: true, bucket: "bot_cron_or_interbot",
      });
    }
  }
  fx.lines("tuneup/usage/runs.jsonl", runs);
  const data = fx.scan();
  assert.equal(data.snapshot.tuneup_candidates.zombie_automations, 1);
  assert.equal(data.candidates.length, 1);
  const [candidate] = data.candidates;
  const rejected = fx.cli(["tuneup", "--archive", candidate.id]);
  assert.equal(rejected.status, 2);
  assert.deepEqual(fs.readFileSync(original), bytes);
  const archive = { type: "archive", id: candidate.id };
  const archived = fx.scan({ persist: true, action: archive }).actionResult;
  const checksum = createHash("sha256").update(bytes).digest("hex");
  assert.equal(archived.sha256, checksum);
  assert.equal(fs.existsSync(original), false);
  const dir = `archive/${archived.archive_id}`;
  assert.equal(readJson(fx.file(dir + "/manifest.json")).sha256, checksum);
  assert.deepEqual(fs.readFileSync(fx.file(dir + "/original")), bytes);

  const restore = { type: "restore", id: archived.archive_id };
  fs.writeFileSync(original, "concurrent edit");
  assert.throws(() => fx.scan({ persist: true, action: restore }), /different content/);
  assert.equal(fs.readFileSync(original, "utf8"), "concurrent edit");
  fs.unlinkSync(original);
  fs.writeFileSync(fx.file(dir + "/original"), "changed backup");
  assert.throws(() => fx.scan({ persist: true, action: restore }), /checksum mismatch/);
  assert.equal(fs.existsSync(original), false);
  fs.writeFileSync(fx.file(dir + "/original"), bytes);
  assert.equal(fx.scan({ persist: true, action: restore }).actionResult.restored, true);
  assert.deepEqual(fs.readFileSync(original), bytes);
  assert.equal(fs.statSync(original).mode & 0o777, 0o640);

  const second = fx.scan({ persist: true, now: at(10, "13:00"), action: archive }).actionResult;
  assert.notEqual(second.archive_id, archived.archive_id);
  assert.equal(fx.scan({ now: at(10, "13:10") }).snapshot.rings.compounding.points, 1);
});

test("new local assets and content revisions count while touching an existing file does not", (t) => {
  const fx = fixture(t);
  fx.scan({ now: at(10, "08:00"), persist: true });
  const file = fx.write("assets/rule.md", "first");
  assert.equal(fx.scan({ now: at(10, "09:00"), persist: true }).snapshot.rings.compounding.points, 2);
  fs.utimesSync(file, new Date(at(10)), new Date(at(10)));
  assert.equal(fx.scan({ now: at(10, "10:00"), persist: true }).snapshot.rings.compounding.points, 2);
  fs.writeFileSync(file, "changed");
  assert.equal(fx.scan({ now: at(10, "11:00"), persist: true }).snapshot.rings.compounding.points, 4);
});
