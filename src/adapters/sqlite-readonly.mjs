import fs from "node:fs";
import { pathToFileURL } from "node:url";

export function fileStamp(file) {
  try {
    const stat = fs.lstatSync(file);
    return stat.isFile() ? [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs] : null;
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(error.code)) return null;
    throw error;
  }
}

function loadDatabaseSync() {
  if (typeof process.getBuiltinModule !== "function") return null;
  try {
    return process.getBuiltinModule("node:sqlite")?.DatabaseSync ?? null;
  } catch {
    return null;
  }
}

export function openReadonlySqlite(file, { walPending = false } = {}) {
  const DatabaseSync = loadDatabaseSync();
  if (!DatabaseSync) return null;
  const vfs = process.platform === "win32" ? "win32-none" : "unix-none";
  const uri = pathToFileURL(file);
  uri.search = walPending ? `?mode=ro&vfs=${vfs}` : "?mode=ro&immutable=1";
  const db = new DatabaseSync(uri.href, { readOnly: true, timeout: 1000 });
  if (walPending) {
    // Exclusive mode keeps the WAL index in memory; no-lock VFS leaves source -wal/-shm sidecars untouched.
    db.exec("PRAGMA locking_mode=EXCLUSIVE");
  }
  try {
    db.exec("PRAGMA query_only = ON");
  } catch {
    // Handle remains strictly read-only.
  }
  return {
    all(sql, ...params) {
      return db.prepare(sql).all(...params);
    },
    get(sql, ...params) {
      return db.prepare(sql).get(...params);
    },
    tableExists(name) {
      const row = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
      return Boolean(row?.name);
    },
    close() {
      db.close();
    },
  };
}

export function withReadonlySqlite(store, file, collectFn, { projection } = {}) {
  const stamp = fileStamp(file);
  if (!stamp) return false;
  const journal = fileStamp(file + "-wal");
  const signatureFor = (db, wal) => JSON.stringify(projection ? [db, wal, projection] : [db, wal]);
  const signature = signatureFor(stamp, journal);
  const prior = store.getSqliteCursor(file);
  if (prior?.signature === signature) return Boolean(prior.supported);

  const walPending = Boolean(journal && journal[2] > 32);
  let db;
  try {
    db = openReadonlySqlite(file, { walPending });
    if (!db) return false;
    const outcome = collectFn(db);
    if (!outcome || !outcome.supported) return false;
    const afterSignature = signatureFor(fileStamp(file), fileStamp(file + "-wal"));
    if (afterSignature !== signature) {
      // Source was actively checkpointed mid-read; retry once on the fresh image rather than failing blind.
      db.close();
      db = null;
      const retryJournal = fileStamp(file + "-wal");
      const retrySignature = signatureFor(fileStamp(file), retryJournal);
      db = openReadonlySqlite(file, { walPending: Boolean(retryJournal && retryJournal[2] > 32) });
      if (!db) return false;
      const retryOutcome = collectFn(db);
      if (!retryOutcome || !retryOutcome.supported) return false;
      if (typeof retryOutcome.commit === "function") retryOutcome.commit();
      store.setSqliteCursor(file, { signature: retrySignature, rowid: retryOutcome.rowid ?? 0, supported: true });
      return true;
    }
    if (typeof outcome.commit === "function") outcome.commit();
    store.setSqliteCursor(file, {
      signature,
      rowid: outcome.rowid ?? 0,
      supported: true,
    });
    return true;
  } catch {
    return false;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close errors on read-only handle.
      }
    }
  }
}
