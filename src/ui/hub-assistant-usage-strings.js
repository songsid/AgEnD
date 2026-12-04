// M-3957: the room assistant's Usage card, words added after hub-assistant-admin-strings.js shipped. A module of its own, so
// a tab holding an older dictionary still has every word (upgrade skew); the card imports it next to the shared one.
import { register, t } from "/assets/app-i18n.js";
register("hubAssistantUsage", {
  en: { off: "The room assistant is off and has not answered in the last 7 days." },
  "zh-TW": { off: "房間助理沒有開啟，近 7 天也沒有回答。" },
});
export const hu = (key, ...args) => t(`hubAssistantUsage.${key}`, ...args);
