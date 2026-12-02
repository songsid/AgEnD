import { register, t } from "/assets/app-i18n.js";

register("hubClosedChat", {
  en: { closed: "This conversation is closed.", remove: "Remove from list", show: "Show archived ({0})", hide: "Hide archived ({0})" },
  "zh-TW": { closed: "這段對話已關閉。", remove: "從清單移除", show: "顯示已封存（{0}）", hide: "隱藏已封存（{0}）" },
});
export const closedChatText = (key, ...args) => t(`hubClosedChat.${key}`, ...args);
