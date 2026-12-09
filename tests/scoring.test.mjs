import test from "node:test";
import assert from "node:assert/strict";
import { eventFrom } from "../src/adapters/common.mjs";
import { scoreEvents, scoreCompounding } from "../src/scoring.mjs";
import { at, browserTurn, fixture } from "./helpers.mjs";

const event = (kind, id, timestamp, fields = {}, source = "codex") =>
  eventFrom(source, { kind, id, timestamp, session_id: "session", ...fields }, {});
const run = (events, options = {}) => scoreEvents(events, {
  now: at(10, "22:00"), timezone: "UTC", windowStart: "2026-12-04", ...options,
});
const step = (id, time, fields = {}) =>
  event("tool_step", id, time, { turn_id: "root", status: "success", ...fields });
const sessionSteps = (session, count) => Array.from({ length: count }, (_, i) =>
  step(`step-${i}`, at(10, "11:00"), { session_id: session }));

test("Action Leverage uses a 1x Q&A baseline and requires a human turn", () => {
  assert.equal(run([]).breakdown.action_leverage, null);
  const web = ["question", "followup", "clarification"].map((id) =>
    event("turn", id, at(10), {}, "browser_web_ai"));
  const browserStep = event("tool_step", "browser-tool", at(10, "10:01"), {
    turn_id: "question", status: "success",
  }, "browser_web_ai");
  const breakdown = run([...web, browserStep]).breakdown;
  assert.equal(breakdown.action_leverage, 1);
  assert.equal(breakdown.delegation_ratio, null);
  assert.equal(breakdown.leverage_ratio, null);
});

test("Action Leverage counts 50 solo tool steps and normalizes by human turns in the session", () => {
  const root = event("turn", "root", at(10));
  const steps = sessionSteps("session", 50);
  const solo = run([root, ...steps]).breakdown;
  assert.ok(solo.action_leverage > 1, `Expected a lift from 50 steps, got ${solo.action_leverage}`);
  assert.equal(solo.delegation_ratio, 1);
  assert.equal(solo.leverage_ratio, 1);
  const followups = Array.from({ length: 4 }, (_, i) => event("turn", `followup-${i}`, at(10, `10:0${i + 1}`)));
  assert.equal(run([root, ...followups, ...steps]).breakdown.action_leverage, 10);
});

test("Action Leverage caps a 3,621-step session and keeps one outlier from moving a typical window", () => {
  const typical = Array.from({ length: 8 }, (_, i) => {
    const session_id = `regular-${i}`;
    return [event("turn", "root", at(10), { session_id }), ...sessionSteps(session_id, 4)];
  }).flat();
  const spike = event("turn", "root", at(10), { session_id: "spike" });
  const long = sessionSteps("spike", 3621);
  assert.equal(run([spike, ...long]).breakdown.action_leverage, 60);
  assert.equal(run(typical).breakdown.action_leverage, 4);
  assert.equal(run([...typical, spike, ...long]).breakdown.action_leverage, 4);
});

test("Action Leverage increases for distinct verified subagents and verified automation output", () => {
  const turns = [event("turn", "root", at(10)), event("turn", "followup", at(10, "10:01"))];
  const steps = sessionSteps("session", 12);
  const delegate = (id, time, fields = {}) => event("delegate", id, time, {
    parent_intent_id: "root", run_id: id, status: "success", verified: true, ...fields,
  });
  const automation = (id, time, fields = {}) => event("automation_run", id, time, {
    run_id: id, evidence_id: `output-${id}`, status: "success", verified: true, ...fields,
  }, "local_usage");
  const children = ["child-one", "child-two", "child-three"].map((id) => delegate(id, at(10, "11:20")));
  const outputs = ["first", "second"].map((id) => automation(id, at(10, "11:30")));
  const solo = [...turns, ...steps];
  const team = [...solo, ...children];
  const combined = [...team, ...outputs];
  assert.equal(run(solo).breakdown.action_leverage, 6);
  assert.equal(run(team).breakdown.action_leverage, 21);
  const breakdown = run(combined).breakdown;
  assert.equal(breakdown.action_leverage, 29);
  assert.equal(breakdown.ai_delegated, 1);
  assert.equal(breakdown.delegation_ratio, 1.5);
  assert.equal(breakdown.leverage_ratio, 1.5);

  const noise = [
    delegate("repeat", at(10, "11:21"), { run_id: "child-one" }),
    delegate("failed-child", at(10, "11:21"), { status: "failed" }),
    delegate("unverified-child", at(10, "11:21"), { verified: false }),
    delegate("orphan", at(10, "11:21"), { parent_intent_id: "missing" }),
    automation("repeat", at(10, "11:31"), { run_id: "first", evidence_id: "output-first" }),
    automation("same-output", at(10, "11:31"), { evidence_id: "output-second" }),
    automation("no-output", at(10, "11:31"), { evidence_id: undefined, exit_code: 0 }),
    automation("unverified", at(10, "11:31"), { verified: false }),
    automation("superseded", at(10, "11:31")),
    automation("silent", at(10, "11:32"), { run_id: "superseded", status: "silent" }),
    automation("outside-window", at(3)),
    automation("future", at(11)),
  ];
  assert.equal(run([...combined, ...noise]).breakdown.action_leverage, 29);
  assert.equal(run(outputs).breakdown.action_leverage, null);
});

test("same intent pays only the highest verified tier and settles upgrades on the evidence day", () => {
  const root = event("turn", "root", at(8), { has_attachment: true });
  const child = event("turn", "child", at(9), { parent_intent_id: "root" });
  const steps = ["s1", "s2", "s3"].map((id, i) =>
    step(id, at(9, `11:0${i}`), { turn_id: "child", bucket: "ai_delegated" }));
  const completion = event("delegate", "done", at(10), {
    parent_intent_id: "child", run_id: "delegation", status: "success", verified: true,
  });
  const first = run([root, child, ...steps]);
  assert.equal(first.driveByDay.get("2026-12-08"), 2);
  assert.equal(first.driveByDay.get("2026-12-09"), 3);
  const upgraded = run([root, child, ...steps, completion, completion]);
  assert.deepEqual([...upgraded.driveByDay.values()], [2, 3, 5]);
  assert.equal([...upgraded.driveByDay.values()].reduce((sum, points) => sum + points), 10);
  assert.equal(upgraded.breakdown.ai_delegated, 1);
  assert.equal(upgraded.records.max_single_turn_steps, 3);
  assert.equal(upgraded.records.max_daily_drive_points, 5);

  const earlierTier = event("turn", "root-open", at(10), { turn_id: "root" });
  const attachmentUpdate = event("turn", "attachment-update", at(10, "10:01"), { turn_id: "root", has_attachment: true });
  assert.equal(run([earlierTier, attachmentUpdate]).rings.drive.points, 2);
});

test("failed, cancelled and orphan delegated runs earn no Drive upgrade", () => {
  const root = event("turn", "root", at(10));
  const delegated = (id, status, fields = {}) => event("delegate", id, at(10, "11:00"), {
    parent_intent_id: "root", status, verified: true, ...fields,
  });
  const events = [
    root, delegated("failed", "success", { exit_code: 1 }), delegated("cancelled", "cancelled"),
    delegated("unverified", "success", { verified: false }),
    delegated("orphan", "success", { parent_intent_id: "missing" }),
    ...["r1", "r2", "r3", "r4"].map((id) => step(id, at(10, "11:30"), { status: "failed", retry: true })),
    event("turn", "bot", at(10), { bucket: "bot_cron_or_interbot" }),
    event("turn", "test", at(10), { bucket: "auto_e2e_test" }),
  ];
  const score = run(events);
  assert.equal(score.rings.drive.points, 1);
  assert.equal(score.breakdown.bot_cron_or_interbot, 1);
  assert.equal(score.breakdown.auto_e2e_test, 1);
  assert.equal(run(events.slice(1)).rings.drive.points, 0);
});

test("Flow distinguishes zero, desktop terminal evidence and web-only multi-turn evidence", () => {
  assert.deepEqual(run([]).rings.flow, {
    completions: 0, target: 2, ratio: 0, evidence_level: "insufficient", long_friction_sessions: 0, period: "daily",
  });
  const first = event("turn", "root", at(10, "08:00"));
  const second = event("turn", "second", at(10, "08:02"));
  const terminal = event("terminal", "terminal", at(10, "08:03"), { turn_id: "second", exit_code: 0 });
  assert.equal(run([first, second]).rings.flow.completions, 0);
  const errorLoop = Array.from({ length: 5 }, (_, i) => step(`err${i}`, at(10, `08:${10 + i}`), { status: "failed" }));
  const desktop = run([first, second, terminal, ...errorLoop]).rings.flow;
  assert.equal(desktop.completions, 1);
  assert.equal(desktop.evidence_level, "verified_terminal");
  assert.equal(desktop.long_friction_sessions, 1);
  assert.equal(run([first, second, ...errorLoop, { ...terminal, at: at(10, "08:30") }]).rings.flow.completions, 0);

  const web = (i) => event("turn", `message-${i}`, at(10, `09:${String(i).padStart(2, "0")}`), {}, "browser_web_ai");
  const two = run([web(0), web(1), web(2)], { probeId: web(0).id });
  assert.equal(two.breakdown.leverage_ratio, null);
  assert.equal(two.rings.flow.evidence_level, "multi_turn_only");
  assert.equal(two.rings.flow.completions, 1);
  const thrash = run([first, second, terminal, ...Array.from({ length: 36 }, (_, i) => web(i))]);
  assert.equal(thrash.rings.flow.completions, 1);
  assert.equal(thrash.rings.flow.long_friction_sessions, 1);
});

test("Compounding selects one high-priority event and caps explicit use without crediting auto-load", () => {
  const a = at(10);
  const e = (kind, id, more) => ({ at: a, id, kind, bucket: "human_direct", ...more });
  const out = scoreCompounding([
    e("asset_created", "revision", { verified: true, evidence: "same" }),
    e("asset_reused", "use", { explicit: true, evidence: "same" }),
    e("move_rep", "consolidate", { evidence: "same" }),
    ...["a", "b", "c"].map((id) => e("asset_reused", id, { explicit: true })),
    e("asset_reused", "automatic", { explicit: false }),
    e("asset_reused", "bot", { explicit: true, bucket: "bot_cron_or_interbot" }),
    e("asset_created", "new", { verified: true }),
    e("reflection", "one", { explicit: true }), e("reflection", "two", { explicit: true }),
    e("archive", "same-archive"), e("archive", "same-archive"),
  ], "2026-12-10", "UTC");
  assert.deepEqual(out, { points: 8, explicit_asset_reuses: 2, new_assets_created: 1, reps: 1 });
});

test("active PB subtracts sleep, approval, and retry intervals and splits on human takeover", () => {
  const interval = (id, start, end, status, fields = {}) => event("interval", id, at(10, end), {
    turn_id: "root", started_at: at(10, start), ended_at: at(10, end), status, verified: true, ...fields,
  });
  const root = event("turn", "root", at(10, "00:00"), { has_attachment: true });
  const terminal = event("terminal", "unverified-end", at(9, "18:00"), { turn_id: "unverified", verified: true, status: "success" });
  const records = run([
    root, interval("active", "00:00", "09:00", "active"),
    interval("sleep", "00:40", "01:50", "sleep"),
    interval("wait", "03:00", "03:10", "approval_wait"),
    interval("retry", "04:00", "04:30", "retry"),
    event("takeover", "takeover", at(10, "06:45"), { turn_id: "root", takeover: true }),
    interval("unverified", "09:00", "20:00", "active", { verified: false }),
    event("turn", "unverified", at(9, "12:00")),
    terminal,
    ...["s1", "s2", "s3"].map((id, i) => step(id, at(10, `10:0${i}`))),
  ], { windowStart: "2026-12-10", targets: { drive: 1 } });
  assert.equal(records.records.longest_verified_active_minutes, 135);
  assert.equal(records.records.longest_span_unverified_minutes, 360);
  assert.equal(records.records.max_single_turn_steps, 3);
  assert.equal(records.records.max_daily_drive_points, 5);
  assert.equal(records.rings.drive.ratio, 5);
});

test("calendar leaves a disconnected browser visible even with a healthy local source", (t) => {
  const fx = fixture(t);
  const file = "sources/.codex/sessions/health.jsonl";
  // Codex rollouts use JSONL; this known metadata stream provides a healthy source without turns.
  fx.write("sources/.gemini/antigravity/metadata/health.json", "[]");
  const initial = fx.scan({ now: at(8), persist: true }).snapshot;
  assert.equal(initial.day_state, "protected_rest");
  fx.lines("browser-events/browser.jsonl", [browserTurn(1, at(9, "09:00"))]);
  const web = fx.scan({ now: at(9), persist: true }).snapshot;
  assert.equal(web.day_state, "observed");
  assert.equal(web.rings.drive.points, 1);
  const dropped = fx.scan({ now: at(10), persist: true }).snapshot;
  assert.equal(dropped.day_state, "source_unobserved");
  assert.equal(dropped.sources.find(({ id }) => id === "browser_web_ai").status, "disconnected");
  assert.deepEqual(dropped.calendar_7d.slice(-3).map(({ state }) => state), [
    "protected_rest", "observed", "source_unobserved",
  ]);
  fx.lines(file, [{ kind: "turn", timestamp: at(10, "09:30"), id: "human", session_id: "local" }]);
  const mixed = fx.scan({ now: at(10) }).snapshot;
  assert.equal(mixed.day_state, "observed");
  assert.equal(mixed.rings.drive.points, 1);
  assert.equal(mixed.sources.find(({ id }) => id === "browser_web_ai").status, "disconnected");
});

test("distinct sessions keep separate intentions even when their local turn identifiers coincide", () => {
  const root = event("turn", "one", at(10), { turn_id: "fixture-turn" });
  const independent = event("turn", "one", at(10), { turn_id: "fixture-turn", session_id: "independent" });
  assert.equal(run([root, independent]).rings.drive.points, 2);
});
