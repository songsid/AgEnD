import { register, t } from "/assets/app-i18n.js";

register("hubClosedChat", {
  en: { closed: "This conversation is closed.", remove: "Remove from list" },
  "zh-TW": { closed: "這段對話已關閉。", remove: "從清單移除" },
});
export const closedChatText = key => t(`hubClosedChat.${key}`);
