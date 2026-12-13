import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { dayKey, daysEnding } from "./time.mjs";

export function powerlawHome() {
  return path.resolve(process.env.POWERLAW_HOME || path.join(os.homedir(), ".powerlaw"));
}

export function sourceHome(home) {
  return process.env.POWERLAW_HOME || home !== powerlawHome() ? path.join(home, "sources") : os.homedir();
}

export function digest(...values) {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
}

export function writeJson(file, data) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, `.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temp, JSON.stringify(data) + "\n", { flag: "wx", mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export class StateBusyError extends Error {}

function recoverLock(file) {
  const recovery = file + ".recovery";
  try {
    fs.mkdirSync(recovery, { mode: 0o700 });
  } catch (error) {
    if (error.code === "EEXIST") return false;
    throw error;
  }
  try {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return true;
    if (!stat.isFile()) return false;
    const pid = Number(fs.readFileSync(file, "utf8"));
    if (!Number.isSafeInteger(pid) || pid < 2) return false;
    try {
      process.kill(pid, 0);
      return false;
    } catch (error) {
      if (error.code !== "ESRCH") return false;
    }
    const current = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!current) return true;
    if (current.ino !== stat.ino || current.dev !== stat.dev) return false;
    fs.unlinkSync(file);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return true;
    throw error;
  } finally {
    fs.rmdirSync(recovery);
  }
}

export function withStateLock(home, operation) {
  const dir = path.join(home, "state");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = path.join(dir, ".write-lock");
  let fd;
  try {
    fd = fs.openSync(lock, "wx", 0o600);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    if (!recoverLock(lock)) throw new StateBusyError("Powerlaw state is locked by another writer.", { cause: error });
    try {
      fd = fs.openSync(lock, "wx", 0o600);
    } catch (retry) {
      if (retry.code === "EEXIST") throw new StateBusyError("Powerlaw state is locked by another writer.", { cause: retry });
      throw retry;
    }
  }
  try {
    fs.writeFileSync(fd, String(process.pid));
    return operation();
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}

function newState() {
  return { files: {}, sqlite: {}, events: {}, sources: {}, probeId: null };
}

function tailHash(fd, offset) {
  const count = Math.min(offset, 4096);
  const buffer = Buffer.alloc(count);
  const length = fs.readSync(fd, buffer, 0, count, offset - count);
  return createHash("sha256").update(buffer.subarray(0, length)).digest("hex");
}

const OPEN_FILE = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
const RECORD_LIMIT = 16 * 1024 * 1024;

export class Watermark {
  constructor(home = powerlawHome()) {
    this.file = path.join(home, "state", "watermark.json");
    this.data = { ...newState(), ...readJson(this.file) };
  }

  save() {
    writeJson(this.file, this.data);
  }

  readFile(file, parse, whole = false, projection) {
    const key = digest(file);
    const cursor = this.data.files[key];
    const previous = cursor?.projection === projection ? cursor : undefined;
    let fd;
    try {
      fd = fs.openSync(file, OPEN_FILE);
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) return false;
      const inode = `${stat.dev}:${stat.ino}`;
      const same = previous?.inode === inode && previous.size === stat.size &&
        previous.lastMtimeMs === stat.mtimeMs && previous.ctimeMs === stat.ctimeMs;
      if (same) return previous.supported;
      const append = !whole && previous?.inode === inode && stat.size > previous.size &&
        previous.byteOffset > 0 && tailHash(fd, previous.byteOffset) === previous.boundaryHash;
      let offset = append ? previous.byteOffset : 0;
      let supported = append ? previous.supported : false;
      if (whole) {
        if (stat.size <= RECORD_LIMIT) {
          const buffer = Buffer.alloc(stat.size);
          const length = fs.readSync(fd, buffer, 0, stat.size, 0);
          if (length === stat.size) {
            supported = parseJson(buffer, parse, 0);
            offset = length;
          }
        }
      } else {
        const result = readLines(fd, offset, stat.size, parse);
        offset = result.offset;
        supported ||= result.supported;
      }
      this.data.files[key] = {
        projection, inode, size: stat.size, byteOffset: offset, lastMtimeMs: stat.mtimeMs,
        boundaryHash: tailHash(fd, offset), ctimeMs: stat.ctimeMs, supported,
      };
      return supported;
    } catch (error) {
      if (["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP", "EBUSY"].includes(error.code)) return false;
      throw error;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  getFileContext(file, projection) {
    const cursor = this.data.files[digest(file)];
    return cursor?.projection === projection ? cursor?.context : undefined;
  }

  setFileContext(file, context) {
    const cursor = this.data.files[digest(file)];
    if (cursor) cursor.context = context;
  }

  getSqliteCursor(file) {
    return this.data.sqlite[digest(file)];
  }

  setSqliteCursor(file, cursor) {
    this.data.sqlite[digest(file)] = cursor;
  }

  add(event) {
    if (!event || Object.hasOwn(this.data.events, event.id)) return false;
    this.data.events[event.id] = event;
    return true;
  }

  get events() {
    return Object.values(this.data.events);
  }

  markSource(id, { healthy, evidenceAt = null }, now, timezone) {
    const source = this.data.sources[id] ??= { lastSeenAt: null, firstSignalAt: null, dates: {} };
    if (evidenceAt && (!source.lastSeenAt || evidenceAt > source.lastSeenAt)) source.lastSeenAt = evidenceAt;
    if (evidenceAt && (!source.firstSignalAt || evidenceAt < source.firstSignalAt)) source.firstSignalAt = evidenceAt;
    source.dates[dayKey(now, timezone)] = healthy;
    return source;
  }
}

function parseJson(buffer, accept, offset) {
  if (!buffer.length) return false;
  let row;
  try {
    row = JSON.parse(buffer.toString("utf8"));
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
  return accept(row, offset) === true;
}

function readLines(fd, start, limit, accept) {
  const buffer = Buffer.alloc(64 * 1024);
  let parts = [];
  let size = 0;
  let supported = false;
  let offset = start;
  let position = start;
  for (; position < limit;) {
    const bytes = fs.readSync(fd, buffer, 0, Math.min(buffer.length, limit - position), position);
    if (!bytes) break;
    let cursor = 0;
    while (cursor < bytes) {
      const newline = buffer.indexOf(10, cursor);
      const end = newline >= cursor && newline < bytes ? newline : bytes;
      size += end - cursor;
      if (size <= RECORD_LIMIT) parts.push(Buffer.from(buffer.subarray(cursor, end)));
      if (end < bytes) {
        if (size <= RECORD_LIMIT && parseJson(Buffer.concat(parts), accept, offset)) supported = true;
        parts = [];
        size = 0;
        offset = position + end + 1;
      }
      cursor = end + 1;
    }
    position += bytes;
  }
  if (position === limit && size > 0 && size <= RECORD_LIMIT && parseJson(Buffer.concat(parts), accept, offset)) {
    supported = true;
    offset = position;
  }
  return { offset, supported };
}

export function hasCoverage(days, today, count) {
  return daysEnding(today, count).every((day) => days.has(day));
}
