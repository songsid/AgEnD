import { getLocale } from "../locale.js";

export function occupiedMessage() {
  return getLocale() === "zh-TW"
    ? "個人助理收件匣已連結其他權杖。如要改用新權杖，請先到「設定 → 存取與安全 → 個人助理」撤銷舊權杖。"
    : "Another token is connected to the personal assistant inbox. To switch tokens, revoke the old token in Settings → Access & security → Personal assistant.";
}
