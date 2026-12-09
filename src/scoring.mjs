import { dayKey, weekStart } from "./time.mjs";

const DIRECT = "human_direct";
const DELEGATED = "ai_delegated";
const BROWSER = "browser_web_ai";
const terminalStatuses = new Set(["success", "failed", "cancelled"]);
const automationResults = new Set([...terminalStatuses, "silent", "ineffective", "healthy"]);

function groupBy(items, keyOf) {
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return groups;
}

export function orderedEvents(events) {
  return [...events].sort((a, b) => a.at.localeCompare(b.at) ||
    Number(b.kind === "turn") - Number(a.kind === "turn") || a.id.localeCompare(b.id));
}

function human(event) {
  return event.kind === "turn" && event.bucket === DIRECT;
}

function attachIntents(events) {
  const groups = new Map();
  const byIntent = new Map();
  const locator = (session, intent) => `${session}:${intent}`;
  for (const event of events) {
    if (!event.intent || !(human(event) || event.parent && event.parent !== event.intent)) continue;
    const id = locator(event.session, event.intent);
    const instances = byIntent.get(event.intent) ?? new Map();
    if (human(event)) {
      if (!groups.has(id)) groups.set(id, { root: event, events: [] });
      instances.set(event.session, { id, root: true, session: event.session });
    } else if (!instances.has(event.session)) {
      instances.set(event.session, { id, parent: event.parent, session: event.session });
    }
    byIntent.set(event.intent, instances);
  }
  const rootFor = (event) => {
    let cursor = event.parent ?? event.intent;
    let session = event.session;
    const visited = new Set();
    while (cursor) {
      const instances = byIntent.get(cursor);
      if (!instances) break;
      const node = instances.get(session) ?? (instances.size === 1 ? instances.values().next().value : null);
      if (!node || visited.has(node.id)) break;
      if (node.root) return node.id;
      visited.add(node.id);
      cursor = node.parent;
      session = node.session;
    }
    return null;
  };
  for (const event of events) {
    const root = human(event) ? locator(event.session, event.intent) : rootFor(event);
    if (root && (event.bucket === DIRECT || event.bucket === DELEGATED)) groups.get(root)?.events.push(event);
  }
  return { groups, rootFor };
}

function latestResults(events, kind, keyOf, results = terminalStatuses) {
  const latest = new Map();
  for (const event of events) {
    if (event.kind !== kind || !results.has(event.status)) continue;
    const key = keyOf(event);
    const previous = latest.get(key);
    if (!previous || previous.at < event.at || previous.at === event.at && event.status !== "success") {
      latest.set(key, event);
    }
  }
  return [...latest.values()];
}

function settleDrive(groups, timezone, probeId) {
  const points = new Map();
  let maxSteps = 0;
  let multiStep = 0;
  let rootCount = 0;
  for (const { root, events } of groups.values()) {
    rootCount++;
    const potential = [{ at: root.at, tier: 1 }];
    const steps = latestResults(events, "tool_step", (event) => event.step ?? event.id);
    maxSteps = Math.max(maxSteps, steps.filter((event) => !event.retry || event.status === "success").length);

    if (root.id !== probeId) {
      for (const event of events) {
        if (human(event) && event.attachment) potential.push({ at: event.at, tier: 2 });
      }
      const successfulSteps = orderedEvents(steps.filter((event) => event.status === "success"));
      if (successfulSteps.length >= 3) {
        multiStep++;
        potential.push({ at: successfulSteps[2].at, tier: 5 });
      }
      const delegated = latestResults(events, "delegate", (event) => event.run ?? event.intent ?? event.id);
      const successful = delegated.filter((event) => event.bucket === DELEGATED && event.verified && event.status === "success");
      for (const event of successful) potential.push({ at: event.at, tier: 10 });
    }

    let settled = 0;
    for (const { at, tier } of potential.sort((a, b) => a.at.localeCompare(b.at))) {
      if (at < root.at || tier <= settled) continue;
      const date = dayKey(at, timezone);
      points.set(date, (points.get(date) ?? 0) + tier - settled);
      settled = tier;
    }
  }
  return { points, maxSteps, multiStepRatio: rootCount ? multiStep / rootCount : 0 };
}

function scoreFlow(events, today, timezone, probeId) {
  const bySession = groupBy(events.filter((event) => event.session && event.id !== probeId &&
    (event.bucket === DIRECT || event.bucket === DELEGATED)), (event) => event.session);
  let completions = 0;
  let longFriction = 0;
  let terminalEvidence = false;
  let webEvidence = false;

  for (const session of bySession.values()) {
    const targets = new Map();
    let turns = 0;
    let toolSteps = 0;
    let errors = 0;
    let friction = false;
    let completedAt = null;
    let secondTurnAt = null;
    let frictionToday = false;
    const browser = session[0].source === BROWSER;
    for (const event of session) {
      const date = dayKey(event.at, timezone);
      if (human(event)) {
        turns++;
        const target = event.target ?? event.session;
        const count = (targets.get(target) ?? 0) + 1;
        targets.set(target, count);
        if (count > 35) {
          friction = true;
          frictionToday ||= date === today;
        }
        if (turns === 2) secondTurnAt = date;
      }
      if (event.kind === "tool_step" && terminalStatuses.has(event.status)) {
        if (event.status === "success") toolSteps++;
        errors = event.status === "failed" ? errors + 1 : 0;
        if (errors >= 5) {
          friction = true;
          frictionToday ||= date === today;
        }
      }
      if (event.kind === "terminal" && event.verified && terminalStatuses.has(event.status) && (turns >= 2 || toolSteps >= 2)) {
        terminalEvidence ||= date === today;
        if (!friction && event.status === "success") completedAt ??= date;
      }
    }
    if (browser && secondTurnAt) {
      const lastDay = dayKey(session.at(-1).at, timezone);
      webEvidence ||= lastDay === today;
      if (!friction) completedAt = secondTurnAt;
    }
    if (completedAt === today) completions++;
    if (frictionToday) longFriction++;
  }
  return {
    completions, long_friction_sessions: longFriction,
    evidence_level: terminalEvidence ? "verified_terminal" : webEvidence ? "multi_turn_only" : "insufficient",
  };
}

function typicalActionLeverage(samples, humanTurns) {
  // Give each human turn its session's per-turn rate. Lower percentile ranks
  // keep a lone high session out of the upper estimate even in small windows.
  const medianRank = Math.floor((humanTurns - 1) * 0.5);
  const upperRank = Math.floor((humanTurns - 1) * 0.75);
  let seen = 0;
  let median;
  for (const { ratio, turns } of samples.sort((a, b) => a.ratio - b.ratio)) {
    seen += turns;
    if (seen > medianRank) median ??= ratio;
    if (seen > upperRank) return (median + ratio) / 2;
  }
}

function actionLeverage(events, groups, rootFor) {
  const turnsBySession = groupBy(events.filter((event) => human(event) && event.session), (event) => event.session);
  if (!turnsBySession.size) return null;

  const execution = events.filter((event) => event.source !== BROWSER && !event.indexEstimate &&
    (event.kind === "tool_step" && [DIRECT, DELEGATED].includes(event.bucket) ||
     event.kind === "delegate" && event.bucket === DELEGATED));
  const executionBySession = groupBy(execution, (event) => event.bucket === DIRECT
    ? event.session : groups.get(rootFor(event))?.root.session);
  const samples = [];
  let humanTurns = 0;
  for (const [session, inputs] of turnsBySession) {
    const observed = inputs.filter((event) => !event.indexEstimate);
    const turns = new Set((observed.length ? observed : inputs).map((event) => event.intent ?? event.id)).size;
    const evidence = executionBySession.get(session) ?? [];
    const steps = latestResults(evidence, "tool_step", (event) => `${event.session}:${event.step ?? event.id}`)
      .filter((event) => event.status === "success").length;
    const children = latestResults(evidence, "delegate", (event) => event.run ?? event.id)
      .filter((event) => event.status === "success" && event.verified).length;
    const units = Math.min(60, Math.max(1, steps)) + children * 10;
    samples.push({ ratio: Math.max(1, units / turns), turns, hasExecution: steps > 0 || children > 0 });
    humanTurns += turns;
  }

  const runs = events.filter((event) => event.kind === "automation_run" &&
    event.source !== BROWSER && event.bucket !== "auto_e2e_test");
  // A successful exit needs output evidence before the run earns credit.
  const outputs = new Set(latestResults(runs, "automation_run", (event) => event.run ?? event.id, automationResults)
    .filter((event) => event.status === "success" && event.verified && event.evidence)
    .map((event) => event.evidence));
  const executed = samples.filter((sample) => sample.hasExecution);
  const cohort = executed.length > 0 ? executed : samples;
  const cohortTurns = cohort.reduce((sum, sample) => sum + sample.turns, 0);
  return Number((typicalActionLeverage(cohort, cohortTurns) + outputs.size * 8 / humanTurns).toFixed(2));
}

function breakdown(events, groups, rootFor) {
  const counts = { human_direct: 0, ai_delegated: 0, bot_cron_or_interbot: 0, auto_e2e_test: 0 };
  const delegated = new Set();
  let executionSignals = false;
  for (const event of events) {
    if (event.kind === "turn" && [DIRECT, "bot_cron_or_interbot", "auto_e2e_test"].includes(event.bucket)) counts[event.bucket]++;
    if (event.bucket === DELEGATED && ["turn", "delegate"].includes(event.kind)) {
      delegated.add(rootFor(event) ?? event.parent ?? event.session ?? event.id);
    }
    executionSignals ||= event.source !== BROWSER && [DIRECT, DELEGATED].includes(event.bucket) &&
      (event.kind === "tool_step" || event.kind === "delegate" || event.kind === "interval");
  }
  counts.ai_delegated = delegated.size;
  const delegationRatio = executionSignals && counts.human_direct
    ? Number(((counts.human_direct + counts.ai_delegated) / counts.human_direct).toFixed(2)) : null;
  return {
    ...counts,
    leverage_ratio: delegationRatio,
    delegation_ratio: delegationRatio,
    action_leverage: actionLeverage(events, groups, rootFor),
  };
}

export function scoreCompounding(events, today, timezone) {
  const start = weekStart(today);
  const priority = { move_rep: 3, asset_created: 2, asset_reused: 1, reflection: 0, archive: 0 };
  const unique = new Map();
  for (const event of events) {
    if (!Object.hasOwn(priority, event.kind)) continue;
    if (event.kind === "asset_reused" && (!event.explicit || event.bucket !== DIRECT)) continue;
    if (event.kind === "asset_created" && !event.verified) continue;
    if (event.kind === "reflection" && !event.explicit) continue;
    const day = dayKey(event.at, timezone);
    if (day > today) continue;
    const id = event.kind === "reflection" ? `reflection:${weekStart(day)}` : event.evidence ?? event.id;
    const previous = unique.get(id);
    if (!previous || priority[event.kind] > priority[previous.kind]) unique.set(id, event);
  }
  const dailyReuses = new Map();
  let points = 0;
  let reuses = 0;
  let created = 0;
  let reps = 0;
  for (const event of unique.values()) {
    const day = dayKey(event.at, timezone);
    if (day < start) continue;
    if (event.kind === "asset_reused") {
      const count = dailyReuses.get(day) ?? 0;
      if (count >= 2) continue;
      dailyReuses.set(day, count + 1);
      reuses++;
    }
    if (event.kind === "asset_created") created++;
    if (event.kind === "move_rep") reps++;
    points += ["move_rep", "asset_created"].includes(event.kind) ? 2 : 1;
  }
  return { points, explicit_asset_reuses: reuses, new_assets_created: created, reps };
}

function activeDuration(intervals, takeovers) {
  const edges = new Map();
  const edge = (at) => {
    const ms = Date.parse(at);
    if (!edges.has(ms)) edges.set(ms, { active: 0, blocked: 0, split: false });
    return edges.get(ms);
  };
  for (const interval of intervals) {
    const active = interval.status === "active" && interval.verified;
    const blocked = ["sleep", "approval_wait", "retry", "idle"].includes(interval.status);
    if (!active && !blocked) continue;
    const key = active ? "active" : "blocked";
    edge(interval.start)[key]++;
    edge(interval.end)[key]--;
  }
  for (const at of takeovers) edge(at).split = true;
  let active = 0;
  let blocked = 0;
  let since = null;
  let longest = 0;
  for (const ms of [...edges.keys()].sort((a, b) => a - b)) {
    const changes = edges.get(ms);
    active += changes.active;
    blocked += changes.blocked;
    if (since !== null && (changes.split || !active || blocked)) {
      longest = Math.max(longest, ms - since);
      since = null;
    }
    if (since === null && active && !blocked) since = ms;
  }
  return longest;
}

function personalRecords(groups, all, drive, firstMove) {
  let verified = 0;
  let unverified = 0;
  const humanBySession = groupBy(all.filter((event) => event.kind === "takeover" || human(event)), (event) => event.session);
  const webSessions = groupBy(all.filter((event) => event.source === BROWSER && human(event)), (event) => event.session);
  for (const { root, events } of groups.values()) {
    const intervals = events.filter((event) => event.kind === "interval" && event.start >= root.at);
    if (intervals.length) {
      const sessions = new Set(events.map((event) => event.session));
      const takeovers = [...sessions].flatMap((session) => humanBySession.get(session) ?? [])
        .filter((event) => event.id !== root.id && (event.kind === "takeover" || event.takeover || event.at > root.at))
        .map((event) => event.at);
      verified = Math.max(verified, activeDuration(intervals, takeovers));
    }
    const end = events.at(-1)?.at ?? root.at;
    if (!intervals.some((event) => event.verified && event.status === "active")) {
      unverified = Math.max(unverified, Date.parse(end) - Date.parse(root.at));
    }
  }
  for (const session of webSessions.values()) {
    unverified = Math.max(unverified, Date.parse(session.at(-1).at) - Date.parse(session[0].at));
  }
  let maxDrive = 0;
  for (const points of drive.points.values()) maxDrive = Math.max(maxDrive, points);
  return {
    longest_verified_active_minutes: Math.floor(verified / 60_000),
    longest_span_unverified_minutes: Math.floor(unverified / 60_000),
    max_single_turn_steps: drive.maxSteps,
    max_daily_drive_points: maxDrive,
    first_move_consolidated_at: firstMove,
  };
}

export function classifyDay(humanToday, sources) {
  if (humanToday) return "observed";
  if (sources.some(({ id, status }) => id === BROWSER && status === "disconnected")) return "source_unobserved";
  return sources.some(({ kind, status }) => kind !== "activity_monitor" && ["active", "idle"].includes(status))
    ? "protected_rest" : "source_unobserved";
}

export function scoreEvents(events, { now, timezone, windowStart, targets = {}, probeId, firstMove = null }) {
  const all = orderedEvents(events.filter((event) => event.at <= now && event.kind !== "heartbeat"));
  const today = dayKey(now, timezone);
  const window = all.filter((event) => dayKey(event.at, timezone) >= windowStart);
  const { groups, rootFor } = attachIntents(all);
  const drive = settleDrive(groups, timezone, probeId);
  const flow = scoreFlow(all, today, timezone, probeId);
  const { reps, ...compounding } = scoreCompounding(all, today, timezone);
  const points = drive.points.get(today) ?? 0;
  const target = (key, fallback) => Number.isSafeInteger(targets[key]) && targets[key] > 0 ? targets[key] : fallback;
  const driveTarget = target("drive", 15);
  const flowTarget = target("flow", 2);
  const compTarget = target("compounding", 4);
  return {
    rings: {
      drive: { points, target: driveTarget, ratio: points / driveTarget, period: "daily" },
      flow: { ...flow, target: flowTarget, ratio: flow.completions / flowTarget, period: "daily" },
      compounding: { ...compounding, target: compTarget, ratio: compounding.points / compTarget, period: "weekly" },
    },
    breakdown: breakdown(window, groups, rootFor),
    records: personalRecords(groups, all, drive, firstMove),
    driveByDay: drive.points,
    humanDays: new Set(all.filter(human).map((event) => dayKey(event.at, timezone))),
    legacy: { multiStepRatio: drive.multiStepRatio, reps },
  };
}
