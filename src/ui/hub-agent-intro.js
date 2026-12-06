import { register, t } from "/assets/app-i18n.js";

register("hubIntro", {
  en: { assistant: "Hub assistant. Answers from this room's chat." },
  "zh-TW": { assistant: "Hub 提供的助理，根據這個房間的對話回答。" },
});

export const hi = (key, ...args) => t(`hubIntro.${key}`, ...args);
