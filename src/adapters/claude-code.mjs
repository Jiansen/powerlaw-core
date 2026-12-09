import path from "node:path";
import { bindingKey, classifyContext, identifier, parseStructured, readMetadata } from "./common.mjs";

const SOURCE = "claude_code";

export function collectClaudeCode(store, { sourceHome, config }) {
  return readMetadata(store, [path.join(sourceHome, ".claude", "projects")], (row, ctx) => {
    if (row.kind) return parseStructured(store, SOURCE, row, config, ctx);
    if (!row.sessionId || !row.timestamp || !["user", "assistant", "result"].includes(row.type)) return false;
    if (!ctx.session) {
      Object.assign(ctx, classifyContext({
        cwd: row.cwd, bucket: row.isSidechain ? "ai_delegated" : undefined,
      }, config), { checked: true, session: identifier(SOURCE, "session", row.sessionId), binding: bindingKey(row.sessionId) });
    }
    const add = (fields) => parseStructured(store, SOURCE, {
      timestamp: row.timestamp, session_id: row.sessionId, ...fields,
    }, config, ctx);
    const content = row.message?.content;
    if (row.type === "user") {
      if (row.isMeta || row.isCompactSummary) return true;
      const results = Array.isArray(content) ? content.filter((item) => item.type === "tool_result") : [];
      if (results.length > 0) {
        for (const result of results) add({
          kind: "tool_step", id: result.tool_use_id, step_id: result.tool_use_id,
          status: result.is_error === true ? "failed" : "success",
        });
        return true;
      }
      const firstMessage = typeof content === "string" ? content :
        Array.isArray(content) ? content.find((item) => item.type === "text")?.text : undefined;
      if (!ctx.bucketFromTurn) {
        const computed = classifyContext({ firstMessage, cwd: row.cwd, bucket: row.isSidechain ? "ai_delegated" : undefined }, config);
        ctx.blocked ||= computed.blocked;
        ctx.bucket = computed.bucket;
        ctx.bucketFromTurn = true;
      }
      const turn = row.uuid ?? row.timestamp;
      ctx.intent = identifier(SOURCE, "intent", turn);
      return add({ kind: "turn", id: row.uuid, turn_id: turn, content, text: firstMessage });
    }
    if (row.type === "result" || row.message?.stop_reason === "end_turn") {
      return add({
        kind: "terminal", id: row.uuid ?? row.message?.id,
        status: row.is_error || row.subtype?.startsWith("error") ? "failed" : "success", verified: true,
      });
    }
    return true;
  }, { include: (name) => name.endsWith(".jsonl") });
}
