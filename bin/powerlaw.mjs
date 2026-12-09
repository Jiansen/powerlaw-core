#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkScanOptions, localSnapshot } from "../src/snapshot.mjs";
import { renderReport } from "../src/report-html.mjs";
import { serveMcp } from "../src/mcp-server.mjs";
import { installBridge, serveBridge } from "../src/native-bridge.mjs";
import { TuneupError } from "../src/tuneup.mjs";
import { StateBusyError } from "../src/watermark.mjs";

const cli = fileURLToPath(import.meta.url);
const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const output = (data) => process.stdout.write(JSON.stringify(data, null, 2) + "\n");

class UsageError extends Error {}

const HELP = `Powerlaw ${pkg.version} · Local Layer 0

  powerlaw scan [--window 14] [--scope all|work|personal] [--schema-v1] [--html [out.html]]
  powerlaw probe
  powerlaw mission [--start <id> [--session <token>] | --switch <id> | --snooze | --advance-stage | --playbook | --reuse <id> | --reflect]
  powerlaw tuneup [--list | --archive <id> --confirm | --restore <timestamp>]
  powerlaw activity --sample
  powerlaw bridge --install <extension-id> [--browser chrome|chromium|edge]
  powerlaw mcp
  powerlaw schema [--v1.1]
  powerlaw --version`;

function options(args, definitions) {
  const parsed = new Map();
  for (let i = 0; i < args.length; i++) {
    const name = args[i];
    if (!Object.hasOwn(definitions, name) || parsed.has(name)) throw new UsageError("Unknown or repeated option.");
    const type = definitions[name];
    const hasValue = type !== "flag" && args[i + 1] && !args[i + 1].startsWith("--");
    if (type === "required" && !hasValue) throw new UsageError("An option value is required.");
    parsed.set(name, hasValue ? args[++i] : true);
  }
  return parsed;
}

function scan(args) {
  const opts = options(args, { "--window": "required", "--scope": "required", "--schema-v1": "flag", "--html": "optional" });
  const windowDays = Number(opts.get("--window") ?? 14);
  const scope = opts.get("--scope") ?? "all";
  if (!checkScanOptions(windowDays, scope)) throw new UsageError("Use a window between 1 and 365 and a supported scope.");
  const out = opts.get("--html") === true ? "powerlaw-report.html" : opts.get("--html");
  if (out && path.extname(out).toLowerCase() !== ".html") throw new UsageError("Choose an .html report filename.");
  const data = localSnapshot({ persist: true, windowDays, scope });
  if (out) fs.writeFileSync(out, renderReport(data), { encoding: "utf8", mode: 0o600 });
  output(opts.has("--schema-v1") ? data.legacySnapshot() : data.snapshot);
}

function mission(args) {
  const opts = options(args, {
    "--start": "required", "--session": "required", "--switch": "required", "--snooze": "flag",
    "--advance-stage": "flag", "--playbook": "flag", "--reuse": "required", "--reflect": "flag",
  });
  const active = [...opts.keys()].filter((key) => key !== "--session");
  const name = active[0];
  const session = opts.get("--session");
  if (active.length > 1 || session && (!["--start", "--switch", "--reuse"].includes(name) ||
      !/^[-_.:a-zA-Z0-9]{1,128}$/.test(session))) throw new UsageError("Choose one mission action and a valid session token.");
  const action = name && name !== "--playbook" ? { type: "mission", name: name.slice(2), moveId: opts.get(name), session } : undefined;
  const local = localSnapshot({ persist: true, action });
  if (action && !local.actionResult) throw new UsageError("That move or action is unavailable at the current stage.");
  if (name === "--playbook") output(local.playbook);
  else output({ mission_state: local.snapshot.mission_state, move: local.move, feedback: feedback(local.snapshot.mission_state) });
}

function feedback(state) {
  if (state.status === "consolidated") return "巩固满 3 次，已收进顺手招数本。";
  if (state.daily_wins_today >= 2) return "今天已完成两次练习，可以安心收工。";
  if (state.daily_wins_today === 1) return "练习已核实，进化 +2。今天做到这里也很好。";
  return null;
}

function tuneup(args) {
  const opts = options(args, { "--list": "flag", "--archive": "required", "--restore": "required", "--confirm": "flag" });
  const selected = [...opts.keys()].filter((key) => key !== "--confirm");
  const name = selected[0];
  if (selected.length > 1 || opts.has("--confirm") && name !== "--archive") throw new UsageError("Choose one Tune-up action.");
  if (name === "--archive" && !opts.has("--confirm")) throw new UsageError("Archiving requires explicit --confirm.");
  const action = name && name !== "--list" ? { type: name.slice(2), id: opts.get(name) } : undefined;
  const data = localSnapshot({ persist: Boolean(action), action });
  if (action && !data.actionResult) throw new UsageError("No eligible Tune-up candidate matches that identifier.");
  output(action ? data.actionResult : { counts: data.snapshot.tuneup_candidates, candidates: data.candidates });
}

async function main([command = "help", ...args]) {
  switch (command) {
    case "scan": return scan(args);
    case "mission": return mission(args);
    case "tuneup": return tuneup(args);
    case "probe": {
      options(args, {});
      return output(localSnapshot({ persist: true }).probe);
    }
    case "activity": {
      const opts = options(args, { "--sample": "flag" });
      if (!opts.has("--sample")) throw new UsageError("Use activity --sample.");
      const data = localSnapshot({ persist: true, action: { type: "activity" } });
      return output({ status: data.actionResult, activity_context: data.snapshot.activity_context });
    }
    case "bridge": {
      if (args.length === 1 && args[0] === "--native") return serveBridge();
      const opts = options(args, { "--install": "required", "--browser": "required" });
      if (!installBridge({ extensionId: opts.get("--install"), browser: opts.get("--browser") ?? "chrome", cli })) {
        throw new UsageError("Use a Chromium extension ID and a supported browser on macOS or Linux.");
      }
      return output({ installed: true });
    }
    case "mcp":
      options(args, {});
      return serveMcp();
    case "schema": {
      const opts = options(args, { "--v1.1": "flag", "--schema-v1": "flag" });
      if (opts.size > 1) throw new UsageError("Choose a single schema version.");
      const version = opts.has("--v1.1") ? "1.1" : "1";
      return process.stdout.write(fs.readFileSync(new URL(`../schema/snapshot.v${version}.json`, import.meta.url), "utf8"));
    }
    case "--version":
    case "-v":
      options(args, {});
      return process.stdout.write(`powerlaw ${pkg.version}\n`);
    case "help":
    case "--help":
    case "-h":
      return process.stdout.write(HELP + "\n");
    default: throw new UsageError("Unknown command. Use powerlaw --help.");
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  const operational = error instanceof UsageError || error instanceof TuneupError || error instanceof StateBusyError;
  process.stderr.write((operational ? error.message : "Powerlaw could not complete the local operation.") + "\n");
  process.exitCode = error instanceof UsageError ? 2 : 1;
}
