const practice = document.getElementById("practice");
const session = document.getElementById("session");
const connection = document.getElementById("connection");

async function openPopup() {
  chrome.runtime.sendMessage({ action: "bridge_check" }).then(({ connected }) => {
    connection.textContent = connected ? "本地桥接已连接。发送一轮后运行 powerlaw probe。"
      : "本地桥接未连接。请先安装 Powerlaw 消息主机。";
  }).catch(() => { connection.textContent = "本地桥接状态未知。"; });
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try {
    const current = await chrome.tabs.sendMessage(tab.id, { action: "practice_status" });
    practice.disabled = !current.supported;
    practice.checked = current.bound;
    session.textContent = current.bound ? "当前会话已绑定" : "开启后，后续新轮次可用于练习核验";
    practice.addEventListener("change", async () => {
      try {
        const result = await chrome.tabs.sendMessage(tab.id, { action: "practice_toggle", enabled: practice.checked });
        practice.checked = result.bound;
        session.textContent = result.bound ? "当前会话已绑定" : "已解除当前会话绑定";
      } catch {
        practice.disabled = true;
        session.textContent = "会话已切换，请重新打开此面板。";
      }
    });
  } catch {
    session.textContent = "打开受支持的聊天会话后再绑定。";
  }
}

openPopup().catch(() => { session.textContent = "当前会话不可用。"; });
