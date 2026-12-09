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

export function collectAntigravity(store, { sourceHome, config, scanMode = "fast" }) {
  const root = path.join(sourceHome, ".gemini", "antigravity");
  const indexed = collectAntigravityFastIndex(store, root, config);
  if (indexed && scanMode !== "full") return true;

  const roots = ["sessions", "conversations", "metadata"].map((dir) => path.join(root, dir));
  roots.push(...appRoots(sourceHome, "Antigravity").map((dir) => path.join(dir, "User", "sessions")));
  if (!indexed || scanMode === "full") {
    roots.push(...listBrainTranscriptRoots(root));
  }
  const filesHealthy = readMetadata(store, roots, (row, ctx) => {
    const kind = row.kind ?? ({
      user_turn: "turn", tool_execution: "tool_step", completion: "terminal", execution_interval: "interval",
    })[row.type];
    return parseStructured(store, SOURCE, {
      ...row, kind, id: row.event_id ?? row.id, session_id: row.session_id ?? row.conversation_id,
    }, config, ctx);
  }, { include: (name) => /\.jsonl?$/i.test(name) && name !== "transcript_full.jsonl" });
  return indexed || filesHealthy;
}
