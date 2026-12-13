import readline from "node:readline";
import { checkScanOptions, localSnapshot } from "./snapshot.mjs";
import { version } from "./version.mjs";

const PROTOCOL = "2025-11-25";
const SUPPORTED = new Set(["2024-11-05", "2025-03-26", "2025-06-18", PROTOCOL]);
const emptySchema = { type: "object", properties: {}, additionalProperties: false };
const definitions = [
  ["get_snapshot", "Read the local Layer 0 snapshot.", { ...emptySchema, properties: {
    window_days: { type: "integer", minimum: 1, maximum: 365 },
    scope: { type: "string", enum: ["all", "work", "personal"] },
  } }, (result) => result.snapshot],
  ["get_mission_state", "Read the current Move progress.", emptySchema, (result) => result.snapshot.mission_state],
  ["list_playbook", "Read graduated Moves and their bundled starters.", emptySchema, (result) => result.playbook],
  ["list_tuneup_candidates", "Read the local Tune-up candidates.", emptySchema, (result) => result.candidates],
  ["get_personal_records", "Read personal records derived from local evidence.", emptySchema, (result) => result.snapshot.personal_records],
];
const handlers = new Map(definitions.map(([name, , schema, read]) => [name, { schema, read }]));
const mcpTools = definitions.map(([name, description, inputSchema]) => ({
  name, description, inputSchema, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
}));

const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const error = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
const result = (id, value) => ({ jsonrpc: "2.0", id, result: value });

export function mcpResponse(request, read = localSnapshot) {
  const id = request?.id;
  if (!plain(request) || request.jsonrpc !== "2.0" || typeof request.method !== "string" ||
      id !== undefined && typeof id !== "string" && !Number.isFinite(id)) {
    return error(null, -32600, "Invalid Request");
  }
  if (!Object.hasOwn(request, "id")) return null;
  const params = request.params ?? {};
  if (!plain(params)) return error(id, -32602, "Invalid params");
  if (request.method === "initialize") {
    if (typeof params.protocolVersion !== "string" || !plain(params.capabilities) || !plain(params.clientInfo)) {
      return error(id, -32602, "Invalid initialize parameters");
    }
    return result(id, {
      protocolVersion: SUPPORTED.has(params.protocolVersion) ? params.protocolVersion : PROTOCOL,
      capabilities: { tools: {} }, serverInfo: { name: "powerlaw", version },
    });
  }
  if (request.method === "ping") return result(id, {});
  if (request.method === "tools/list") return result(id, { tools: mcpTools });
  if (request.method !== "tools/call") return error(id, -32601, "Method not found");

  const handler = handlers.get(params.name);
  const args = params.arguments ?? {};
  if (!handler || !plain(args) || Object.keys(args).some((key) => !Object.hasOwn(handler.schema.properties, key))) {
    return error(id, -32602, "Invalid tool or tool arguments");
  }
  const windowDays = Object.hasOwn(args, "window_days") ? args.window_days : 14;
  const scope = Object.hasOwn(args, "scope") ? args.scope : "all";
  if (!checkScanOptions(windowDays, scope)) return error(id, -32602, "Invalid snapshot window or scope");
  try {
    const value = handler.read(read({ windowDays, scope, persist: false }));
    return result(id, { content: [{ type: "text", text: JSON.stringify(value) }] });
  } catch {
    return result(id, { isError: true, content: [{ type: "text", text: "Unable to read local Powerlaw data." }] });
  }
}

export async function serveMcp(input = process.stdin, output = process.stdout) {
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let response;
    try {
      response = mcpResponse(JSON.parse(line));
    } catch {
      response = error(null, -32700, "Parse error");
    }
    if (response) output.write(JSON.stringify(response) + "\n");
  }
}
