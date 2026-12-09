import test from "node:test";
import assert from "node:assert/strict";
import { Missions } from "../src/missions.mjs";
import { eventFrom } from "../src/adapters/common.mjs";
import { readJson } from "../src/watermark.mjs";
import { at, browserTurn, fixture } from "./helpers.mjs";

const start = (moveId, session) => ({ type: "mission", name: "start", moveId, session });
const task = (name, moveId, session) => ({ type: "mission", name, moveId, session });

test("the first browser probe earns only +1, then verified 1/3, 2/3 and 3/3 graduate a Move", (t) => {
  const fx = fixture(t);
  const scan = (now, action) => fx.scan({ now, persist: true, action });
  const attached = { has_attachment: true, practice_bound: true };
  const rows = [];
  const receive = (...items) => {
    rows.push(...items);
    fx.lines("browser-events/turns.jsonl", rows);
  };
  let result = scan(at(8, "08:00"), start("attachment_turn"));
  assert.equal(result.snapshot.mission_state.status, "probe_required");
  receive(browserTurn(1, at(8, "08:02"), attached));
  result = scan(at(8, "08:03"));
  assert.equal(result.probe.status, "connected");
  assert.equal(result.snapshot.mission_state.status, "active");
  assert.equal(result.snapshot.mission_state.consolidation_reps, 0);
  assert.equal(result.snapshot.rings.drive.points, 1);
  assert.equal(result.snapshot.rings.compounding.points, 0);
  assert.equal(scan(at(8, "08:04"), task("advance-stage")).actionResult, false);

  receive(browserTurn(2, at(8, "08:05"), attached), browserTurn(2, at(8, "08:05"), attached),
    browserTurn(1, at(8, "08:06"), { session_token: "other-token", has_attachment: true }));
  result = scan(at(8, "08:07"));
  assert.equal(result.snapshot.mission_state.consolidation_reps, 1);
  assert.equal(result.snapshot.mission_state.daily_wins_today, 1);
  assert.equal(result.snapshot.rings.compounding.points, 2);
  assert.equal(scan(at(8, "08:08")).snapshot.mission_state.consolidation_reps, 1);

  receive(browserTurn(3, at(8, "08:09"), attached), browserTurn(4, at(8, "08:10"), attached));
  result = scan(at(8, "08:11"));
  assert.equal(result.snapshot.mission_state.consolidation_reps, 2);
  assert.equal(result.snapshot.mission_state.daily_wins_today, 2);
  assert.equal(result.snapshot.mission_state.playbook_count, 0);
  receive(browserTurn(5, at(9, "10:05"), attached));
  result = scan(at(9, "10:06"));
  assert.equal(result.snapshot.mission_state.status, "consolidated");
  assert.equal(result.snapshot.mission_state.stage, 1);
  assert.equal(result.snapshot.mission_state.consolidation_reps, 3);
  assert.equal(result.snapshot.personal_records.first_move_consolidated_at, at(9, "10:05"));
  assert.equal(result.playbook[0].move_id, "attachment_turn");
  assert.deepEqual(readJson(fx.file("state/playbook.json")), result.playbook);
  assert.equal(scan(at(9, "10:07"), start("asset_reuse")).actionResult, false);

  result = scan(at(9, "10:08"), task("advance-stage"));
  assert.equal(result.actionResult, true);
  assert.equal(result.snapshot.mission_state.stage, 2);
  assert.equal(scan(at(9, "10:09"), task("advance-stage")).actionResult, false);
  result = scan(at(9, "10:10"), task("reuse", "attachment_turn", "reuse-session"));
  assert.equal(result.actionResult, true);
  receive(browserTurn(1, at(9, "10:11"), { session_token: "reuse-session" }));
  result = scan(at(9, "10:12"));
  assert.equal(result.playbook[0].verified_reuses, 1);
  assert.equal(result.snapshot.rings.compounding.explicit_asset_reuses, 1);
  assert.equal(scan(at(9, "10:13")).playbook[0].verified_reuses, 1);
});

test("snooze excludes its window and a rescue completion stays distinct from the first Move", (t) => {
  const fx = fixture(t);
  const scan = (now, action) => fx.scan({ now, persist: true, action });
  const events = "sources/.codex/sessions/events.jsonl";
  const rows = [];
  const receive = (id, time, session = "bound-session", attachment = true) => {
    rows.push({ id, timestamp: time, kind: "turn", session_id: session, has_attachment: attachment });
    fx.lines(events, rows);
  };
  receive("desktop-seed", at(7), "unbound", false);
  assert.equal(scan(at(7, "11:00"), start("attachment_turn", "bound-session")).snapshot.mission_state.status, "active");
  assert.equal(scan(at(7, "11:01"), task("snooze")).snapshot.mission_state.status, "snoozed");
  receive("snoozed", at(7, "11:02"));
  assert.equal(scan(at(7, "11:03")).snapshot.mission_state.consolidation_reps, 0);
  assert.equal(scan(at(8, "12:00")).snapshot.mission_state.consolidation_reps, 0);
  assert.equal(scan(at(8, "12:01"), task("switch", "attachment_summary")).actionResult, true);
  receive("other-session", at(8, "12:03"), "unbound");
  receive("valid1", at(8, "12:04"));
  receive("valid2", at(8, "12:05"));
  receive("valid3", at(9, "09:01"));
  assert.equal(scan(at(9, "09:02")).playbook[0].move_id, "attachment_summary");
  const state = readJson(fx.file("state/mission.json"));
  assert.equal(state.research[0].moveId, "attachment_turn");
  assert.equal(state.research[0].completedAt, null);
  assert.equal(state.research[0].rescues[0].completedAt, at(9, "09:01"));
});

test("opportunity window credits once and asset reuse requires a separate human task and an explicit invocation", (t) => {
  const fx = fixture(t);
  const next = (now) => new Missions(fx.home, { now, timezone: "UTC", ready: true });
  const event = (kind, id, when, fields = {}) => eventFrom("codex", {
    kind, id, timestamp: when, session_id: "practice-session", ...fields,
  }, {});
  const opts = (moveId) => ({ moveId, session: "practice-session" });
  let mission = next(at(6));
  mission.apply("start", opts("attachment_turn"));
  mission.save();
  mission = next(at(9));
  mission.observe([6, 7, 8].map((day) =>
    event("turn", `attachment-${day}`, at(day, "11:00"), { has_attachment: true })));
  assert.equal(mission.snapshot.status, "consolidated");
  assert.equal(mission.apply("advance-stage"), true);
  assert.equal(mission.apply("start", opts("opportunity_window")), true);
  mission.save();

  const opportunities = [
    { id: "first-window", end: at(9, "10:59") },
    { id: "second-window", end: at(9, "12:20") },
    { id: "third-window", end: at(10, "09:30") },
  ];
  mission = next(at(10));
  mission.observe([
    event("turn", "meeting-one", at(9, "11:00")),
    event("turn", "same-window", at(9, "11:05")),
    event("turn", "outside-window", at(9, "12:00")),
    event("turn", "meeting-two", at(9, "12:29")),
    event("turn", "meeting-three", at(10, "09:31")),
  ], opportunities);
  assert.equal(mission.snapshot.consolidation_reps, 3);
  assert.equal(mission.snapshot.daily_wins_today, 1);
  assert.equal(mission.apply("advance-stage"), true);
  assert.equal(mission.apply("start", opts("asset_reuse")), true);
  mission.save();

  mission = next(at(11));
  const created = event("asset_created", "saved", at(10, "10:10"), { asset_id: "template", turn_id: "creator", verified: true });
  mission.observe([
    created,
    event("asset_reused", "automatic", at(10, "10:11"), { asset_id: "template", automatic: true, explicit: true, turn_id: "other" }),
    event("asset_reused", "same-task", at(10, "10:12"), { asset_id: "template", explicit: true, turn_id: "creator" }),
    event("asset_reused", "separate", at(10, "10:13"), { asset_id: "template", explicit: true, turn_id: "other" }),
  ]);
  assert.equal(mission.snapshot.consolidation_reps, 1);
  assert.equal(mission.snapshot.stage, 3);
});

test("opening the weekly reflection is explicit and earns at most one point per week", (t) => {
  const fx = fixture(t);
  const scan = (day, action) => fx.scan({ now: at(day), persist: true, action });
  assert.equal(scan(8).snapshot.rings.compounding.points, 0);
  assert.equal(scan(8, task("reflect")).snapshot.rings.compounding.points, 1);
  assert.equal(scan(9, task("reflect")).snapshot.rings.compounding.points, 1);
  assert.equal(scan(14).snapshot.rings.compounding.points, 0);
});
