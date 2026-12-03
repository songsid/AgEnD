const zh = /^zh/i.test(navigator.language || "");
document.documentElement.lang = zh ? "zh-Hant" : "en";
document.title = document.querySelector("#heading").textContent = zh ? "Hub 電子郵件通知" : "Hub email notifications";
document.querySelector("#open-hub").textContent = zh ? "開啟 Hub" : "Open Hub";
const status = document.querySelector("#status");
const stop = document.querySelector("#stop-email");
const token = location.hash.slice(1) || new URLSearchParams(location.search).get("list");
history.replaceState(null, "", location.pathname);
const invalidLink = zh ? "無法使用這個連結。請在 Hub 的電子郵件通知設定中關閉。" : "This link didn't work. You can turn off emails in your Hub notification settings.";

if (token && /^[\w-]{40,512}$/.test(token)) {
  stop.textContent = zh ? "停止這類通知" : "Stop these emails";
  stop.hidden = false;
  stop.addEventListener("click", async event => {
    if (!event.isTrusted || stop.disabled) return;
    stop.disabled = true;
    try {
      const response = await fetch("/hub/v1/email/unsubscribe", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }),
      });
      if (!response.ok) throw new Error();
      status.textContent = zh ? "已關閉這類電子郵件通知。" : "These email notifications are off.";
      stop.hidden = true;
    } catch {
      status.textContent = invalidLink;
      stop.disabled = false;
    }
  });
} else {
  status.textContent = invalidLink;
}
