/**
 * Deterministic 4-way instruction classifier separating genuine human inputs
 * from upstream AI delegation, scheduled/inter-bot patrols, and automated E2E runs.
 */
export function classifySession(meta = {}) {
  const title = String(meta.title || "");
  const firstMessage = String(meta.firstMessage || "").trim();
  const cwd = String(meta.cwd || "");
  const parentThreadId = meta.parentThreadId || null;
  const combinedTitle = `${title} ${firstMessage}`;

  // 1. Automated E2E / ephemeral test sandboxes
  if (
    /\/private\/var\/folders\/|live-e2e|agent-ws-|-tmp-.*e2e/i.test(cwd) ||
    /^(Reply with PONG|ASTRA_APP_SERVER_OK)/i.test(firstMessage)
  ) {
    return "auto_e2e_test";
  }

  // 2. Scheduled cron bots, patrols, and inter-bot handoffs
  if (
    /^(Automation:|Look around:|\[Orca:|──── From:)/i.test(firstMessage) ||
    /\b(MC patrol|Guardian review|Automation:)\b/i.test(combinedTitle)
  ) {
    return "bot_cron_or_interbot";
  }

  // 3. Upstream AI-delegated tasks (subagents, isolated worktrees, structured dispatch templates)
  if (
    Boolean(parentThreadId) ||
    /\/tmp\/.*dispatch|\/worktrees\//i.test(cwd) ||
    /(# 任务目标|【任务目标】|工作目录（隔离 worktree）|## 执行要求|=== 严格边界 ===)/.test(firstMessage) ||
    (firstMessage.length > 900 && firstMessage.includes("## ") && /\b1\.\s/.test(firstMessage) && /\b2\.\s/.test(firstMessage))
  ) {
    return "ai_delegated";
  }

  // 4. Genuine human-authored input
  return "human_direct";
}

export function summarizeBreakdown(sessions = []) {
  const counts = {
    human_direct: 0,
    ai_delegated: 0,
    bot_cron_or_interbot: 0,
    auto_e2e_test: 0,
  };

  for (const s of sessions) {
    const bucket = classifySession(s);
    counts[bucket] += 1;
  }

  const downstream = counts.ai_delegated + counts.bot_cron_or_interbot + counts.auto_e2e_test;
  const leverage_ratio =
    counts.human_direct > 0
      ? Number(((counts.human_direct + downstream) / counts.human_direct).toFixed(2))
      : 0;

  return { ...counts, leverage_ratio };
}
