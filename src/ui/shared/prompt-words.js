import { register, t } from "/assets/app-i18n.js";
import { timeText } from "/assets/clock-text.js";

register("webPrompt", {
  en: {
    until: "Until {0}",
    answered: "{0} answered at {1}.",
    settings: "A Fleet administrator can confirm this settings change in {0}.",
    settingsHint: "Confirm the change in chat.",
    unknown: "This card can’t be used here.",
    "wrong-place": "Use the card where it was posted.",
    busy: "AgEnD is still handling an earlier press.",
    "invalid-answer": "Choose one of the answers on this card.",
    "verified-admin": "This decision needs a verified Fleet administrator.",
    failed: "The answer could not be sent. Try again.",
  },
  "zh-TW": {
    until: "{0} 前可回覆",
    answered: "{0} 已於 {1} 回覆。",
    settings: "Fleet 管理員可以在 {0} 確認這項設定變更。",
    settingsHint: "請在聊天中確認變更。",
    unknown: "這張卡片無法在這裡使用。",
    "wrong-place": "請在原本張貼卡片的地方使用。",
    busy: "AgEnD 還在處理前一次的選擇。",
    "invalid-answer": "請選擇卡片上的其中一個選項。",
    "verified-admin": "這項決定須由已驗證身分的 Fleet 管理員處理。",
    failed: "無法送出回覆，請再試一次。",
  },
});

const reasons = new Set(["unknown", "wrong-place", "busy", "invalid-answer", "verified-admin", "failed"]);
export const promptRefusalText = (reason) => t("webPrompt." + (reasons.has(reason) ? reason : "failed"));
export const promptClock = at => timeText(at, { hour: "2-digit", minute: "2-digit" });
export const promptDecisionText = decision => t("webPrompt.answered", decision.actor, promptClock(decision.at));
