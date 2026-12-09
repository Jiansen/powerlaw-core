import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { localSnapshot } from "../src/snapshot.mjs";

const cli = fileURLToPath(new URL("../bin/powerlaw.mjs", import.meta.url));

export function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "powerlaw-fixture-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return {
    home,
    file(relative) { return path.join(home, relative); },
    write(relative, value) {
      const file = path.join(home, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, value);
      return file;
    },
    lines(relative, rows) {
      return this.write(relative, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
    },
    scan(options = {}) {
      return localSnapshot({ home, timezone: "UTC", now: "2026-12-10T12:00:00Z", ...options });
    },
    cli(args, options = {}) {
      return spawnSync(process.execPath, [cli, ...args], {
        encoding: "utf8", cwd: home, ...options, env: { ...process.env, POWERLAW_HOME: home, TZ: "UTC" },
      });
    },
  };
}

export const at = (day, time = "10:00") => `2026-12-${String(day).padStart(2, "0")}T${time}:00.000Z`;

export function browserTurn(turn_seq, timestamp, flags = {}) {
  return { domain_enum: "chatgpt", session_token: "practice-token", turn_seq, timestamp,
    has_attachment: false, practice_bound: false, ...flags };
}
