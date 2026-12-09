import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { assetKey, listFiles } from "./adapters/common.mjs";
import { dayKey, shiftDay, timestamp } from "./time.mjs";
import { digest, hasCoverage, readJson, writeJson } from "./watermark.mjs";

const AREAS = { skill: "skills", tool: "tools", wishlist: "wishlist" };
const TYPES = new Set([...Object.keys(AREAS), "automation"]);
const ARCHIVE_ID = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z(?:-[a-f\d]{8})?$/;
export class TuneupError extends Error {}

const NO_LINK = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);

function roots(home, sourceHome) {
  return {
    assets: path.join(home, "assets"),
    codex_skills: path.join(sourceHome, ".codex", "skills"),
    claude_skills: path.join(sourceHome, ".claude", "skills"),
    cursor_rules: path.join(sourceHome, ".cursor", "rules"),
    codex_automations: path.join(sourceHome, ".codex", "automations"),
  };
}

function resolveFile(base, relative, anchor, allowMissing = false) {
  if (typeof relative !== "string" || path.isAbsolute(relative) ||
      relative.split(/[\\/]/).some((piece) => !piece || piece === "." || piece === "..")) return null;
  const parts = relative.split(path.sep);
  let file = base;
  try {
    if (fs.realpathSync(base) !== path.join(fs.realpathSync(anchor), path.relative(anchor, base))) return null;
    for (let index = 0; index < parts.length; index++) {
      file = path.join(file, parts[index]);
      const last = index === parts.length - 1;
      let stat;
      try { stat = fs.lstatSync(file); } catch (error) {
        if (allowMissing && last && error.code === "ENOENT") return file;
        throw error;
      }
      if (last ? !stat.isFile() : !stat.isDirectory()) return null;
    }
    return file;
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(error.code)) return null;
    throw error;
  }
}

function inventory(home, sourceHome) {
  const locations = roots(home, sourceHome);
  const data = readJson(path.join(home, "tuneup", "inventory.json"), {});
  const items = new Map();
  const add = ({ root, file, kind, identity, scope }) => {
    if (!Object.hasOwn(locations, root) || !TYPES.has(kind)) return;
    const absolute = resolveFile(locations[root], file, root === "assets" ? home : sourceHome);
    if (!absolute) return;
    const key = assetKey(typeof identity === "string" && identity ? identity : `${root}/${file}`);
    if (!key) return;
    const stat = fs.statSync(absolute);
    items.set(absolute, {
      id: digest("candidate", root, file).slice(0, 24), root, file, stat, absolute, kind, key,
      scope: ["work", "personal"].includes(scope) ? scope : null,
    });
  };
  for (const [root, base] of Object.entries(locations)) {
    const include = {
      assets: (name) => /\.(?:md|mdc)$/i.test(name),
      codex_skills: (name) => name === "SKILL.md",
      claude_skills: (name) => name === "SKILL.md",
      cursor_rules: (name) => name.endsWith(".mdc"),
      codex_automations: (name) => name === "automation.toml",
    }[root];
    for (const file of listFiles(base, include)) {
      const relative = path.relative(base, file);
      const kind = root.endsWith("automations") ? "automation" : "skill";
      const identity = kind === "automation" ? path.basename(path.dirname(file)) : undefined;
      add({ root, file: relative, kind, identity });
    }
  }
  for (const entry of Array.isArray(data.entries) ? data.entries : []) {
    if (entry && typeof entry === "object") add(entry);
  }
  return [...items.values()];
}

function readBytes(file) {
  const fd = fs.openSync(file, NO_LINK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new TuneupError("Tune-up requires a regular file.");
    return { bytes: fs.readFileSync(fd), mode: stat.mode & 0o777 };
  } finally {
    fs.closeSync(fd);
  }
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function observeAssets(store, items, now) {
  const previous = store.data.assets ?? {};
  const next = { ...previous };
  for (const item of items) {
    if (item.kind !== "skill") continue;
    const stat = item.stat;
    const revision = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    const prior = previous[item.key];
    if (prior?.revision === revision) continue;
    let hash;
    try { hash = sha256(readBytes(item.absolute).bytes); } catch (error) {
      if (["ENOENT", "EACCES", "EPERM", "ELOOP"].includes(error.code)) continue;
      throw error;
    }
    next[item.key] = { revision, hash };
    if (prior ? prior.hash !== hash : store.data.assets !== undefined) {
      const id = digest("asset_revision", item.key, hash);
      store.add({
        id, evidence: id, source: "local_assets", kind: "asset_created", at: now,
        asset: item.key, scope: item.scope, verified: true,
      });
    }
  }
  store.data.assets = next;
}

function manifests(home) {
  const dir = path.join(home, "archive");
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return entries.filter((entry) => entry.isDirectory() && ARCHIVE_ID.test(entry.name)).sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      const manifest = readJson(path.join(dir, entry.name, "manifest.json"));
      return manifest?.archived ? [manifest] : [];
    });
}

export function archiveEvents(home) {
  const seen = new Set();
  return manifests(home).flatMap((manifest) => {
    if (!timestamp(manifest.at) || !/^[a-f\d]{24}$/.test(manifest.id) || !/^[a-f\d]{64}$/.test(manifest.sha256)) return [];
    const id = digest("archived", manifest.id, manifest.sha256);
    if (seen.has(id)) return [];
    seen.add(id);
    return [{ id, kind: "archive", at: manifest.at, scope: manifest.scope }];
  });
}

function ineffective(events) {
  const runs = new Map();
  for (const event of [...events].sort((a, b) => a.at.localeCompare(b.at))) {
    const key = event.run ?? event.id;
    runs.delete(key);
    runs.set(key, event);
  }
  const recent = [...runs.values()].slice(-3);
  return recent.length === 3 && recent.every((run) => run.verified && !run.monitor && ["ineffective", "silent"].includes(run.status));
}

export function assessTuneup(home, sourceHome, events, { today, timezone, coveredDays, scope = "all" }) {
  const items = inventory(home, sourceHome);
  const counts = {
    stale_skills_30d: null, zombie_automations: 0, idle_tools_30d: null, unread_wishlist_21d: null,
  };
  const metrics = {
    skill: ["stale_skills_30d", 30], tool: ["idle_tools_30d", 30], wishlist: ["unread_wishlist_21d", 21],
  };
  const perAsset = new Map();
  const areaCoverage = new Map();
  for (const event of events) {
    if (event.kind === "usage_coverage" && event.area && event.verified) {
      if (!areaCoverage.has(event.area)) areaCoverage.set(event.area, new Set());
      areaCoverage.get(event.area).add(dayKey(event.at, timezone));
    }
    if (event.asset) {
      if (!perAsset.has(event.asset)) perAsset.set(event.asset, []);
      perAsset.get(event.asset).push(event);
    }
  }
  for (const [kind, [metric, days]] of Object.entries(metrics)) {
    if (hasCoverage(coveredDays, today, days) && hasCoverage(areaCoverage.get(AREAS[kind]) ?? new Set(), today, days)) {
      counts[metric] = 0;
    }
  }
  const candidates = [];
  for (const item of items) {
    if (scope !== "all" && item.scope !== scope) continue;
    const evidence = perAsset.get(item.key) ?? [];
    if (item.kind === "automation") {
      if (ineffective(evidence.filter((event) => event.kind === "automation_run"))) {
        counts.zombie_automations++;
        candidates.push({ ...item, reason: "repeated_ineffective_runs" });
      }
      continue;
    }
    const [metric, days] = metrics[item.kind];
    const since = shiftDay(today, 1 - days);
    if (counts[metric] === null || dayKey(item.stat.mtimeMs, timezone) >= since) continue;
    const observed = evidence.some((event) => ["asset_created", "asset_reused"].includes(event.kind) &&
      dayKey(event.at, timezone) >= since);
    if (!observed) {
      counts[metric]++;
      candidates.push({ ...item, reason: metric });
    }
  }
  return { items, candidates, counts };
}

export function publicCandidates(candidates) {
  return candidates.map(({ id, kind, reason }) => ({ id, kind, reason }));
}

export function archiveCandidate(home, sourceHome, candidate, now) {
  const original = resolveFile(roots(home, sourceHome)[candidate.root], candidate.file,
    candidate.root === "assets" ? home : sourceHome);
  if (!original) throw new TuneupError("The candidate is no longer available.");
  const { bytes, mode } = readBytes(original);
  const checksum = sha256(bytes);
  const archiveRoot = path.join(home, "archive");
  fs.mkdirSync(archiveRoot, { recursive: true, mode: 0o700 });
  if (fs.realpathSync(archiveRoot) !== path.join(fs.realpathSync(home), "archive")) {
    throw new TuneupError("Invalid archive location.");
  }
  const stamp = now.replace(/[:.]/g, "-");
  const archiveId = fs.existsSync(path.join(archiveRoot, stamp)) ? `${stamp}-${randomUUID().slice(0, 8)}` : stamp;
  const dir = path.join(archiveRoot, archiveId);
  fs.mkdirSync(dir, { mode: 0o700 });

  const copy = path.join(dir, "original");
  const manifestFile = path.join(dir, "manifest.json");
  const manifest = {
    id: candidate.id, root: candidate.root, file: candidate.file, scope: candidate.scope, at: now,
    sha256: checksum, mode, location: digest(original), archived: false,
  };
  fs.writeFileSync(copy, bytes, { mode: 0o600, flag: "wx" });
  if (sha256(readBytes(copy).bytes) !== checksum) throw new TuneupError("Archive verification failed.");
  writeJson(manifestFile, manifest);

  const hold = path.join(path.dirname(original), `.${randomUUID()}.powerlaw-hold`);
  fs.renameSync(original, hold);
  try {
    if (sha256(readBytes(hold).bytes) !== checksum) throw new TuneupError("The candidate changed while archiving.");
    manifest.archived = true;
    writeJson(manifestFile, manifest);
  } catch (error) {
    fs.linkSync(hold, original);
    fs.unlinkSync(hold);
    throw error;
  }
  fs.unlinkSync(hold);
  return { archive_id: archiveId, sha256: checksum };
}

export function restoreArchive(home, sourceHome, archiveId) {
  if (!ARCHIVE_ID.test(archiveId)) throw new TuneupError("Invalid archive identifier.");
  const archiveRoot = path.join(home, "archive");
  const manifestFile = resolveFile(archiveRoot, path.join(archiveId, "manifest.json"), home);
  const copy = resolveFile(archiveRoot, path.join(archiveId, "original"), home);
  if (!manifestFile || !copy) throw new TuneupError("Archive is unavailable.");
  const manifest = readJson(manifestFile);
  const locations = roots(home, sourceHome);
  if (!Object.hasOwn(locations, manifest.root)) throw new TuneupError("Invalid original location.");
  const original = resolveFile(locations[manifest.root], manifest.file, manifest.root === "assets" ? home : sourceHome, true);
  if (!original || manifest.location !== digest(original) ||
      !Number.isInteger(manifest.mode) || manifest.mode < 0 || manifest.mode > 0o777) {
    throw new TuneupError("Invalid original location.");
  }
  const { bytes } = readBytes(copy);
  if (sha256(bytes) !== manifest.sha256) throw new TuneupError("Archive checksum mismatch.");

  const temp = path.join(path.dirname(original), `.${randomUUID()}.powerlaw-restore`);
  try {
    fs.writeFileSync(temp, bytes, { flag: "wx", mode: 0o600 });
    fs.chmodSync(temp, manifest.mode);
    try { fs.linkSync(temp, original); } catch (error) {
      if (error.code !== "EEXIST" || sha256(readBytes(original).bytes) !== manifest.sha256) {
        throw new TuneupError("The original location already has different content.", { cause: error });
      }
    }
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return { archive_id: archiveId, sha256: manifest.sha256, restored: true };
}
