import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { appendBrowserRecord } from "./adapters/browser-bridge.mjs";
import { powerlawHome, writeJson } from "./watermark.mjs";

const HOST = "app.powerlaw.bridge";
const directories = {
  darwin: {
    chrome: ["Library", "Application Support", "Google", "Chrome"],
    chromium: ["Library", "Application Support", "Chromium"],
    edge: ["Library", "Application Support", "Microsoft Edge"],
  },
  linux: {
    chrome: [".config", "google-chrome"], chromium: [".config", "chromium"], edge: [".config", "microsoft-edge"],
  },
};
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";

export function installBridge({
  extensionId, browser, cli, home = powerlawHome(), userHome = process.env.POWERLAW_HOME ? path.join(home, "sources") : os.homedir(), platform = process.platform,
}) {
  const location = directories[platform]?.[browser];
  if (!location || !/^[a-p]{32}$/.test(extensionId)) return false;
  const stateDir = path.join(home, "state");
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const wrapper = path.join(stateDir, "native-bridge.sh");
  fs.writeFileSync(wrapper, "#!/bin/sh\nexport POWERLAW_HOME=" + quote(home) + "\nexec " +
    [process.execPath, path.resolve(cli), "bridge", "--native"].map(quote).join(" ") + "\n", { mode: 0o700 });
  fs.chmodSync(wrapper, 0o700);
  writeJson(path.join(userHome, ...location, "NativeMessagingHosts", HOST + ".json"), {
    name: HOST, description: "Powerlaw local metadata bridge", path: wrapper, type: "stdio",
    allowed_origins: [`chrome-extension://${extensionId}/`],
  });
  return true;
}

export async function serveBridge(input = process.stdin, output = process.stdout, home = powerlawHome()) {
  const little = os.endianness() === "LE";
  let pending = Buffer.alloc(0);
  for await (const data of input) {
    pending = Buffer.concat([pending, data]);
    while (pending.length >= 4) {
      const size = little ? pending.readUInt32LE(0) : pending.readUInt32BE(0);
      if (!size || size > 8192) return;
      if (pending.length < size + 4) break;
      let ok = false;
      try {
        ok = appendBrowserRecord(home, JSON.parse(pending.subarray(4, 4 + size).toString("utf8")));
      } catch {
        // Reply with the acknowledgement shape even if local storage is unavailable.
      }
      const payload = Buffer.from(JSON.stringify({ ok }));
      const header = Buffer.alloc(4);
      if (little) header.writeUInt32LE(payload.length);
      else header.writeUInt32BE(payload.length);
      output.write(Buffer.concat([header, payload]));
      pending = pending.subarray(4 + size);
    }
  }
}
