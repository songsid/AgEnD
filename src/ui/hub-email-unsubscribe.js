const zh = /^zh/i.test(navigator.language || "");
document.documentElement.lang = zh ? "zh-Hant" : "en";
const status = document.querySelector("#status");
const token = location.hash.slice(1);
history.replaceState(null, "", location.pathname);
try {
  const response = await fetch("/hub/v1/email/unsubscribe", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }),
  });
  if (!response.ok) throw new Error();
  status.textContent = zh ? "已關閉這類電子郵件通知。" : "These email notifications are off.";
} catch {
  status.textContent = zh ? "無法使用這個連結。請在 Hub 的電子郵件通知設定中關閉。" : "This link didn't work. You can turn off emails in your Hub notification settings.";
}
