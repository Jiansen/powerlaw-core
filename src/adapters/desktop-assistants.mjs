import path from "node:path";
import { appRoots, parseStructured, readMetadata } from "./common.mjs";

const apps = [["workbuddy", "WorkBuddy"], ["doubao", "Doubao"], ["claude_desktop", "Claude"]];

export function collectDesktopAssistants(store, { sourceHome, config }) {
  return Object.fromEntries(apps.map(([source, name]) => {
    const roots = appRoots(sourceHome, name).flatMap((root) =>
      ["sessions", "metadata", "conversations"].map((dir) => path.join(root, dir)));
    const healthy = readMetadata(store, roots, (row, ctx) => parseStructured(store, source, {
      ...row, kind: row.kind ?? (row.role === "user" ? "turn" : undefined),
      id: row.event_id ?? row.message_id ?? row.id,
      session_id: row.session_id ?? row.conversation_id, timestamp: row.timestamp ?? row.created_at,
    }, config, ctx));
    return [source, healthy];
  }));
}
