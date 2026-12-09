import path from "node:path";
import { bindingKey, classifyContext, eventFrom, hasAttachment, identifier, parseStructured, readMetadata } from "./common.mjs";
import { withReadonlySqlite } from "./sqlite-readonly.mjs";

const SOURCE = "codex";

function normalizeEpochMs(msVal, secVal) {
  if (Number.isFinite(msVal) && msVal > 1e11) return msVal;
  if (Number.isFinite(secVal) && secVal > 1e9) return secVal * 1000;
  if (Number.isFinite(msVal) && msVal > 1e9) return msVal * 1000;
  return null;
}

function collectCodexFastIndex(store, root, config, windowDays = 14) {
  const dbPath = path.join(root, "state_5.sqlite");
  return withReadonlySqlite(store, dbPath, (db) => {
    if (!db.tableExists("threads")) return { supported: false };
    const lookbackMs = Math.max(windowDays + 30, 90) * 24 * 60 * 60 * 1000;
    const cutoffMs = Date.now() - lookbackMs;
    const cutoffSec = Math.floor(cutoffMs / 1000);
    const rows = db.all(
      `SELECT id, created_at, updated_at, created_at_ms, updated_at_ms, cwd, title,
              first_user_message, preview, has_user_event, tokens_used, archived,
              attached_thread_parent_id, source, thread_source
       FROM threads
       WHERE COALESCE(updated_at_ms, updated_at * 1000, created_at_ms, created_at * 1000, 0) >= ?
          OR COALESCE(updated_at, created_at, 0) >= ?
       ORDER BY COALESCE(updated_at_ms, updated_at * 1000, 0) DESC
       LIMIT 4000`,
      cutoffMs,
      cutoffSec,
    );
    const edges = db.tableExists("thread_spawn_edges")
      ? db.all("SELECT parent_thread_id, child_thread_id, status FROM thread_spawn_edges LIMIT 4000")
      : [];

    const metadata = [];
    const threadTime = new Map();
    for (const row of rows) {
      if (!row?.id) continue;
      const createdMs = normalizeEpochMs(row.created_at_ms, row.created_at);
      const updatedMs = normalizeEpochMs(row.updated_at_ms, row.updated_at) ?? createdMs;
      if (!updatedMs) continue;
      const firstMessage = row.first_user_message || row.title || row.preview || "";
      if (!firstMessage && !Number(row.tokens_used)) continue;
      threadTime.set(row.id, updatedMs);
      const isSubagent = Boolean(row.attached_thread_parent_id) ||
        String(row.source ?? row.thread_source ?? "").toLowerCase().includes("subagent");
      const turnId = `idx:${row.id}`;
      metadata.push({
        kind: "turn",
        id: turnId,
        turn_id: turnId,
        session_id: row.id,
        timestamp: createdMs ?? updatedMs,
        cwd: row.cwd ?? "",
        firstMessage,
        parent_intent_id: row.attached_thread_parent_id || undefined,
        bucket: isSubagent ? "ai_delegated" : undefined,
        indexEstimate: true,
      });
      if (Number(row.tokens_used) > 20000) {
        for (let step = 1; step <= 3; step++) {
          metadata.push({
            kind: "tool_step",
            id: `${turnId}:step:${step}`,
            step_id: `${turnId}:step:${step}`,
            turn_id: turnId,
            session_id: row.id,
            timestamp: updatedMs,
            cwd: row.cwd ?? "",
            status: "success",
            indexEstimate: true,
          });
        }
      }
      if (updatedMs >= (createdMs ?? updatedMs)) {
        metadata.push({
          kind: "terminal",
          id: `${turnId}:done`,
          turn_id: turnId,
          session_id: row.id,
          timestamp: updatedMs,
          cwd: row.cwd ?? "",
          status: "success",
          verified: true,
        });
      }
    }

    for (const edge of edges) {
      if (!edge?.parent_thread_id || !edge?.child_thread_id) continue;
      const at = threadTime.get(edge.child_thread_id) ?? threadTime.get(edge.parent_thread_id);
      if (!at) continue;
      const status = String(edge.status ?? "").toLowerCase();
      const succeeded = ["completed", "succeeded", "done", "closed", "open"].includes(status);
      metadata.push({
        kind: "delegate",
        id: `edge:${edge.parent_thread_id}:${edge.child_thread_id}`,
        session_id: edge.parent_thread_id,
        turn_id: `idx:${edge.parent_thread_id}`,
        run_id: edge.child_thread_id,
        timestamp: at,
        status: succeeded || !edge.status ? "success" : status,
        verified: true,
        indexEstimate: !edge.status,
      });
    }

    return {
      supported: true,
      rowid: rows.length,
      commit() {
        for (const item of metadata) {
          const event = eventFrom(SOURCE, item, config);
          if (!event) continue;
          const record = store.data.events[event.id] ?? event;
          if (item.indexEstimate) record.indexEstimate = true;
          else delete record.indexEstimate;
          store.add(event);
        }
      },
    };
  }, { projection: 2 });
}

export function collectCodex(store, { sourceHome, config, windowDays = 14, scanMode = "fast" }) {
  const root = path.join(sourceHome, ".codex");
  const indexed = collectCodexFastIndex(store, root, config, windowDays);
  if (indexed && scanMode !== "full") return true;

  const jsonlHealthy = readMetadata(store, ["sessions", "archived_sessions"].map((dir) => path.join(root, dir)), (row, ctx) => {
    const add = (fields) => parseStructured(store, SOURCE, { timestamp: row.timestamp, ...fields }, config, ctx);
    if (row.kind) return add(row);
    const payload = row.payload;
    if (!payload || typeof payload !== "object") return false;
    if (row.type === "session_meta") {
      const parent = payload.parent_turn_id ?? payload.source?.subagent?.thread_spawn?.parent_turn_id;
      const parentThreadId = payload.parent_thread_id ?? payload.source?.subagent?.thread_spawn?.parent_thread_id;
      Object.assign(ctx, classifyContext({ cwd: payload.cwd, parentThreadId }, config), {
        checked: true, session: identifier(SOURCE, "session", payload.id),
        binding: bindingKey(payload.id), parent: identifier(SOURCE, "intent", parent),
      });
      return true;
    }
    if (!ctx.session || ctx.blocked) return Boolean(ctx.session);
    if (row.type === "turn_context" || ["task_started", "turn_started"].includes(payload.type)) {
      const intent = identifier(SOURCE, "intent", payload.turn_id);
      if (intent) ctx.intent = intent;
      return true;
    }
    if (row.type !== "event_msg") return false;
    const item = payload.item;
    const itemType = typeof item?.type === "string"
      ? item.type.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase() : null;
    if (payload.type === "user_message" || payload.type === "item_completed" && itemType === "user_message") {
      const input = item ?? payload;
      if (input.is_contextual || input.isContextual) return true;
      const text = input.message ?? input.text ??
        (Array.isArray(input.content) ? input.content.find((part) => part?.type === "text")?.text : undefined);
      if (!ctx.bucketFromTurn) {
        const { blocked, bucket } = classifyContext({
          firstMessage: text,
          bucket: ctx.bucket === "human_direct" ? undefined : ctx.bucket,
        }, { privacy: { blacklistKeywords: config?.privacy?.blacklistKeywords } });
        ctx.blocked ||= blocked;
        ctx.bucket = bucket ?? ctx.bucket;
        ctx.bucketFromTurn = true;
      }
      const intentId = input.turn_id ?? payload.turn_id;
      ctx.intent ??= identifier(SOURCE, "intent", intentId ?? input.id ?? row.timestamp);
      const accepted = add({
        kind: "turn", id: ctx.intent, turn_id: intentId, text, evidence_id: ctx.intent,
        has_attachment: hasAttachment(input),
      });
      if (accepted && ctx.bucket === "human_direct" && Array.isArray(input.content)) {
        for (const part of input.content) {
          if (part?.type !== "skill" || typeof part.path !== "string" || !path.isAbsolute(part.path)) continue;
          const relative = path.relative(path.join(root, "skills"), part.path);
          if (relative.startsWith("..") || path.isAbsolute(relative) || path.basename(relative) !== "SKILL.md") continue;
          add({
            kind: "asset_reused", id: identifier(SOURCE, "skill-use", [ctx.intent, relative].join(":")),
            turn_id: intentId, evidence_id: ctx.intent, asset_id: `codex_skills/${relative.split(path.sep).join("/")}`,
            explicit: true,
          });
        }
      }
      return accepted;
    }
    if (["task_complete", "turn_complete", "turn_aborted"].includes(payload.type)) {
      const accepted = add({
        kind: "terminal", turn_id: payload.turn_id, status: payload.type === "turn_aborted" ? "cancelled" : payload.status ?? "success",
        exit_code: payload.exit_code, verified: true,
      });
      ctx.intent = null;
      return accepted;
    }
    if (["exec_command_end", "mcp_tool_call_end", "patch_apply_end"].includes(payload.type)) {
      return add({
        kind: "tool_step", turn_id: payload.turn_id, id: payload.call_id, step_id: payload.call_id,
        exit_code: payload.exit_code, status: payload.success === true || payload.result?.Ok != null ? "success"
          : payload.success === false || payload.result?.Err != null ? "failed" : payload.status,
      });
    }
    if (payload.type === "collab_wait_end" ||
        payload.type === "item_completed" && itemType === "collab_agent_tool_call" && item.tool === "wait") {
      let accepted = false;
      for (const [agent, result] of Object.entries(payload.agent_statuses ?? item?.agents_states ?? {})) {
        const state = typeof result === "string" ? result : Object.keys(result ?? {})[0];
        if (add({
          kind: "delegate", status: state?.toLowerCase(), turn_id: payload.turn_id,
          run_id: agent, verified: true,
        })) accepted = true;
      }
      return accepted;
    }
    if (payload.type === "item_completed" &&
        ["command_execution", "dynamic_tool_call", "mcp_tool_call", "file_change"].includes(itemType)) {
      return add({
        kind: "tool_step", id: item.id, turn_id: payload.turn_id,
        status: item.success === false ? "failed" : item.status, exit_code: item.exit_code,
      });
    }
    return false;
  }, { include: (name) => name.endsWith(".jsonl") });
  return indexed || jsonlHealthy;
}
