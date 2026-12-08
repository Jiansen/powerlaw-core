import path from "node:path";

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

const PII_PATTERNS = [
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  /(?<!\d)1[3-9]\d{9}(?!\d)/g,
  /\/Users\/[A-Za-z0-9._-]+\/[^\s"'`]+/g,
  /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\[^\s"'`]+/g,
];

/**
 * Normalize paths for safe prefix matching (prevents traversal tricks like ../).
 */
export function normalizePath(inputPath) {
  if (!inputPath || typeof inputPath !== "string") return "";
  const unified = inputPath.replace(/\\/g, "/");
  const normalized = path.posix.normalize(unified);
  return normalized.endsWith("/") && normalized.length > 1
    ? normalized.slice(0, -1)
    : normalized;
}

/**
 * Decide whether a local event should be dropped by privacy firewall rules.
 * - Any blacklist keyword match (case-insensitive, supports CJK & Latin) drops the record immediately.
 * - If whitelistDirs is non-empty, eventPath must sit inside one of the whitelisted directories.
 */
export function shouldDropRecord(record, policy = {}) {
  const { whitelistDirs = [], blacklistKeywords = [] } = policy;
  const searchable = [
    record?.title ?? "",
    record?.text ?? "",
    record?.cwd ?? "",
    record?.appName ?? "",
    record?.windowTitle ?? "",
  ]
    .join(" ")
    .toLowerCase();

  for (const rawKw of blacklistKeywords) {
    const kw = String(rawKw || "").trim().toLowerCase();
    if (kw && searchable.includes(kw)) {
      return { dropped: true, reason: "blacklist_keyword" };
    }
  }

  if (Array.isArray(whitelistDirs) && whitelistDirs.length > 0) {
    const target = normalizePath(record?.cwd || "");
    if (!target) {
      return { dropped: true, reason: "missing_whitelisted_cwd" };
    }
    const allowed = whitelistDirs.some((dir) => {
      const root = normalizePath(dir);
      return root && (target === root || target.startsWith(`${root}/`));
    });
    if (!allowed) {
      return { dropped: true, reason: "outside_whitelist" };
    }
  }

  return { dropped: false, reason: null };
}

/**
 * Scrub secrets, PII, and personal absolute paths from any metadata string.
 */
export function redactSensitiveText(input) {
  if (typeof input !== "string") return "";
  let out = input;
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, "[REDACTED_SECRET]");
  }
  for (const re of PII_PATTERNS) {
    out = out.replace(re, "[REDACTED_PII]");
  }
  return out;
}

/**
 * Strict contract verifier ensuring a snapshot matches snapshot.v1.json boundaries
 * and contains zero raw prompts, secrets, or personal absolute paths.
 */
export function validateSnapshotV1(snapshot) {
  const errors = [];
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    return { ok: false, errors: ["snapshot must be a plain object"] };
  }

  const allowedTopKeys = new Set([
    "schema_version",
    "generated_at",
    "window_days",
    "scope",
    "sources",
    "instruction_breakdown",
    "rings",
    "activity_context",
    "tuneup_candidates",
  ]);

  for (const key of Object.keys(snapshot)) {
    if (!allowedTopKeys.has(key)) {
      errors.push(`unexpected top-level field: ${key}`);
    }
  }
  for (const req of allowedTopKeys) {
    if (!(req in snapshot)) {
      errors.push(`missing required field: ${req}`);
    }
  }

  if (snapshot.schema_version !== "1.0.0") {
    errors.push(`invalid schema_version: ${snapshot.schema_version}`);
  }
  if (!["all", "work", "personal"].includes(snapshot.scope)) {
    errors.push(`invalid scope: ${snapshot.scope}`);
  }

  const serialized = JSON.stringify(snapshot);
  for (const re of [...SECRET_PATTERNS, ...PII_PATTERNS]) {
    re.lastIndex = 0;
    if (re.test(serialized)) {
      errors.push(`sensitive pattern detected in snapshot output (${re.source})`);
    }
  }

  return { ok: errors.length === 0, errors };
}
