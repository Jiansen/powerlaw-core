import fs from "node:fs";
import path from "node:path";
import { dayKey, timestamp } from "../time.mjs";
import { digest } from "../watermark.mjs";
import { bindingKey, identifier, readMetadata } from "./common.mjs";

export const browserDomains = Object.freeze(["chatgpt", "claude", "doubao", "deepseek", "kimi"]);
const turnKeys = new Set(["domain_enum", "session_token", "turn_seq", "has_attachment", "practice_bound", "timestamp"]);
const SIGNAL_LIFETIME_MS = 2 * 60 * 60 * 1000;

export function browserRecord(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  const at = typeof row.timestamp === "string" ? timestamp(row.timestamp) : null;
  if (!at) return null;
  if (row.type === "heartbeat" && Object.keys(row).length === 2) return { type: "heartbeat", timestamp: at };
  if (Object.keys(row).length !== turnKeys.size || !Object.keys(row).every((key) => turnKeys.has(key)) ||
      !browserDomains.includes(row.domain_enum) || typeof row.session_token !== "string" ||
      !/^[-_a-zA-Z0-9]{8,128}$/.test(row.session_token) ||
      !Number.isSafeInteger(row.turn_seq) || row.turn_seq < 1 ||
      typeof row.has_attachment !== "boolean" || typeof row.practice_bound !== "boolean") return null;
  return {
    domain_enum: row.domain_enum, session_token: row.session_token, turn_seq: row.turn_seq,
    has_attachment: row.has_attachment, practice_bound: row.practice_bound, timestamp: at,
  };
}

export function collectBrowser(store, { home, now, config }) {
  const source = "browser_web_ai";
  const configuredScope = config?.sourceScopes?.[source];
  const evidence = store.events.filter((event) => event.source === source);
  readMetadata(store, [path.join(home, "browser-events")], (row) => {
    const record = browserRecord(row);
    if (!record) return false;
    const at = record.timestamp;
    if (record.type === "heartbeat") {
      const event = { id: digest(source, "heartbeat", at), source, kind: "heartbeat", at };
      if (store.add(event)) evidence.push(event);
      return true;
    }
    const session = identifier(source, "session", record.session_token);
    const id = digest(source, session, record.turn_seq);
    const event = {
      id, source, session, intent: id, binding: bindingKey(record.session_token),
      kind: "turn", bucket: "human_direct", at,
      attachment: record.has_attachment, practiceBound: record.practice_bound,
      scope: ["work", "personal"].includes(configuredScope) ? configuredScope : null,
    };
    if (store.add(event)) evidence.push(event);
    return true;
  }, { depth: 1 });
  const accepted = evidence.filter((event) => event.at <= now).sort((a, b) => a.at.localeCompare(b.at));
  const lastSeen = accepted.at(-1)?.at ?? null;
  store.data.probeId ??= accepted.find((event) => event.kind === "turn")?.id ?? null;
  return {
    healthy: lastSeen !== null && +new Date(now) - +new Date(lastSeen) <= SIGNAL_LIFETIME_MS,
    lastSeen, probeId: store.data.probeId,
  };
}

export function appendBrowserRecord(home, message, receivedAt = new Date().toISOString()) {
  const record = browserRecord(message);
  if (!record || +new Date(record.timestamp) > +new Date(receivedAt) + 60_000) return false;
  const dir = path.join(home, "browser-events");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const flags = fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT |
    (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
  const file = path.join(dir, `${dayKey(record.timestamp, "UTC")}.jsonl`);
  const fd = fs.openSync(file, flags, 0o600);
  try {
    if (!fs.fstatSync(fd).isFile()) return false;
    fs.writeFileSync(fd, JSON.stringify(record) + "\n");
    return true;
  } finally {
    fs.closeSync(fd);
  }
}
