import { register, t } from "/assets/app-i18n.js";

register("hubClosedChat", {
  en: { removed: "The conversation was removed from your list. You can reopen it from New chat when you have access to the agent.", closed: "This conversation is closed.", remove: "Remove from list", show: "Show archived ({0})", hide: "Hide archived ({0})" },
  "zh-TW": { removed: "這段對話已從你的清單移除。只要仍有提問權限，就能從「新對話」重新開啟。", closed: "這段對話已關閉。", remove: "從清單移除", show: "顯示已封存（{0}）", hide: "隱藏已封存（{0}）" },
});
export const closedChatText = (key, ...args) => t(`hubClosedChat.${key}`, ...args);
