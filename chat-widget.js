document.addEventListener("DOMContentLoaded", () => {
  const WORKER_URL = ["https://safaviyye-guide", "evaskyletova", "workers", "dev"].join(".");
  const STORAGE_KEY = "safaviyye_chat_history";
  let chatHistory = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || "[]");

  document.body.insertAdjacentHTML("beforeend", `
    <div id="ai-chat-widget" style="position:fixed;bottom:20px;right:20px;z-index:9999;font-family:inherit;">
      <button id="ai-chat-toggle" style="background:#1c1917;color:#e5c158;border:1px solid #8a6d2f;border-radius:50px;padding:12px 20px;cursor:pointer;box-shadow:0 4px 12px rgba(0,0,0,0.4);font-size:15px;">✦ Проводник двора</button>
      <div id="ai-chat-box" style="display:none;width:330px;height:440px;background:#181512;color:#f5f5f4;border:1px solid #8a6d2f;border-radius:12px;box-shadow:0 8px 24px rgba(0,0,0,0.6);flex-direction:column;overflow:hidden;margin-bottom:10px;">
        <div style="background:#26211c;color:#e5c158;padding:12px 15px;font-weight:bold;display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #443828;">
          <span>✦ Придворный писец</span>
          <div style="display:flex;gap:12px;align-items:center;">
            <span id="ai-chat-clear" title="Очистить историю" style="cursor:pointer;font-size:13px;opacity:0.8;">🗑️</span>
            <span id="ai-chat-close" style="cursor:pointer;">✕</span>
          </div>
        </div>
        <div id="ai-chat-messages" style="flex:1;padding:12px;overflow-y:auto;font-size:14px;line-height:1.45;display:flex;flex-direction:column;gap:8px;">
          <div style="background:#29241e;padding:9px 12px;border-radius:10px;align-self:flex-start;border:1px solid #3a3126;">Салам, достойный путник! Я подскажу, в каком свитке найти нужные сведения, поведаю об устройстве Персии или помогу выбрать путь при дворе. О чём желаешь узнать?</div>
        </div>
        <form id="ai-chat-form" style="display:flex;border-top:1px solid #443828;background:#1c1917;">
          <input id="ai-chat-input" type="text" placeholder="Задайте вопрос..." required style="flex:1;background:transparent;color:#f5f5f4;border:none;padding:10px;outline:none;font-size:14px;" />
          <button type="submit" style="background:#8a6d2f;color:#fff;border:none;padding:0 15px;cursor:pointer;">➤</button>
        </form>
      </div>
    </div>
  `);

  const toggleBtn = document.getElementById("ai-chat-toggle");
  const closeBtn = document.getElementById("ai-chat-close");
  const clearBtn = document.getElementById("ai-chat-clear");
  const chatBox = document.getElementById("ai-chat-box");
  const form = document.getElementById("ai-chat-form");
  const input = document.getElementById("ai-chat-input");
  const messages = document.getElementById("ai-chat-messages");

  const formatText = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" style="color:#e5c158;text-decoration:underline;">$1</a>').replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>").replace(/\n/g, "<br>");

  function addMessage(text, isUser) {
    const div = document.createElement("div");
    if (isUser) div.textContent = text; else div.innerHTML = formatText(text);
    div.style.cssText = `padding:9px 12px;border-radius:10px;max-width:85%;word-wrap:break-word;${isUser ? "background:#8a6d2f;color:#fff;align-self:flex-end;" : "background:#29241e;color:#f5f5f4;align-self:flex-start;border:1px solid #3a3126;"}`;
    messages.appendChild(div);
    messages.scrollTop = messages.scrollHeight;
    return div;
  }

  chatHistory.forEach((msg) => {
    const text = msg.parts && msg.parts[0] && msg.parts[0].text;
    if (text) addMessage(text, msg.role === "user");
  });

  if (sessionStorage.getItem("safaviyye_chat_open") === "1") {
    chatBox.style.display = "flex";
    toggleBtn.style.display = "none";
  }

  toggleBtn.onclick = () => {
    chatBox.style.display = "flex";
    toggleBtn.style.display = "none";
    sessionStorage.setItem("safaviyye_chat_open", "1");
  };

  closeBtn.onclick = () => {
    chatBox.style.display = "none";
    toggleBtn.style.display = "block";
    sessionStorage.setItem("safaviyye_chat_open", "0");
  };

  clearBtn.onclick = () => {
    chatHistory = [];
    sessionStorage.removeItem(STORAGE_KEY);
    messages.innerHTML = `<div style="background:#29241e;padding:9px 12px;border-radius:10px;align-self:flex-start;border:1px solid #3a3126;">Свитки очищены, достойный гость. О чём желаешь узнать?</div>`;
  };

  async function askWorker(payload) {
    const res = await fetch(WORKER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    return await res.json();
  }

  form.onsubmit = async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;

    addMessage(text, true);
    chatHistory.push({ role: "user", parts: [{ text }] });
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(chatHistory.slice(-12)));
    input.value = "";
    const loadingMsg = addMessage("Перебираю свитки дивана...", false);

    try {
      let data;
      try {
        data = await askWorker({ history: chatHistory.slice(-4) });
      } catch {
        // Автоматическая повторная попытка при случайном мигании сети
        await new Promise((r) => setTimeout(r, 1200));
        data = await askWorker({ history: chatHistory.slice(-4) });
      }

      loadingMsg.innerHTML = formatText(data.reply);
      chatHistory.push({ role: "model", parts: [{ text: data.reply }] });
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(chatHistory.slice(-12)));
    } catch {
      loadingMsg.innerHTML = 'Ветер унёс мои свитки, и я не смог разобрать твоих слов, достойный путник. Попробуй спросить ещё раз или загляни в <a href="/ankets.html" style="color:#e5c158;text-decoration:underline;">Реестр анкет</a>.';
    }
  };
});
