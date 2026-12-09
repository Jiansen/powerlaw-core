import { execFileSync } from "node:child_process";
import { redactSensitiveText } from "./sanitizer.mjs";
import { digest } from "./watermark.mjs";

const SAMPLE_GAP = 120_000;
const MEETINGS = /^(?:zoom(?:\.us)?|microsoft teams(?: \(work or school\))?|teams|tencentmeeting|voov meeting|腾讯会议|webex)$/i;
const JUDGMENT = /^(?:preview|adobe acrobat(?: reader)?|numbers|excel|microsoft excel|microsoft word|pages|keynote|notes|备忘录)$/i;
const TECH = /^(?:blender|autocad(?: \d{4})?|revit|freecad|fusion 360|bambu studio|wireshark|activity monitor|solidworks|ansys|grafana|orcaslicer)$/i;
const APP_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._+()&-]{0,63}$/u;
const FRONTMOST = [
  'ObjC.import("AppKit");',
  'var app = $.NSWorkspace.sharedWorkspace.frontmostApplication;',
  'JSON.stringify({name: ObjC.unwrap(app.localizedName), bundle: ObjC.unwrap(app.bundleIdentifier)});',
].join(" ");

export function sampleActivity({ now, config = {}, platform = process.platform, run = execFileSync } = {}) {
  if (platform !== "darwin") return null;
  try {
    const { name, bundle } = JSON.parse(run("/usr/bin/osascript", ["-l", "JavaScript", "-e", FRONTMOST],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 3000 }));
    if (typeof name !== "string" || !APP_NAME.test(name) || redactSensitiveText(name) !== name) return null;
    const at = now ?? new Date().toISOString();
    const app = typeof bundle === "string" && /^[A-Za-z0-9.-]{1,128}$/.test(bundle) ? bundle : name;
    const tech = TECH.test(name) || config.techWatch?.includes(name) || config.techWatch?.includes(app);
    const meeting = MEETINGS.test(name) || /^(?:us\.zoom\.xos|com\.microsoft\.teams2?|com\.tencent\.meeting)$/i.test(app);
    const category = meeting ? "meeting" : tech ? "tech_watch" : JUDGMENT.test(name) ? "human_judgment" : "other";
    return {
      id: digest("foreground", at, app), at, source: "activity_monitor", kind: "foreground",
      category, app: digest(app), name: tech ? name : null,
      scope: ["work", "personal"].includes(config.scope) ? config.scope : null,
    };
  } catch {
    return null;
  }
}

export function activityWindows(events) {
  const samples = events.filter((event) => event.kind === "foreground").sort((a, b) => a.at.localeCompare(b.at));
  const intervals = [];
  let previous = null;
  for (const sample of samples) {
    if (!previous) {
      previous = { ...sample, start: sample.at, end: sample.at };
      continue;
    }
    const near = +new Date(sample.at) - +new Date(previous.end) <= SAMPLE_GAP;
    if (near && previous.app === sample.app && previous.category === sample.category) {
      previous.end = sample.at;
      continue;
    }
    if (previous.end > previous.start) intervals.push({ ...previous, ended: near });
    previous = { ...sample, start: sample.at, end: sample.at };
  }
  if (previous?.end > previous?.start) intervals.push({ ...previous, ended: false });
  return intervals;
}

export function summarizeActivity(events, windows) {
  let judgment = 0;
  let watch = 0;
  let gaps = 0;
  let gapMinutes = 0;
  const apps = new Set();
  const turns = events.filter((event) => event.kind === "turn" && event.bucket === "human_direct");
  for (const interval of windows) {
    const duration = +new Date(interval.end) - +new Date(interval.start);
    if (interval.category === "tech_watch") {
      watch += duration;
      apps.add(interval.name);
    }
    if (interval.category === "human_judgment" || interval.category === "meeting") judgment += duration;
    if (interval.category === "meeting" && interval.ended && !turns.some(({ at }) =>
      at >= interval.end && +new Date(at) - +new Date(interval.end) <= 900_000)) {
      gaps++;
      gapMinutes += duration;
    }
  }
  return {
    tech_watch_apps: [...apps].filter(Boolean).sort(),
    human_judgment_minutes: Math.floor(judgment / 60_000),
    tech_watch_minutes: Math.floor(watch / 60_000),
    actionable_gap_signals: gaps ? [{
      pattern_id: "meeting_followup_window", occurrences: gaps,
      observed_foreground_minutes: Math.floor(gapMinutes / 60_000),
    }] : [],
  };
}
