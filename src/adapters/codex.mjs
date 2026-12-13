import path from "node:path";
import { bindingKey, classifyContext, eventFrom, hasAttachment, identifier, readMetadata } from "./common.mjs";
import { digest } from "../watermark.mjs";

const SOURCE = "codex";

function discardLegacyIndex(store, root) {
  const key = digest(path.join(root, "state_5.sqlite"));
  if (!store.data.sqlite[key]) return;
  // Old index scans mixed unmarked terminal and delegate events with rollout
  // evidence. Rebuild just Codex from its logs, even if SQLite is now absent.
  for (const event of store.events) {
    if (event.source === SOURCE) delete store.data.events[event.id];
  }
  delete store.data.sources[SOURCE];
  delete store.data.sqlite[key];
}

function unkeyedIntent(ctx, timestamp) {
  // Keep the original time-based ID for the first message. The ordinal survives
  // incremental reads and is reproducible on replay without storing message text.
  const key = identifier(SOURCE, "intent", timestamp);
  ctx.ordinal = ctx.lastTimeKey === key ? ctx.ordinal + 1 : 0;
  ctx.lastTimeKey = key;
  return ctx.ordinal === 0 ? key : digest(SOURCE, "intent", key, ctx.ordinal);
}

function inputId(ctx, payload, input, timestamp) {
  const turn = identifier(SOURCE, "intent", input.turn_id ?? payload.turn_id);
  const message = identifier(SOURCE, "intent", input.id) ?? unkeyedIntent(ctx, timestamp);
  if (turn && turn !== ctx.startedIntent) ctx.startedIntent = null;
  ctx.intent = turn ?? ctx.startedIntent ?? message;

  // Codex can mirror the same input as user_message and item_completed.
  // Count follow-ups in the original format, keeping one intent for execution.
  if (ctx.firstInput?.intent !== ctx.intent) {
    ctx.firstInput = { intent: ctx.intent, format: payload.type, message };
  }
  return ctx.firstInput.format !== payload.type || ctx.firstInput.message === message
    ? ctx.intent : digest(SOURCE, "input", ctx.intent, message);
}

export function collectCodex(store, { sourceHome, config }) {
  const root = path.join(sourceHome, ".codex");
  discardLegacyIndex(store, root);

  // The registry can detect an installation via SQLite. Only rollouts supply events.
  return readMetadata(store, ["sessions", "archived_sessions"].map((dir) => path.join(root, dir)), (row, ctx) => {
    if (row.indexEstimate === true) {
      ctx.hasUnverifiedEstimates = true;
      return false;
    }
    const add = (fields) => {
      const event = eventFrom(SOURCE, { timestamp: row.timestamp, ...fields }, config, ctx);
      if (!event) return false;
      if (["delegate", "terminal"].includes(event.kind) && !["success", "failed", "cancelled"].includes(event.status)) {
        event.verified = false;
      }
      store.add(event);
      return true;
    };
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
      if (intent) ctx.startedIntent = ctx.intent = intent;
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
      const id = inputId(ctx, payload, input, row.timestamp);
      const accepted = add({
        kind: "turn", id, turn_id: intentId, text, evidence_id: ctx.intent,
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
      ctx.startedIntent = ctx.intent = null;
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
  }, { include: (name) => name.endsWith(".jsonl"), projection: 1 });
}
