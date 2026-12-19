import fs from "node:fs";
import path from "node:path";
import { appRoots, parseStructured, readMetadata } from "./common.mjs";
import { withReadonlySqlite } from "./sqlite-readonly.mjs";

const SOURCE = "antigravity";

function normalizeSqlTimestamp(value) {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  // Convert SQLite/Postgres timestamps like "2026-12-09 00:29:48.330929+00:00" to strict ISO-8601.
  const iso = trimmed
    .replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})/, "$1T$2")
    .replace(/\.(\d{3})\d+/, ".$1");
  return iso;
}

function collectAntigravityFastIndex(store, root, config) {
  const dbPath = path.join(root, "conversation_summaries.db");
  return withReadonlySqlite(store, dbPath, (db) => {
    if (!db.tableExists("conversation_summaries")) return { supported: false };
    const rows = db.all(
      `SELECT conversation_id, title, preview, step_count, last_modified_time,
              last_user_input_time, status, parent_conversation_id, nesting_depth, killed
       FROM conversation_summaries
       ORDER BY last_modified_time DESC
       LIMIT 2000`,
    );

    const metadata = [];
    for (const row of rows) {
      if (!row?.conversation_id) continue;
      const modifiedAt = normalizeSqlTimestamp(row.last_modified_time);
      const at = normalizeSqlTimestamp(row.last_user_input_time) || modifiedAt;
      if (!at) continue;
      const turnId = `ag:${row.conversation_id}`;
      const isChild = Boolean(row.parent_conversation_id) || Number(row.nesting_depth) > 0;
      const firstMessage = row.title || row.preview || "";
      metadata.push({
        kind: "turn",
        id: turnId,
        turn_id: turnId,
        session_id: row.conversation_id,
        timestamp: at,
        firstMessage,
        parent_intent_id: row.parent_conversation_id ? `ag:${row.parent_conversation_id}` : undefined,
        bucket: isChild ? "ai_delegated" : undefined,
      });
      const steps = Math.min(Math.max(0, Number(row.step_count) || 0), 60);
      for (let i = 1; i <= steps; i++) {
        metadata.push({
          kind: "tool_step",
          id: `${turnId}:step:${i}`,
          step_id: `${turnId}:step:${i}`,
          turn_id: turnId,
          session_id: row.conversation_id,
          timestamp: modifiedAt || at,
          status: row.killed ? "cancelled" : "success",
        });
      }
      if (row.parent_conversation_id && !row.killed) {
        metadata.push({
          kind: "delegate",
          id: `ag-sub:${row.parent_conversation_id}:${row.conversation_id}`,
          session_id: row.parent_conversation_id,
          turn_id: `ag:${row.parent_conversation_id}`,
          run_id: row.conversation_id,
          timestamp: modifiedAt || at,
          status: "success",
          verified: true,
        });
      }
      metadata.push({
        kind: "terminal",
        id: `${turnId}:done`,
        turn_id: turnId,
        session_id: row.conversation_id,
        timestamp: modifiedAt || at,
        status: row.killed ? "cancelled" : "success",
        verified: true,
      });
    }

    return {
      supported: true,
      rowid: rows.length,
      commit() {
        for (const item of metadata) parseStructured(store, SOURCE, item, config);
      },
    };
  });
}

function listBrainTranscriptRoots(root) {
  const brainDir = path.join(root, "brain");
  const logDirs = [];
  let entries;
  try {
    entries = fs.readdirSync(brainDir, { withFileTypes: true });
  } catch {
    return logDirs;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const logsDir = path.join(brainDir, entry.name, ".system_generated", "logs");
    if (fs.existsSync(logsDir)) logDirs.push(logsDir);
  }
  return logDirs;
}

function brainSessionId(file) {
  const normalized = String(file || "").replaceAll("\\", "/");
  const match = /\/brain\/([^/]+)\/\.system_generated\/logs\/transcript\.jsonl$/i.exec(normalized);
  return match ? match[1] : null;
}

function normalizeStatus(status) {
  const value = String(status || "").toLowerCase();
  if (value === "error" || value === "failed") return "failed";
  if (value === "cancelled" || value === "canceled" || value === "aborted") return "cancelled";
  return "success";
}

export function collectAntigravity(store, { sourceHome, config, scanMode = "fast" }) {
  const root = path.join(sourceHome, ".gemini", "antigravity");
  const indexed = collectAntigravityFastIndex(store, root, config);

  const roots = ["sessions", "conversations", "metadata"].map((dir) => path.join(root, dir));
  roots.push(...appRoots(sourceHome, "Antigravity").map((dir) => path.join(dir, "User", "sessions")));
  roots.push(...listBrainTranscriptRoots(root));

  const filesHealthy = readMetadata(store, roots, (row, ctx, file) => {
    const at = row.timestamp ?? row.at ?? row.created_at;
    const sessionId = row.session_id ?? row.conversation_id ?? brainSessionId(file);
    if (row.type === "USER_INPUT") {
      const id = row.event_id ?? row.id ?? (row.step_index != null ? `ag-step:${row.step_index}` : undefined);
      const firstMessage = typeof row.content === "string" ? row.content : "";
      const accepted = parseStructured(store, SOURCE, {
        ...row, kind: "turn", id, turn_id: id, session_id: sessionId, timestamp: at, firstMessage,
      }, config, ctx);
      if (accepted && id) ctx.intent = id;
      return accepted;
    }
    if (row.type === "PLANNER_RESPONSE") {
      const status = normalizeStatus(row.status);
      const stepBase = row.event_id ?? row.id ?? (row.step_index != null ? `ag-step:${row.step_index}` : undefined);
      const calls = Array.isArray(row.tool_calls) ? row.tool_calls : [];
      let accepted = false;
      for (let i = 0; i < calls.length; i++) {
        const call = calls[i];
        const callId = call?.id ?? (stepBase ? `${stepBase}:tool:${i}` : undefined);
        if (parseStructured(store, SOURCE, {
          kind: "tool_step", id: callId, step_id: callId, turn_id: ctx.intent,
          session_id: sessionId, timestamp: at, status,
        }, config, ctx)) accepted = true;
      }
      if (!calls.length && String(row.status || "").toUpperCase() === "DONE") {
        const doneId = stepBase ? `${stepBase}:done` : undefined;
        if (parseStructured(store, SOURCE, {
          kind: "terminal", id: doneId, turn_id: ctx.intent,
          session_id: sessionId, timestamp: at, status: "success", verified: true,
        }, config, ctx)) accepted = true;
      }
      return accepted;
    }
    const kind = row.kind ?? ({
      user_turn: "turn", tool_execution: "tool_step", completion: "terminal", execution_interval: "interval",
    })[row.type];
    return parseStructured(store, SOURCE, {
      ...row, kind, id: row.event_id ?? row.id, session_id: sessionId, timestamp: at,
    }, config, ctx);
  }, { include: (name) => /\.jsonl?$/i.test(name) && name !== "transcript_full.jsonl", projection: 1 });
  return indexed || filesHealthy;
}
