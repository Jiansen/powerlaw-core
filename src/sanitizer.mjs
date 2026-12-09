import path from "node:path";
import fs from "node:fs";

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{12,}\b/g,
  /\b(?:api[_ -]?key|access[_ -]?token|password)\s*[:=]\s*["']?[^\s"']+/gi,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

const PII_PATTERNS = [
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  /(?<!\d)1[3-9]\d{9}(?!\d)/g,
  /(?:[A-Za-z]:)?[\\/](?:Users|home)[\\/][^\s"'<>&\\/]+(?:[\\/][^\s"'<>&]*)?/gi,
  /(?:^|[\s(])~[\\/][^\s"'<>&]+/g,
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


const schemas = Object.fromEntries(["1", "1.1"].map((version) => [
  version, JSON.parse(fs.readFileSync(new URL(`../schema/snapshot.v${version}.json`, import.meta.url), "utf8")),
]));
const types = {
  object: (value) => value !== null && typeof value === "object" &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)),
  array: Array.isArray,
  integer: Number.isInteger,
  number: Number.isFinite,
  string: (value) => typeof value === "string",
  null: (value) => value === null,
};
const identifierFields = new Set(["id", "pattern_id", "move_id", "recipe_version"]);
const appFields = new Set(["tech_watch_apps", "tech_watch_categories"]);

function validDateTime(value) {
  const match = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return false;
  const date = new Date(`${match[1]}T00:00:00Z`);
  return Number.isFinite(+date) && date.toISOString().startsWith(match[1]);
}

function validate(schema, value, errors, strictLabels, location = "snapshot", field = "") {
  if (schema.type && ![schema.type].flat().some((type) => types[type](value))) {
    errors.push(`${location}: invalid type`);
    return;
  }
  if (Object.hasOwn(schema, "const") && value !== schema.const ||
      schema.enum && !schema.enum.includes(value)) {
    errors.push(`${location}: invalid value`);
  }
  if (typeof value === "string") {
    if (redactSensitiveText(value) !== value) errors.push(`${location}: sensitive text`);
    const length = [...value].length;
    if (length < schema.minLength || length > schema.maxLength ||
        schema.pattern && !new RegExp(schema.pattern, "u").test(value) ||
        schema.format === "date-time" && !validDateTime(value)) {
      errors.push(`${location}: invalid string format`);
    }
    if (strictLabels && (identifierFields.has(field) && !/^[a-z0-9][a-z0-9_.-]*$/i.test(value) ||
        appFields.has(field) && !/^[\p{L}\p{N}][\p{L}\p{N} ._+()&-]*$/u.test(value))) {
      errors.push(`${location}: invalid metadata label`);
    }
    if (field === "timezone") {
      try {
        new Intl.DateTimeFormat("en", { timeZone: value });
      } catch {
        errors.push(`${location}: invalid timezone`);
      }
    }
  } else if (typeof value === "number") {
    if (value < schema.minimum || value > schema.maximum) errors.push(`${location}: out of range`);
  } else if (schema.items) {
    if (value.length > schema.maxItems) errors.push(`${location}: too many items`);
    for (let index = 0; index < value.length; index++) {
      validate(schema.items, value[index], errors, strictLabels, `${location}[${index}]`, field);
    }
  } else if (schema.properties) {
    for (const key of schema.required) {
      if (!Object.hasOwn(value, key)) errors.push(`${location}.${key}: missing field`);
    }
    for (const key of Object.keys(value)) {
      if (Object.hasOwn(schema.properties, key)) {
        validate(schema.properties[key], value[key], errors, strictLabels, `${location}.${key}`, key);
      } else if (schema.additionalProperties === false) {
        errors.push(`${location}: unexpected field`);
      }
    }
  }
}

function validateSnapshot(version, snapshot) {
  const errors = [];
  validate(schemas[version], snapshot, errors, version === "1.1");
  return { ok: errors.length === 0, errors };
}

export function validateSnapshotV1(snapshot) {
  return validateSnapshot("1", snapshot);
}

export function validateSnapshotV11(snapshot) {
  return validateSnapshot("1.1", snapshot);
}
