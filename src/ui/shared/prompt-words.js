import { lang, register, t } from "/assets/app-i18n.js";
import { timeText } from "/assets/clock-text.js";

register("webPrompt", {
  en: {
    until: "Until {0}",
    answered: "{0} answered at {1}.",
    chose: "You chose “{0}”.",
    attempted: "{0} tried to answer at {1}. It didn't go through.",
    continued: "{0} continued at {1}.",
    stale: "This prompt has already been answered or changed.",
    stopped: "The answer could not be completed. Check the agent’s terminal.",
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
    chose: "你選擇了「{0}」。",
    attempted: "{0} 已於 {1} 嘗試回覆，但沒有成功。",
    continued: "{0} 已於 {1} 繼續操作。",
    stale: "這個提示已有人回覆，或內容已變更。",
    stopped: "無法完成回覆，請查看 Agent 的終端機。",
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
// M-5888: this page's presses still waiting for their answer, by the prompt's nonce. Only that answer says whether this press is the one
// that won, so a result the live stream brings first is held until then.
const presses = new Map();
const pickWords = (label) => label.replace(/^\d{1,2}\.\s+/, "").replace(/\s*(?:★|\(recommended\)|（建議）)$/, "");
function promptResultToast({ result, decision, partialText }, chose) {
  if (!decision?.actor || !Number.isFinite(decision.at)) return null;
  const at = promptClock(decision.at);
  if (result === "answered" && chose) return { text: t("webPrompt.chose", pickWords(chose)), ok: true };
  if (result === "answered" || result === "continued") {
    return { text: t("webPrompt." + result, decision.actor, at), ok: true };
  }
  if (result === "partial") {
    const outcome = partialText?.[lang()];
    return typeof outcome === "string" ? { text: outcome + " " + t("webPrompt.continued", decision.actor, at), ok: false } : null;
  }
  if (result !== "refused" && result !== "stale" && result !== "stopped") return null;
  const outcome = result === "refused" ? promptRefusalText("failed") : t("webPrompt." + result);
  return { text: outcome + " " + t("webPrompt.attempted", decision.actor, at), ok: false };
}

const shownResults = new Set();
/** `chose`: the label of this page's press, only when its own request was answered as the one that won. */
export function showPromptResult(completion, notify, chose) {
  if (!completion || typeof completion.nonce !== "string") return false;
  const shown = promptResultToast(completion, chose);
  if (!shown) return false;
  if (shownResults.has(completion.nonce)) return true;
  const press = presses.get(completion.nonce);
  if (press) { press.held = [completion, notify]; return true; }
  shownResults.add(completion.nonce);
  if (shownResults.size > 1024) shownResults.delete(shownResults.values().next().value);
  notify(shown.text, shown.ok);
  return true;
}
/** A button of prompt `nonce` is being sent from here: call what this returns once, with its answer in (`chose`, as above; none for a
 *  press that lost or failed). On the function: a tab open across an update has the older module. */
showPromptResult.press = (nonce) => {
  const press = { held: null };
  presses.set(nonce, press);
  return (chose) => {
    if (presses.get(nonce) !== press) return;
    presses.delete(nonce);
    if (press.held) showPromptResult(...press.held, chose);
  };
};
