import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizePath,
  shouldDropRecord,
  redactSensitiveText,
  validateSnapshotV1,
} from "../src/sanitizer.mjs";

test("blacklist drops CJK and Latin keywords case-insensitively", () => {
  const policy = { blacklistKeywords: ["个人理财", "Stock", "体检"] };

  assert.equal(
    shouldDropRecord({ title: "分析个人理财计划", cwd: "/work/a" }, policy).dropped,
    true
  );
  assert.equal(
    shouldDropRecord({ windowTitle: "My STOCK Portfolio - Chrome" }, policy).dropped,
    true
  );
  assert.equal(
    shouldDropRecord({ title: "优化 CI 流水线", cwd: "/work/a" }, policy).dropped,
    false
  );
});

test("whitelist blocks path traversal tricks and out-of-scope folders", () => {
  const policy = { whitelistDirs: ["/work/eng"] };

  assert.equal(normalizePath("/work/eng/../personal/secret"), "/work/personal/secret");
  assert.equal(
    shouldDropRecord({ cwd: "/work/eng/../personal/secret" }, policy).dropped,
    true
  );
  assert.equal(
    shouldDropRecord({ cwd: "/work/eng-other/repo" }, policy).dropped,
    true
  );
  assert.equal(
    shouldDropRecord({ cwd: "/work/eng/subrepo" }, policy).dropped,
    false
  );
  assert.equal(
    shouldDropRecord({ cwd: "" }, policy).dropped,
    true
  );
});

test("redactSensitiveText strips API keys, JWTs, emails, phones, and user paths", () => {
  const raw =
    "Key sk-1234567890abcdefghijklmnop and token ghp_1234567890abcdefghij12345 " +
    "sent by dev@example.com phone 13812345678 from /Users/alice/Private/file.txt";
  const cleaned = redactSensitiveText(raw);

  assert.doesNotMatch(cleaned, /sk-123456/);
  assert.doesNotMatch(cleaned, /ghp_123456/);
  assert.doesNotMatch(cleaned, /dev@example\.com/);
  assert.doesNotMatch(cleaned, /13812345678/);
  assert.doesNotMatch(cleaned, /\/Users\/alice/);
});

test("validateSnapshotV1 rejects unknown extra fields and leaked sensitive strings", () => {
  const valid = {
    schema_version: "1.0.0",
    generated_at: "2026-12-08T05:00:00.000Z",
    window_days: 14,
    scope: "work",
    sources: [{ id: "codex", kind: "local_cli", status: "active", session_count: 5 }],
    instruction_breakdown: {
      human_direct: 5,
      ai_delegated: 10,
      bot_cron_or_interbot: 2,
      auto_e2e_test: 1,
      leverage_ratio: 3.6,
    },
    rings: {
      leverage: { score: 85, multi_step_ratio: 0.8 },
      clarity: { score: 78, clean_convergence_ratio: 0.9, long_firefight_sessions: 1, zombie_automations: 0 },
      compounding: { score: 65, reusable_assets_touched: 2, active_goal_steps_verified: 1 },
    },
    activity_context: {
      tech_watch_categories: ["cad_drafting"],
      human_judgment_minutes: 120,
      actionable_gap_signals: [{ pattern_id: "meeting_without_summary", occurrences: 3, estimated_weekly_minutes: 90 }],
    },
    tuneup_candidates: {
      stale_skills_30d: 4,
      zombie_automations: 1,
      idle_tools_30d: 1,
      unread_wishlist_21d: 2,
    },
  };

  assert.equal(validateSnapshotV1(valid).ok, true);

  const withExtra = { ...valid, raw_prompts: ["should never exist"] };
  assert.equal(validateSnapshotV1(withExtra).ok, false);

  const withPathLeak = {
    ...valid,
    activity_context: { ...valid.activity_context, tech_watch_categories: ["/Users/alice/secret"] },
  };
  assert.equal(validateSnapshotV1(withPathLeak).ok, false);
});
