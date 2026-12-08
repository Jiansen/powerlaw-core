import test from "node:test";
import assert from "node:assert/strict";
import { classifySession, summarizeBreakdown } from "../src/classifier.mjs";

test("classifies 4 instruction sources accurately", () => {
  assert.equal(
    classifySession({
      cwd: "/private/var/folders/xx/live-e2e-abc",
      firstMessage: "run smoke test",
    }),
    "auto_e2e_test"
  );

  assert.equal(
    classifySession({
      title: "Look around",
      firstMessage: "Look around: find what is waiting on your owner",
    }),
    "bot_cron_or_interbot"
  );

  assert.equal(
    classifySession({
      cwd: "/tmp/astra-dispatch/astra-1234",
      firstMessage: "# 任务目标：实现模块 A\n## 执行要求",
    }),
    "ai_delegated"
  );

  assert.equal(
    classifySession({
      cwd: "/work/project",
      firstMessage: "帮我看看今天这份报价单里有没有漏项",
    }),
    "human_direct"
  );
});

test("summarizeBreakdown calculates human-to-agent leverage ratio", () => {
  const summary = summarizeBreakdown([
    { cwd: "/work/a", firstMessage: "帮我梳理下架构" },
    { cwd: "/work/a", firstMessage: "修一下这个按钮对齐" },
    { cwd: "/tmp/astra-dispatch/1", firstMessage: "# 任务目标：A" },
    { cwd: "/tmp/astra-dispatch/2", firstMessage: "# 任务目标：B" },
    { title: "MC patrol", firstMessage: "Automation: check" },
    { cwd: "/private/var/folders/x/live-e2e-1", firstMessage: "test" },
  ]);

  assert.equal(summary.human_direct, 2);
  assert.equal(summary.ai_delegated, 2);
  assert.equal(summary.bot_cron_or_interbot, 1);
  assert.equal(summary.auto_e2e_test, 1);
  assert.equal(summary.leverage_ratio, 3);
});
