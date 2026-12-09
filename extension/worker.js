const HOST = "app.powerlaw.bridge";
const ALARM = "powerlaw-local-heartbeat";
const DOMAINS = new Map([
  ["chatgpt.com", "chatgpt"], ["claude.ai", "claude"], ["www.doubao.com", "doubao"], ["doubao.com", "doubao"],
  ["chat.deepseek.com", "deepseek"], ["kimi.moonshot.cn", "kimi"],
]);
const MAX_PENDING = 500;
let next = Promise.resolve();

function enqueue(job) {
  next = next.then(job, job).catch(() => false);
  return next;
}

async function deliver(metadata) {
  try {
    return (await chrome.runtime.sendNativeMessage(HOST, metadata))?.ok === true;
  } catch {
    return false;
  }
}

async function flush(record) {
  const { pendingTurns = [] } = await chrome.storage.local.get("pendingTurns");
  const pending = record ? [...pendingTurns, record].slice(-MAX_PENDING) : pendingTurns;
  if (record) await chrome.storage.local.set({ pendingTurns: pending });
  // Send current health first so a large backlog does not mask a successful connection.
  const connected = await deliver({ type: "heartbeat", timestamp: new Date().toISOString() });
  let delivered = 0;
  if (connected) {
    for (const turn of pending) {
      if (!await deliver(turn)) break;
      delivered++;
      if (delivered >= 50) break;
    }
  }
  await chrome.storage.local.set({ pendingTurns: pending.slice(delivered), bridgeConnected: connected });
  return connected;
}

function arm() {
  chrome.alarms.create(ALARM, { periodInMinutes: 30 });
  return enqueue(() => flush());
}

chrome.runtime.onInstalled.addListener(arm);
chrome.runtime.onStartup.addListener(arm);
chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === ALARM) enqueue(() => flush()); });
chrome.runtime.onMessage.addListener((request, sender, reply) => {
  if (request?.action === "bridge_check" && sender.url === chrome.runtime.getURL("popup.html")) {
    enqueue(() => flush()).then((connected) => reply({ connected }));
    return true;
  }
  if (request?.action !== "local_turn" || !sender.tab || sender.frameId !== 0) return false;
  const domain = DOMAINS.get(new URL(sender.url).hostname);
  const record = request.record;
  if (!domain || !record || typeof record.session_token !== "string" ||
      !/^[-_a-zA-Z0-9]{8,128}$/.test(record.session_token) || !Number.isSafeInteger(record.turn_seq) ||
      record.turn_seq < 1 || typeof record.has_attachment !== "boolean" || typeof record.practice_bound !== "boolean") return false;
  const metadata = {
    domain_enum: domain, session_token: record.session_token, turn_seq: record.turn_seq,
    has_attachment: record.has_attachment, practice_bound: record.practice_bound, timestamp: new Date().toISOString(),
  };
  enqueue(() => flush(metadata)).then((connected) => reply({ connected }));
  return true;
});
