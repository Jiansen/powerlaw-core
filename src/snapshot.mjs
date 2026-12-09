import path from "node:path";
import { defaultCollectorRegistry } from "./adapters/registry.mjs";
import { parseStructured, readMetadata } from "./adapters/common.mjs";
import { activityWindows, sampleActivity, summarizeActivity } from "./activity-monitor.mjs";
import { getMove, Missions } from "./missions.mjs";
import { classifyDay, scoreEvents } from "./scoring.mjs";
import { validateSnapshotV1, validateSnapshotV11 } from "./sanitizer.mjs";
import { dayKey, daysEnding, shiftDay, timestamp } from "./time.mjs";
import { archiveCandidate, archiveEvents, assessTuneup, observeAssets, publicCandidates, restoreArchive } from "./tuneup.mjs";
import { hasCoverage, powerlawHome, readJson, sourceHome as defaultSourceHome, Watermark, withStateLock } from "./watermark.mjs";

const BROWSER = "browser_web_ai";
const ACTIVITY = "activity_monitor";
const kinds = {
  codex: "local_cli", antigravity: "desktop_agent", cursor: "desktop_agent", claude_code: "local_cli",
  workbuddy: "desktop_agent", doubao: "desktop_agent", claude_desktop: "desktop_agent",
  [BROWSER]: "browser_extension", [ACTIVITY]: "activity_monitor",
};

export function checkScanOptions(windowDays, scope) {
  return Number.isSafeInteger(windowDays) && windowDays >= 1 && windowDays <= 365 && ["all", "work", "personal"].includes(scope);
}

function check(snapshot, validate) {
  if (!validate(snapshot).ok) throw new Error("Snapshot failed metadata contract validation.");
  return snapshot;
}

function v1(data, legacy) {
  const { generated_at, window_days, scope, sources, instruction_breakdown, rings, tuneup_candidates, activity_context } = data;
  const { human_direct, ai_delegated, bot_cron_or_interbot, auto_e2e_test, leverage_ratio } = instruction_breakdown;
  return check({
    schema_version: "1.0.0", generated_at, window_days, scope,
    sources: sources.map(({ id, kind, status, session_count }) => ({
      id, kind, status: status === "disconnected" ? "unobserved" : status, session_count,
    })),
    instruction_breakdown: { human_direct, ai_delegated, bot_cron_or_interbot, auto_e2e_test, leverage_ratio: leverage_ratio ?? 0 },
    rings: {
      leverage: { score: Math.min(100, 100 * rings.drive.ratio), multi_step_ratio: legacy.multiStepRatio },
      clarity: {
        score: Math.min(100, 100 * rings.flow.ratio), clean_convergence_ratio: Math.min(1, rings.flow.ratio),
        long_firefight_sessions: rings.flow.long_friction_sessions, zombie_automations: tuneup_candidates.zombie_automations,
      },
      compounding: {
        score: Math.min(100, 100 * rings.compounding.ratio),
        reusable_assets_touched: rings.compounding.explicit_asset_reuses + rings.compounding.new_assets_created,
        active_goal_steps_verified: legacy.reps,
      },
    },
    activity_context: {
      tech_watch_categories: activity_context.tech_watch_apps,
      human_judgment_minutes: activity_context.human_judgment_minutes, actionable_gap_signals: [],
    },
    tuneup_candidates: Object.fromEntries(Object.entries(tuneup_candidates).map(([key, value]) => [key, value ?? 0])),
  }, validateSnapshotV1);
}

function collect(store, options, extraActivity) {
  const { home, now, timezone, config } = options;
  if (extraActivity) store.add(extraActivity);
  const { healthy, browser } = defaultCollectorRegistry.collectAll(store, options);
  readMetadata(store, [path.join(home, "tuneup", "usage")], (row) => parseStructured(store, "local_usage", row, config));
  const events = store.events.filter(({ at }) => at <= now);
  const activity = events.filter(({ kind }) => kind === "foreground").sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  healthy[ACTIVITY] = Boolean(activity && +new Date(now) - +new Date(activity.at) <= 2 * 60 * 60 * 1000);

  const evidence = Object.fromEntries(Object.keys(kinds).map((id) => [id, new Set()]));
  const history = {};
  for (const event of events) {
    const dates = evidence[event.source];
    if (!dates) continue;
    dates.add(dayKey(event.at, timezone));
    const entry = history[event.source] ??= { earliest: event.at, latest: event.at };
    if (event.at < entry.earliest) entry.earliest = event.at;
    if (event.at > entry.latest) entry.latest = event.at;
  }
  for (const id of Object.keys(kinds)) {
    const latest = id === BROWSER ? browser.lastSeen : id === ACTIVITY ? activity?.at : healthy[id] ? now : history[id]?.latest;
    store.markSource(id, { healthy: healthy[id], evidenceAt: latest }, now, timezone);
  }
  return { events, history, healthy, evidence, browser };
}

function sourceForDay(id, day, today, state, local, timezone, scopedEvents, usedToday) {
  const dates = state?.dates ?? {};
  const sessionCount = scopedEvents?.size ?? 0;
  const historicallyPresent = Boolean(state?.firstSignalAt && dayKey(state.firstSignalAt, timezone) < day) ||
    Boolean(local.history[id] && dayKey(local.history[id].earliest, timezone) < day);
  let status = "unobserved";
  const healthy = day === today ? local.healthy[id] : dates[day] ?? local.evidence[id].has(day);
  if (healthy) status = usedToday ? "active" : "idle";
  else if (historicallyPresent || day === today && state?.lastSeenAt) status = "disconnected";
  return { id, kind: kinds[id], status, session_count: sessionCount, last_seen_at: state?.lastSeenAt ?? null };
}

function aggregate(home, sourceHome, config, args) {
  const { now, timezone, scope, windowDays, action, persist } = args;
  const today = dayKey(now, timezone);
  const window = daysEnding(today, windowDays);
  const scopeMatches = (event) => scope === "all" || event.scope === scope;
  const store = new Watermark(home);
  const sample = action?.type === "activity" ? sampleActivity({
    now, config: config.activity, ...action.sampleOptions,
  }) : null;
  const local = collect(store, { home, sourceHome, config, now, timezone, windowDays, scanMode: args.scanMode ?? "fast" }, sample);
  const chosen = local.events.filter(scopeMatches);
  const sourceSessions = {};
  const usedToday = new Set();
  for (const event of chosen) {
    if (event.kind !== "turn" || !event.session || dayKey(event.at, timezone) < window[0]) continue;
    (sourceSessions[event.source] ??= new Set()).add(event.session);
    if (dayKey(event.at, timezone) === today) usedToday.add(event.source);
  }
  const sourcesFor = (day) => Object.keys(kinds).map((id) => sourceForDay(
    id, day, today, store.data.sources[id], local, timezone, day === today ? sourceSessions[id] : null, usedToday.has(id),
  ));
  const sources = sourcesFor(today);
  const historyDays = daysEnding(today, Math.max(90, windowDays, 7));
  const covered = new Set(historyDays.filter((date) => sourcesFor(date).some(
    ({ kind, status }) => kind !== ACTIVITY && ["active", "idle"].includes(status),
  )));
  store.data.observed_days = [...covered];

  const tune = assessTuneup(home, sourceHome, chosen, { today, timezone, coveredDays: covered, scope });
  observeAssets(store, tune.items, now);
  const archiveHistory = archiveEvents(home);
  const all = store.events.filter(({ at }) => at <= now);
  const ready = Boolean(local.browser.probeId || all.some((event) =>
    event.kind === "turn" && event.bucket === "human_direct" && event.source !== BROWSER));
  const missions = new Missions(home, { now, timezone, ready });
  const activity = activityWindows(all);
  missions.observe(all, activity.filter((item) => item.ended && item.category === "meeting"), local.browser.probeId);

  let actionResult = null;
  if (action?.type === "mission") {
    actionResult = missions.apply(action.name, action);
  } else if (action?.type === "archive") {
    const candidate = tune.candidates.find(({ id }) => id === action.id);
    actionResult = candidate ? archiveCandidate(home, sourceHome, candidate, now) : null;
  } else if (action?.type === "restore") {
    actionResult = restoreArchive(home, sourceHome, action.id);
  } else if (action?.type === "activity") {
    actionResult = sample ? "sampled" : "unobserved";
  }

  const score = scoreEvents([...all, ...missions.scoringEvents, ...archiveHistory].filter(scopeMatches), {
    now, timezone, windowStart: window[0], targets: config.targets, probeId: local.browser.probeId,
    firstMove: missions.firstGraduation,
  });
  const observed = new Set([...covered, ...score.humanDays]);
  const dayState = (day) => classifyDay(score.humanDays.has(day), day === today ? sources : sourcesFor(day));
  const calendar = daysEnding(today, 7).map((date) => ({
    date, state: dayState(date), drive_points: score.driveByDay.get(date) ?? 0,
  }));
  const scopedActivity = activity.filter((interval) => scopeMatches(interval) && dayKey(interval.end, timezone) >= window[0]);
  const snapshot = check({
    schema_version: "1.1.0", generated_at: now, window_days: windowDays,
    observed_days: window.filter((date) => observed.has(date)).length, timezone, scope, day_state: dayState(today),
    sources, instruction_breakdown: score.breakdown, rings: score.rings, calendar_7d: calendar,
    mission_state: missions.snapshot,
    activity_context: summarizeActivity(chosen, scopedActivity),
    tuneup_candidates: tune.counts, personal_records: score.records,
  }, validateSnapshotV11);

  if (persist) {
    store.save();
    missions.save();
  }

  let trend = null;
  if (hasCoverage(covered, today, 90)) {
    const since = shiftDay(today, -89);
    const mid = shiftDay(today, -44);
    const sum = (start, end) => daysEnding(shiftDay(end, -1), 45).reduce(
      (total, date) => total + (date >= start ? score.driveByDay.get(date) ?? 0 : 0), 0,
    );
    trend = { earlier: sum(since, mid), recent: sum(mid, shiftDay(today, 1)) };
  }

  const probeEvent = store.data.probeId && store.data.events[store.data.probeId];
  return {
    snapshot, legacySnapshot: () => v1(snapshot, score.legacy), playbook: missions.playbook,
    move: getMove(missions.snapshot.move_id), candidates: publicCandidates(tune.candidates), trends90d: trend, actionResult,
    probe: {
      status: probeEvent ? local.browser.healthy ? "connected" : "disconnected" : "probe_required",
      first_turn_at: probeEvent?.at ?? null, drive_points: probeEvent ? 1 : 0,
    },
  };
}

export function localSnapshot({
  home = powerlawHome(), sourceHome = defaultSourceHome(home), now = new Date(), timezone = Intl.DateTimeFormat().resolvedOptions().timeZone,
  windowDays = 14, scope = "all", persist = false, action, scanMode = "fast",
} = {}) {
  if (!checkScanOptions(windowDays, scope)) throw new RangeError("Invalid snapshot window or scope.");
  if (action && !persist) throw new Error("This command requires a local write transaction.");
  const config = readJson(path.join(home, "config.json"), {});
  const args = { now: timestamp(now), timezone, windowDays, scope, persist, action, scanMode };
  if (!args.now) throw new RangeError("Invalid snapshot date.");
  const run = () => aggregate(home, sourceHome, config, args);
  return persist ? withStateLock(home, run) : run();
}
