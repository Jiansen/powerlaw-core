import fs from "node:fs";
import path from "node:path";
import { classifySession } from "../classifier.mjs";
import { shouldDropRecord } from "../sanitizer.mjs";
import { timestamp } from "../time.mjs";
import { digest } from "../watermark.mjs";

const buckets = new Set(["human_direct", "ai_delegated", "bot_cron_or_interbot", "auto_e2e_test"]);
const kinds = new Set([
  "turn", "tool_step", "delegate", "terminal", "interval", "takeover",
  "asset_created", "asset_reused", "reflection", "automation_run", "heartbeat", "usage_coverage",
]);
const statuses = new Map([
  ["completed", "success"], ["succeeded", "success"], ["success", "success"], ["ok", "success"],
  ["failure", "failed"], ["failed", "failed"], ["error", "failed"],
  ["canceled", "cancelled"], ["cancelled", "cancelled"], ["aborted", "cancelled"],
  ["shutdown", "cancelled"], ["interrupted", "cancelled"], ["declined", "cancelled"],
  ["active", "active"], ["sleep", "sleep"], ["approval_wait", "approval_wait"], ["idle", "idle"],
  ["retry", "retry"], ["retry_wait", "retry"], ["pending", "pending"], ["running", "pending"],
  ["silent", "silent"], ["ineffective", "ineffective"], ["healthy", "healthy"],
]);

export function listFiles(root, include, depth = 8) {
  const files = [];
  function visit(dir, remaining) {
    let entries;
    try {
      const info = fs.lstatSync(dir);
      if (!info.isDirectory() || info.isSymbolicLink()) return;
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      if (["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(error.code)) return;
      throw error;
    }
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      if (entry.isFile() && include(entry.name)) files.push(file);
      if (remaining && entry.isDirectory() && !entry.name.startsWith(".")) visit(file, remaining - 1);
    }
  }
  visit(root, depth);
  return files.sort();
}

const validId = (value) => typeof value === "string" && value.length > 0 && value.length <= 2048 ||
  Number.isSafeInteger(value);

export function identifier(source, type, value) {
  return validId(value) ? digest(source, type, value) : null;
}

export const bindingKey = (token) => identifier("practice", "session", token);
export const assetKey = (value) => identifier("local", "asset", value);

export function classifyContext(row, config = {}) {
  const cwd = typeof row.cwd === "string" ? row.cwd : "";
  const meta = { ...row, cwd, text: row.text || row.firstMessage };
  if (shouldDropRecord(meta, config.privacy).dropped) return { blocked: true };
  const dirs = (key) => Array.isArray(config[key]) && config[key].length &&
    !shouldDropRecord({ cwd }, { whitelistDirs: config[key] }).dropped;
  const scope = ["work", "personal"].includes(row.scope) ? row.scope
    : dirs("workDirs") ? "work" : dirs("personalDirs") ? "personal" : null;
  return { scope, bucket: buckets.has(row.bucket) ? row.bucket : classifySession(meta) };
}

export function hasAttachment(row) {
  return row.has_attachment === true || row.hasAttachment === true ||
    [row.attachments, row.images, row.local_images, row.localImages].some((value) => Array.isArray(value) && value.length > 0) ||
    Array.isArray(row.content) && row.content.some((item) =>
      ["image", "input_image", "local_image", "document", "file", "input_file"].includes(item?.type));
}

export function eventFrom(source, row, config, context = {}) {
  if (!row || !kinds.has(row.kind)) return null;
  const at = timestamp(row.timestamp ?? row.at);
  if (!at || context.blocked) return null;
  const classified = classifyContext({
    ...row, cwd: row.cwd, scope: row.scope ?? context.scope,
    bucket: row.bucket ?? context.bucket, parentThreadId: row.parent_intent_id ?? row.parentThreadId,
  }, row.cwd || !context.checked ? config : { ...config, privacy: { ...config?.privacy, whitelistDirs: [] } });
  if (classified.blocked) return null;
  const rawSession = row.session_token ?? row.session_id;
  const session = identifier(source, "session", rawSession) ?? context.session;
  if (!session && ["turn", "tool_step", "terminal", "delegate", "interval", "takeover", "asset_reused"].includes(row.kind)) return null;
  const intent = identifier(source, "intent", row.intent_id ?? row.turn_id) ?? context.intent ??
    (row.kind === "turn" ? identifier(source, "intent", row.id) ?? digest(source, "intent", session, at) : null);
  const parent = identifier(source, "intent", row.parent_intent_id) ?? context.parent ?? null;
  const reportedStatus = statuses.get(row.status);
  const status = reportedStatus === "cancelled" || reportedStatus === "failed" ? reportedStatus
    : Number.isInteger(row.exit_code) ? (row.exit_code === 0 ? "success" : "failed") : reportedStatus ?? null;
  const start = timestamp(row.started_at);
  const end = timestamp(row.ended_at);
  if (row.kind === "interval" && (!start || !end || start >= end || end > at)) return null;
  const step = identifier(source, "step", row.step_id ?? row.id);
  const run = identifier(source, "run", row.run_id ?? row.id);
  const asset = assetKey(row.asset_id);
  const evidence = identifier(source, "evidence", row.evidence_id);
  const keyed = identifier(source, "event", row.id);
  const configuredScope = config?.sourceScopes?.[source];
  return {
    id: digest(source, row.kind, session, keyed ?? [session, intent, parent, at, step, run, asset, evidence, start, end],
      ["delegate", "tool_step", "terminal", "automation_run"].includes(row.kind) ? status : null),
    source, kind: row.kind, at, session: session ?? null, intent, parent,
    binding: bindingKey(rawSession) ?? context.binding ?? null,
    scope: classified.scope ?? (["work", "personal"].includes(configuredScope) ? configuredScope : null),
    bucket: row.kind === "delegate" && !row.bucket ? "ai_delegated" : classified.bucket,
    target: identifier(source, "target", row.target_id), attachment: hasAttachment(row),
    practiceBound: row.practice_bound === true, status, start, end, step, run, asset, evidence,
    explicit: row.explicit === true && row.automatic !== true && row.global_rule !== true,
    verified: row.verified === true || Number.isInteger(row.exit_code), takeover: row.takeover === true,
    retry: row.retry === true, monitor: row.healthy_monitor === true,
    area: ["skills", "tools", "wishlist"].includes(row.area) ? row.area : null,
  };
}

export function readMetadata(store, roots, parse, { include = (name) => /\.jsonl?$/i.test(name), depth, projection } = {}) {
  let healthy = false;
  for (const file of [...new Set(roots.flatMap((root) => listFiles(root, include, depth)))]) {
    let context = store.getFileContext(file, projection) ?? {};
    const supported = store.readFile(file, (row, offset) => {
      if (offset === 0) context = {};
      const rows = Array.isArray(row) ? row : Array.isArray(row?.events) ? row.events : [row];
      let accepted = false;
      for (const item of rows) {
        if (item && typeof item === "object" && !Array.isArray(item) && parse(item, context, file)) accepted = true;
      }
      return accepted || rows.length === 0;
    }, file.endsWith(".json"), projection);
    store.setFileContext(file, context);
    healthy ||= supported;
  }
  return healthy;
}

export function parseStructured(store, source, row, config, context) {
  const event = eventFrom(source, row, config, context);
  if (!event) return false;
  store.add(event);
  return true;
}

export function appRoots(home, app) {
  return [
    path.join(home, "Library", "Application Support", app),
    path.join(home, ".config", app),
    path.join(home, "AppData", "Roaming", app),
  ];
}
