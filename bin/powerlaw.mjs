#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateSnapshotV1 } from "../src/sanitizer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));

const args = process.argv.slice(2);
const cmd = args[0] || "help";

if (cmd === "--version" || cmd === "-v") {
  console.log(`powerlaw ${pkg.version}`);
  process.exit(0);
}

if (cmd === "schema") {
  const schemaPath = path.join(rootDir, "schema", "snapshot.v1.json");
  console.log(fs.readFileSync(schemaPath, "utf8"));
  process.exit(0);
}

if (cmd === "scan") {
  const sampleSnapshot = {
    schema_version: "1.0.0",
    generated_at: new Date().toISOString(),
    window_days: 14,
    scope: "all",
    sources: [
      { id: "local_collector", kind: "local_cli", status: "unobserved", session_count: 0 },
      { id: "activity_monitor", kind: "activity_monitor", status: "unobserved", session_count: 0 },
      { id: "browser_web_ai", kind: "browser_extension", status: "unobserved", session_count: 0 }
    ],
    instruction_breakdown: {
      human_direct: 0,
      ai_delegated: 0,
      bot_cron_or_interbot: 0,
      auto_e2e_test: 0,
      leverage_ratio: 0
    },
    rings: {
      leverage: { score: 0, multi_step_ratio: 0 },
      clarity: { score: 100, clean_convergence_ratio: 1, long_firefight_sessions: 0, zombie_automations: 0 },
      compounding: { score: 0, reusable_assets_touched: 0, active_goal_steps_verified: 0 }
    },
    activity_context: {
      tech_watch_categories: [],
      human_judgment_minutes: 0,
      actionable_gap_signals: []
    },
    tuneup_candidates: {
      stale_skills_30d: 0,
      zombie_automations: 0,
      idle_tools_30d: 0,
      unread_wishlist_21d: 0
    }
  };

  const check = validateSnapshotV1(sampleSnapshot);
  if (!check.ok) {
    console.error("Snapshot contract violation:", check.errors);
    process.exit(1);
  }

  console.log(JSON.stringify(sampleSnapshot, null, 2));
  process.exit(0);
}

console.log(`Powerlaw Core v${pkg.version} (Apache-2.0 · Local-first, Zero-exfil)
https://powerlaw.app

Usage:
  powerlaw scan        Emit a contract-verified local metadata snapshot (Layer 0 skeleton)
  powerlaw schema      Print schema/snapshot.v1.json
  powerlaw --version   Print version
`);
