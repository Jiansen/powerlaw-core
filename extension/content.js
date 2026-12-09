(() => {
  const selectors = {
    "chatgpt.com": '[data-message-author-role="user"]',
    "claude.ai": '[data-testid="user-message"],[data-testid="human-message"]',
    "doubao.com": '[data-role="user"],[data-testid="user-message"],[data-testid="message-block-user"]',
    "www.doubao.com": '[data-role="user"],[data-testid="user-message"],[data-testid="message-block-user"]',
    "chat.deepseek.com": '[data-role="user"],[data-testid="user-message"],.ds-message--user,.fbb737a4',
    "kimi.moonshot.cn": '[data-role="user"],[data-testid="user-message"],.chat-content-item-user',
  };
  const selector = selectors[location.hostname];
  if (!selector) return;
  const attachments = '[data-attachment],[data-testid*="attachment"],[data-testid="uploaded-image"],a[download]';
  const sendControls = '[data-testid="send-button"],[data-testid="composer-send-button"],button[type="submit"]';
  const lifetime = 8 * 60 * 60 * 1000;
  let session = newSession();
  let route = location.pathname;
  let lastSubmission = -Infinity;
  let knownNodes = new WeakSet();
  let knownIds = new Set();
  let count = 0;
  let readyAt = performance.now() + 1500;

  function newSession() {
    return { token: crypto.randomUUID(), seq: 0, bound: false, born: Date.now() };
  }

  function visibleTurns() {
    return [...document.querySelectorAll(selector)].filter((node) => !node.parentElement?.closest(selector));
  }

  function identify(node) {
    return node.getAttribute("data-message-id") ?? node.closest("[data-message-id]")?.getAttribute("data-message-id");
  }

  function known(node) {
    const id = identify(node);
    return knownNodes.has(node) || Boolean(id && knownIds.has(id));
  }

  function remember(node) {
    knownNodes.add(node);
    const id = identify(node);
    if (id) knownIds.add(id);
  }

  function scan() {
    const nodes = visibleTurns();
    const recentSubmit = performance.now() - lastSubmission < 2500;
    const changed = location.pathname !== route;
    if (changed && !(recentSubmit && count <= 1)) {
      route = location.pathname;
      session = newSession();
      knownNodes = new WeakSet();
      knownIds = new Set();
      count = nodes.length;
      nodes.forEach(remember);
      readyAt = performance.now() + 1500;
      return;
    }
    route = location.pathname;
    const turn = nodes.at(-1);
    const isNew = turn && !known(turn) && (nodes.length > count || recentSubmit);
    nodes.forEach(remember);
    count = nodes.length;
    if (!isNew || !(recentSubmit || performance.now() >= readyAt)) return;
    if (Date.now() - session.born >= lifetime) session = newSession();
    lastSubmission = -Infinity;
    chrome.runtime.sendMessage({
      action: "local_turn",
      record: {
        session_token: session.token, turn_seq: ++session.seq,
        has_attachment: turn.matches(attachments) || Boolean(turn.querySelector(attachments)),
        practice_bound: session.bound,
      },
    }).catch(() => {});
  }

  const existing = visibleTurns();
  existing.forEach(remember);
  count = existing.length;
  new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener("click", (event) => {
    if (event.isTrusted && event.target instanceof Element && event.target.closest(sendControls)) lastSubmission = performance.now();
  }, true);
  document.addEventListener("submit", (event) => {
    if (event.isTrusted) lastSubmission = performance.now();
  }, true);
  chrome.runtime.onMessage.addListener((request, _sender, reply) => {
    if (!["practice_status", "practice_toggle"].includes(request?.action)) return;
    scan();
    if (Date.now() - session.born >= lifetime) session = newSession();
    if (request.action === "practice_toggle") session.bound = request.enabled === true;
    reply({ bound: session.bound, supported: true });
  });
})();
