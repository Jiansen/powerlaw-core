import path from "node:path";
import { appRoots, parseStructured, readMetadata } from "./common.mjs";
import { fileStamp, withReadonlySqlite } from "./sqlite-readonly.mjs";
import { pathToFileURL } from "node:url";

const SOURCE = "cursor";

function collectConversationSearchDb(store, file, config) {
  return withReadonlySqlite(store, file, (db) => {
    if (!db.tableExists("conversations")) return { supported: false };
    const rows = db.all(
      `SELECT id, title, updated_at, source, is_archived
       FROM conversations
       ORDER BY updated_at DESC
       LIMIT 2000`,
    );
    const metadata = [];
    for (const row of rows) {
      if (!row?.id || !row?.updated_at) continue;
      const at = Number(row.updated_at) > 1e11 ? Number(row.updated_at) : Number(row.updated_at) * 1000;
      const turnId = `cs:${row.id}`;
      metadata.push({
        kind: "turn",
        id: turnId,
        turn_id: turnId,
        session_id: row.id,
        timestamp: at,
        firstMessage: row.title || "",
      });
    }
    return {
      supported: true,
      rowid: rows.length,
      commit() {
        for (const item of metadata) parseStructured(store, SOURCE, item, config);
      },
    };
  });
}

function projectCursorKvRows(rows, metadata) {
  let supported = false;
  let lastRowId = 0;
  for (const row of rows) {
    if (Number.isSafeInteger(row.rowid)) lastRowId = row.rowid;
    let data;
    try {
      data = JSON.parse(row.value);
    } catch {
      continue;
    }
    const [type, session, id] = String(row.key ?? "").split(":");
    const at = data?.createdAt ?? data?.timestamp;
    if (type === "bubbleId" && session && id && at && [1, 2].includes(data?.type)) {
      supported = true;
      if (data.type === 1 && !data.isSimulatedMsg) {
        metadata.push({
          kind: "turn", id, session_id: session, timestamp: at, turn_id: id,
          has_attachment: Boolean(data.images?.length || data.attachments?.length),
          cwd: data.cwd, firstMessage: data.text,
        });
      } else if (data.type === 2 && data.parentBubbleId && data.toolFormerData) {
        const tool = data.toolFormerData;
        metadata.push({
          kind: "tool_step", id, session_id: session, timestamp: at, turn_id: data.parentBubbleId,
          status: tool.status, exit_code: tool.exitCode,
        });
      }
      if (data.type === 2 && data.parentBubbleId && data.status === "completed") {
        metadata.push({
          kind: "terminal", id, session_id: session, timestamp: at, turn_id: data.parentBubbleId,
          status: "success", verified: true,
        });
      }
    } else if (type === "composerData" && data?.composerId && data.fullConversationHeadersOnly?.length === 0) {
      supported = true;
    }
  }
  return { supported, rowid: lastRowId };
}

function collectStateDatabaseNative(store, file, config) {
  return withReadonlySqlite(store, file, (db) => {
    const metadata = [];
    // Fast-Index-First: modern Cursor stores lightweight headers in composerHeaders (100-500 rows)
    // instead of requiring a full table scan over a multi-gigabyte cursorDiskKV table.
    if (db.tableExists("composerHeaders")) {
      const headers = db.all(
        `SELECT rowid, composerId, createdAt, lastUpdatedAt, isSubagent, value
         FROM composerHeaders
         ORDER BY COALESCE(lastUpdatedAt, createdAt, 0) DESC
         LIMIT 2000`,
      );
      let maxRowId = 0;
      for (const row of headers) {
        if (Number.isSafeInteger(row.rowid) && row.rowid > maxRowId) maxRowId = row.rowid;
        if (!row?.composerId) continue;
        let parsed = null;
        if (typeof row.value === "string" && row.value.length <= 65536) {
          try {
            parsed = JSON.parse(row.value);
          } catch {
            parsed = null;
          }
        }
        const at = row.lastUpdatedAt ?? row.createdAt ?? parsed?.lastUpdatedAt ?? parsed?.createdAt;
        if (!at) continue;
        const turnId = `ch:${row.composerId}`;
        metadata.push({
          kind: "turn",
          id: turnId,
          turn_id: turnId,
          session_id: row.composerId,
          timestamp: at,
          firstMessage: parsed?.name || parsed?.subtitle || "",
          bucket: row.isSubagent ? "ai_delegated" : undefined,
        });
      }
      return {
        supported: true,
        rowid: maxRowId || headers.length,
        commit() {
          for (const item of metadata) parseStructured(store, SOURCE, item, config);
        },
      };
    }

    if (!db.tableExists("cursorDiskKV")) return { supported: false };
    const rows = db.all(
      `SELECT rowid, key, CAST(value AS TEXT) AS value FROM cursorDiskKV
       WHERE (key GLOB 'bubbleId:*' OR key GLOB 'composerData:*')
         AND length(value) <= 524288
       ORDER BY rowid
       LIMIT 5000`,
    );
    const { supported, rowid } = projectCursorKvRows(rows, metadata);
    return {
      supported,
      rowid,
      commit() {
        for (const item of metadata) parseStructured(store, SOURCE, item, config);
      },
    };
  });
}

function collectStateDatabaseFallbackCli(store, file, config, sqlite) {
  const stamp = fileStamp(file);
  if (!stamp) return false;
  const journal = fileStamp(file + "-wal");
  const signature = JSON.stringify([stamp, journal]);
  const prior = store.getSqliteCursor(file);
  if (prior?.signature === signature) return prior.supported;
  const walPending = journal?.[2] > 32;
  const vfs = process.platform === "win32" ? "win32-none" : "unix-none";
  const discard = process.platform === "win32" ? "NUL" : "/dev/null";
  const uri = pathToFileURL(file);
  uri.search = walPending ? `?mode=ro&vfs=${vfs}` : "?mode=ro&immutable=1";
  const prelude = walPending ? [`.output ${discard}`, "PRAGMA locking_mode=EXCLUSIVE", ".output stdout"] : [];
  const query = (sql) => JSON.parse(sqlite("sqlite3", [
    "-batch", "-bail", "-readonly", "-init", discard, "-json", uri.href, ...prelude, sql,
  ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024, timeout: 2500 }).trim() || "[]");

  const metadata = [];
  let rowid = 0;
  let supported = false;
  try {
    const table = query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'cursorDiskKV'");
    if (!table.length) return false;
    const rows = query(`SELECT rowid, key, CAST(value AS TEXT) AS value FROM cursorDiskKV
      WHERE (key GLOB 'bubbleId:*' OR key GLOB 'composerData:*')
      AND length(value) <= 524288 ORDER BY rowid LIMIT 5000`);
    const projected = projectCursorKvRows(rows, metadata);
    supported = projected.supported;
    rowid = projected.rowid;
  } catch {
    return false;
  }
  if (signature !== JSON.stringify([fileStamp(file), fileStamp(file + "-wal")])) return false;
  for (const row of metadata) parseStructured(store, SOURCE, row, config);
  store.setSqliteCursor(file, { signature, rowid, supported });
  return supported;
}

export function collectCursor(store, { sourceHome, config, sqlite, scanMode = "fast" }) {
  const cli = path.join(sourceHome, ".cursor", "projects");
  const roots = appRoots(sourceHome, "Cursor");
  let fastIndexed = false;
  let healthy = false;

  for (const root of roots) {
    const storageDir = path.join(root, "User", "globalStorage");
    const searchDb = path.join(storageDir, "conversation-search.db");
    const stateDb = path.join(storageDir, "state.vscdb");
    if (typeof sqlite === "function") {
      if (collectStateDatabaseFallbackCli(store, stateDb, config, sqlite)) healthy = true;
      continue;
    }
    const fastSearchOk = collectConversationSearchDb(store, searchDb, config);
    if (fastSearchOk) {
      fastIndexed = true;
      healthy = true;
    }
    if (!fastSearchOk || scanMode === "full") {
      if (collectStateDatabaseNative(store, stateDb, config)) healthy = true;
    }
  }

  // Skip scanning gigabytes of raw ~/.cursor/projects transcripts during fast-index mode when searchDb already succeeded.
  if (!fastIndexed || scanMode === "full") {
    const json = readMetadata(store, [cli, ...roots.map((root) => path.join(root, "User", "sessions"))], (row, ctx) => {
      const nested = row.message?.content;
      return parseStructured(store, SOURCE, {
        ...row, kind: row.kind ?? (row.role === "user" ? "turn" : undefined),
        content: Array.isArray(nested) ? nested : row.content,
        text: typeof nested === "string" ? nested : undefined,
        session_id: row.session_id ?? row.sessionId, timestamp: row.timestamp ?? row.created_at,
      }, config, ctx);
    });
    if (json) healthy = true;
  }
  return healthy;
}
