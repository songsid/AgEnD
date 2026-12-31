// #6243: over a public link the person is away from the AgEnD computer, so a card written for that computer's own page
// ("Set up on this computer") names it instead. One place for every card there; on the computer and its network no word changes.
// A module of its own: a page still holding older modules keeps working.
import { register, t } from "/assets/app-i18n.js";
import { linkKind } from "./settings-link-gate.js";

register("linkWords", {
  en: {
    hint: "Run a team Hub on the AgEnD computer. Your directory checks sign-ins; the administrator you choose claims administration when they first sign in.",
    besideFleet: "Your Fleet already runs on the AgEnD computer. The Hub runs beside it, and your Fleet's settings stay as they are.",
  },
  "zh-TW": {
    hint: "在 AgEnD 電腦執行團隊 Hub。目錄會驗證登入。你指定的管理員第一次登入時，才會取得管理權限。",
    besideFleet: "你的 Fleet 已經在 AgEnD 電腦上執行。Hub 會和它一起執行，Fleet 的設定維持不變。",
  },
});
/** Texts of the setup card whose sentence changes with the name: their own words here. */
const OWN = { "hubSetup.hint": "linkWords.hint", "hubSetup.besideFleet": "linkWords.besideFleet" };
/**
 * `t(key, ...values)` as this page should say it: over a link, "this computer" is the AgEnD computer. Only the page's own words
 * change, and the values go in after that: a Fleet somebody named "This computer" keeps its name.
 */
export function atAgendComputer(key, ...values) {
  if (linkKind() === "") return t(key, ...values);
  const text = Object.hasOwn(OWN, key) ? t(OWN[key]) : t(key).replace(/\bThis computer\b/g, "The AgEnD computer").replace(/\bthis computer\b/g, "the AgEnD computer")
    .replace(/(\p{Script=Han})這台電腦/gu, "$1 AgEnD 電腦").replace(/這台電腦/g, "AgEnD 電腦");
  return text.replace(/\{(\d+)\}/g, (place, i) => Number(i) < values.length ? String(values[i]) : place);
}
