const FACE = {
  "平静": "assets/calm.jpg",
  "思考": "assets/think.jpg",
  "说话": "assets/speak.jpg",
  "做梦": "assets/dream.jpg",
};

const PAGE = 20;

const avatar = document.getElementById("avatar");
const statusEl = document.getElementById("status");
const logEl = document.getElementById("log");
const errorEl = document.getElementById("error");
const form = document.getElementById("composer");
const input = document.getElementById("input");
const sendBtn = form.querySelector(".send");
const chatView = document.getElementById("chat");
const settingsView = document.getElementById("settings");

let messages = [];
let shown = PAGE;
let live = null;
let holding = false;
let quietUntil = 0;

function setFace(state) {
  const src = FACE[state];
  if (!src) return;
  avatar.src = src;
  statusEl.textContent = state;
}

function showError(text) {
  errorEl.textContent = text || "";
}

function visibleMessages() {
  return messages.slice(Math.max(0, messages.length - shown));
}

function messageNode(msg) {
  const row = document.createElement("article");
  row.className = "msg " + msg.role;
  const who = document.createElement("p");
  who.className = "who";
  who.textContent = msg.role === "user" ? "你" : "Aris";
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  renderMarkdown(bubble, msg.content || "");
  row.append(who, bubble);
  return { row, bubble };
}

function renderLog(anchor) {
  const prevHeight = logEl.scrollHeight;
  const prevTop = logEl.scrollTop;
  logEl.replaceChildren();
  let liveBubble = null;
  for (const msg of visibleMessages()) {
    const built = messageNode(msg);
    logEl.appendChild(built.row);
    if (live && live.msg === msg) liveBubble = built.bubble;
  }
  if (live) live.bubble = liveBubble;
  if (anchor === "preserve") logEl.scrollTop = logEl.scrollHeight - prevHeight + prevTop;
  else logEl.scrollTop = logEl.scrollHeight;
}

function loadOlder() {
  if (holding || Date.now() < quietUntil) return;
  if (shown >= messages.length || logEl.scrollTop > 32) return;
  shown = Math.min(messages.length, shown + PAGE);
  holding = true;
  renderLog("preserve");
  holding = false;
  quietUntil = Date.now() + 150;
}

logEl.addEventListener("scroll", loadOlder);

async function loadHistory() {
  const res = await fetch("/api/history");
  const data = await res.json();
  messages = data.messages || [];
  shown = PAGE;
  if (data.state) setFace(data.state);
  renderLog("bottom");
}

async function loadSettings() {
  const res = await fetch("/api/settings");
  const data = await res.json();
  const id = data.identity || {};
  document.getElementById("id-name").textContent = id.name || "";
  document.getElementById("id-birthday").textContent = id.birthday || "";
  document.getElementById("id-sign").textContent = id.sign || "";
  document.getElementById("id-mbti").textContent = id.mbti || "";
  document.getElementById("base-url").value = data.base_url || "";
  document.getElementById("tool-rounds").value = data.tool_rounds || 50;
  document.getElementById("api-key").value = "";
  const hint = document.getElementById("key-hint");
  hint.textContent = data.configured
    ? "已经配置过。填写会换成新的。模型 " + (data.model || "deepseek-chat") + "。Key 不进仓库，也不进导出。"
    : "模型 " + (data.model || "deepseek-chat") + "。Key 不进仓库，也不进导出。";
}

function openSettings() {
  chatView.hidden = true;
  settingsView.hidden = false;
  document.getElementById("save-note").textContent = "";
  loadSettings().catch(() => {
    document.getElementById("save-note").textContent = "设置没能打开";
  });
}

function closeSettings() {
  settingsView.hidden = true;
  chatView.hidden = false;
  input.focus();
}

document.getElementById("open-settings").addEventListener("click", openSettings);
document.getElementById("back").addEventListener("click", closeSettings);

document.getElementById("save").addEventListener("click", async () => {
  const note = document.getElementById("save-note");
  note.textContent = "";
  const body = {
    api_key: document.getElementById("api-key").value,
    base_url: document.getElementById("base-url").value,
    tool_rounds: document.getElementById("tool-rounds").value,
  };
  try {
    const res = await fetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      note.textContent = data.message || "没能保存";
      return;
    }
    document.getElementById("api-key").value = "";
    note.textContent = data.configured ? "已留在这台电脑上" : "还没有 Key";
    await loadSettings();
    if (data.configured) note.textContent = "已留在这台电脑上";
  } catch {
    note.textContent = "没能保存";
  }
});

async function readSSE(res, onEvent) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      let event = "message";
      const dataLines = [];
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }
      if (!dataLines.length) continue;
      onEvent(event, JSON.parse(dataLines.join("")));
    }
  }
}

function setBusy(busy) {
  sendBtn.disabled = busy;
  input.disabled = busy;
}

form.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const text = input.value.trim();
  if (!text) return;
  showError("");
  input.value = "";
  shown = PAGE;
  const userMsg = { role: "user", content: text };
  messages.push(userMsg);
  renderLog("bottom");
  setBusy(true);
  setFace("思考");
  live = null;
  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    const type = res.headers.get("content-type") || "";
    if (!res.ok || !type.includes("text/event-stream")) {
      const data = await res.json().catch(() => ({}));
      messages.pop();
      renderLog("bottom");
      input.value = text;
      showError(data.message || "没能说完");
      setFace("平静");
      return;
    }
    await readSSE(res, (event, data) => {
      if (event === "state" && data.state) setFace(data.state);
      if (event === "delta" && data.text) {
        if (!live) {
          const msg = { role: "assistant", content: "" };
          messages.push(msg);
          const built = messageNode(msg);
          logEl.appendChild(built.row);
          live = { msg, bubble: built.bubble };
        }
        live.msg.content += data.text;
        if (live.bubble) renderMarkdown(live.bubble, live.msg.content);
        logEl.scrollTop = logEl.scrollHeight;
      }
      if (event === "error") showError(data.message || "没能说完");
    });
  } catch {
    if (!live) {
      messages.pop();
      renderLog("bottom");
      input.value = text;
    }
    showError("网络连不上");
    setFace("平静");
  } finally {
    live = null;
    setBusy(false);
    input.focus();
  }
});

loadHistory().catch(() => showError("对话没能加载"));
