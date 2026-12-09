import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", "coverage"]);

// Files allowed to mention forbidden patterns ONLY as test assertions or guardrail rules.
const SELF_EXEMPT_FILES = new Set([
  "scripts/ci-guardrails.mjs",
  "tests/ci-guardrails.test.mjs",
  "tests/privacy-sanitizer.test.mjs",
  "AGENTS.md",
  ".cursor/rules/repo-boundary.mdc",
]);

export const FORBIDDEN_EXTENSIONS = new Set([
  ".sqlite",
  ".db",
  ".vscdb",
  ".jsonl",
  ".zst",
  ".pem",
  ".key",
  ".p12",
]);

export const FORBIDDEN_CROSS_REPO_PATTERNS = [
  { id: "private-repo-import", re: /\bpowerlaw-app\b/i, scope: "code_and_docs" },
  { id: "proprietary-license-leak", re: /\bAll Rights Reserved\b|\bProprietary and Confidential\b/i, scope: "all" },
  { id: "commercial-pricing-leak", re: /(?:¥|RMB)\s*2,?980|团队体验包|企业内训报价|付费诊断包/i, scope: "all" },
];

export const FORBIDDEN_PERSONAL_PATH_PATTERNS = [
  { id: "macos-user-path", re: /\/Users\/(?!<name>|example|runner)[A-Za-z0-9._-]+\// },
  { id: "windows-user-path", re: /[A-Za-z]:\\Users\\(?!<name>|example|runner)[A-Za-z0-9._-]+\\/ },
];

export const FORBIDDEN_RUNTIME_EXFIL_PATTERNS = [
  { id: "outbound-fetch", re: /\bfetch\s*\(/ },
  { id: "outbound-http-request", re: /\bhttps?\.(request|get)\s*\(/ },
  { id: "outbound-websocket", re: /\bnew\s+WebSocket\s*\(/ },
  { id: "outbound-axios", re: /\baxios\b/ },
  { id: "outbound-sendbeacon", re: /\bsendBeacon\s*\(/ },
  { id: "outbound-xhr", re: /\bXMLHttpRequest\b/ },
  { id: "outbound-net-connect", re: /\bnet\.connect\s*\(/ },
];

export const FORBIDDEN_SURVEILLANCE_PATTERNS = [
  { id: "macos-screen-capture", re: /\b(CGDisplayCreateImage|ScreenCaptureKit|SCStream|CGWindowListCreateImage)\b/ },
  { id: "windows-screen-capture", re: /\b(BitBlt|GetDC|CopyFromScreen)\b/ },
  { id: "keylogger-hook", re: /\b(SetWindowsHookEx|CGEventTapCreate|keylogger)\b/i },
];

export const FORBIDDEN_SECRET_PATTERNS = [
  { id: "openai-key", re: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { id: "github-token", re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { id: "private-key-header", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];

function walkFiles(dir, base = dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(base, full).replace(/\\/g, "/");
    if (entry.isDirectory()) {
      walkFiles(full, base, acc);
    } else {
      acc.push({ full, rel, name: entry.name });
    }
  }
  return acc;
}

export function scanContent(relPath, content) {
  const violations = [];
  const isExempt = SELF_EXEMPT_FILES.has(relPath);
  const isRuntimeCode = ["src/", "bin/", "extension/"].some((prefix) => relPath.startsWith(prefix));

  if (!isExempt) {
    for (const rule of FORBIDDEN_CROSS_REPO_PATTERNS) {
      if (rule.re.test(content)) {
        violations.push({ file: relPath, rule: rule.id, detail: "Cross-repo or proprietary contamination detected" });
      }
    }
    for (const rule of FORBIDDEN_PERSONAL_PATH_PATTERNS) {
      if (rule.re.test(content)) {
        violations.push({ file: relPath, rule: rule.id, detail: "Personal absolute filesystem path detected" });
      }
    }
    for (const rule of FORBIDDEN_SECRET_PATTERNS) {
      if (rule.re.test(content)) {
        violations.push({ file: relPath, rule: rule.id, detail: "Potential secret or private key committed" });
      }
    }
  }

  if (isRuntimeCode) {
    for (const rule of FORBIDDEN_RUNTIME_EXFIL_PATTERNS) {
      if (rule.re.test(content)) {
        violations.push({ file: relPath, rule: rule.id, detail: "Outbound network API forbidden in offline collector runtime" });
      }
    }
    for (const rule of FORBIDDEN_SURVEILLANCE_PATTERNS) {
      if (rule.re.test(content)) {
        violations.push({ file: relPath, rule: rule.id, detail: "Screen-capture or keylogging API strictly forbidden" });
      }
    }
  }

  return violations;
}

export function runRepoGuardrails(rootDir = REPO_ROOT) {
  const violations = [];
  const files = walkFiles(rootDir);

  // 1. License & package.json integrity
  const licensePath = path.join(rootDir, "LICENSE");
  if (!fs.existsSync(licensePath) || !fs.readFileSync(licensePath, "utf8").includes("Apache License")) {
    violations.push({ file: "LICENSE", rule: "apache-license-missing", detail: "Apache 2.0 LICENSE must be present" });
  }

  const pkgPath = path.join(rootDir, "package.json");
  if (!fs.existsSync(pkgPath)) {
    violations.push({ file: "package.json", rule: "package-json-missing", detail: "package.json missing" });
  } else {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    if (pkg.license !== "Apache-2.0") {
      violations.push({ file: "package.json", rule: "license-mismatch", detail: `Expected Apache-2.0, got ${pkg.license}` });
    }
  }

  // 2. Schema strictness integrity
  const schemaPath = path.join(rootDir, "schema", "snapshot.v1.json");
  if (!fs.existsSync(schemaPath)) {
    violations.push({ file: "schema/snapshot.v1.json", rule: "schema-missing", detail: "Contract schema missing" });
  } else {
    const schema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
    if (schema.additionalProperties !== false) {
      violations.push({ file: "schema/snapshot.v1.json", rule: "schema-not-strict", detail: "Top-level additionalProperties must be false" });
    }
  }

  // 3. Scan every file for forbidden extensions, env files, and contamination
  for (const f of files) {
    const ext = path.extname(f.name).toLowerCase();
    if (FORBIDDEN_EXTENSIONS.has(ext) || f.name === ".env" || f.name.startsWith(".env.")) {
      violations.push({ file: f.rel, rule: "forbidden-file-artifact", detail: `Forbidden log/db/secret file committed: ${f.name}` });
      continue;
    }

    const content = fs.readFileSync(f.full, "utf8");
    violations.push(...scanContent(f.rel, content));
  }

  return { ok: violations.length === 0, checkedFiles: files.length, violations };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = runRepoGuardrails();
  if (!res.ok) {
    console.error(`❌ Powerlaw CI Guardrails FAILED (${res.violations.length} violations across ${res.checkedFiles} files):`);
    for (const v of res.violations) {
      console.error(`  - [${v.rule}] ${v.file}: ${v.detail}`);
    }
    process.exit(1);
  }
  console.log(`✅ Powerlaw CI Guardrails PASSED (${res.checkedFiles} files verified: zero contamination, zero exfil, zero surveillance, Apache-2.0 intact).`);
}
