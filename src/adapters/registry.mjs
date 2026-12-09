import path from "node:path";
import { collectCodex } from "./codex.mjs";
import { collectAntigravity } from "./antigravity.mjs";
import { collectCursor } from "./cursor.mjs";
import { collectClaudeCode } from "./claude-code.mjs";
import { collectDesktopAssistants } from "./desktop-assistants.mjs";
import { collectBrowser } from "./browser-bridge.mjs";
import { fileStamp } from "./sqlite-readonly.mjs";
import { appRoots } from "./common.mjs";

/**
 * Lightweight Plugin-First Collector Registry (ADR-001).
 * Every plugin registers cleanly and returns a reversible dispose() function.
 */
export function createCollectorRegistry() {
  const plugins = new Map();

  function register(plugin) {
    if (!plugin || typeof plugin.id !== "string" || typeof plugin.collect !== "function") {
      throw new TypeError("Collector plugin requires an id and collect(store, ctx) function.");
    }
    if (plugins.has(plugin.id)) {
      throw new Error(`Collector plugin already registered: ${plugin.id}`);
    }
    plugins.set(plugin.id, plugin);
    return () => {
      if (plugins.get(plugin.id) === plugin) plugins.delete(plugin.id);
    };
  }

  function list() {
    return [...plugins.values()].map(({ id, label, kind, sources }) => ({
      id,
      label: label ?? id,
      kind: kind ?? "local_cli",
      sources: sources ?? [id],
    }));
  }

  function collectAll(store, options) {
    const healthy = {};
    let browser = { healthy: false, lastSeen: null, probeId: null };
    for (const plugin of plugins.values()) {
      const result = plugin.collect(store, options);
      if (plugin.id === "browser_web_ai" && result && typeof result === "object") {
        browser = result;
        healthy[plugin.id] = Boolean(result.healthy);
      } else if (result && typeof result === "object") {
        Object.assign(healthy, result);
      } else {
        healthy[plugin.id] = Boolean(result);
      }
    }
    return { healthy, browser };
  }

  return { register, list, collectAll };
}

export const defaultCollectorRegistry = createCollectorRegistry();

defaultCollectorRegistry.register({
  id: "codex",
  label: "Codex",
  kind: "local_cli",
  sources: ["codex"],
  detectInstalled: ({ sourceHome }) => Boolean(
    fileStamp(path.join(sourceHome, ".codex", "state_5.sqlite")) ||
    fileStamp(path.join(sourceHome, ".codex", "session_index.jsonl")),
  ),
  collect: collectCodex,
});

defaultCollectorRegistry.register({
  id: "antigravity",
  label: "Antigravity",
  kind: "desktop_agent",
  sources: ["antigravity"],
  detectInstalled: ({ sourceHome }) => Boolean(
    fileStamp(path.join(sourceHome, ".gemini", "antigravity", "conversation_summaries.db")),
  ),
  collect: collectAntigravity,
});

defaultCollectorRegistry.register({
  id: "cursor",
  label: "Cursor",
  kind: "desktop_agent",
  sources: ["cursor"],
  detectInstalled: ({ sourceHome }) => appRoots(sourceHome, "Cursor").some((root) =>
    Boolean(fileStamp(path.join(root, "User", "globalStorage", "conversation-search.db")) ||
      fileStamp(path.join(root, "User", "globalStorage", "state.vscdb"))),
  ),
  collect: collectCursor,
});

defaultCollectorRegistry.register({
  id: "claude_code",
  label: "Claude Code",
  kind: "local_cli",
  sources: ["claude_code"],
  detectInstalled: ({ sourceHome }) => Boolean(fileStamp(path.join(sourceHome, ".claude", "settings.json"))),
  collect: collectClaudeCode,
});

defaultCollectorRegistry.register({
  id: "desktop_assistants",
  label: "Desktop Assistants",
  kind: "desktop_agent",
  sources: ["workbuddy", "doubao", "claude_desktop"],
  detectInstalled: () => false,
  collect: collectDesktopAssistants,
});

defaultCollectorRegistry.register({
  id: "browser_web_ai",
  label: "Browser Web AI",
  kind: "browser_extension",
  sources: ["browser_web_ai"],
  detectInstalled: () => false,
  collect: collectBrowser,
});
