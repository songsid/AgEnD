// #3731: shared ACP mode strings and unverified-version tooltip helper under /assets/ so both public shell modules
// (instance-nav.js, instance-switch.js, panel-view.js) and session-gated panels (adapter-mode.js, fleet-org.js) share
// one dictionary and never show raw keys on stale tabs (brand-new module, safe across upgrades).
import { register, t } from "./app-i18n.js";

register("acpMode", {
  en: {
    badge: "ACP",
    badgeTitle: "Runs over ACP: no terminal. Live thinking and permission requests show in chat and the Log.",
    badgeUnverified: "ACP · unverified",
    badgeUnverifiedTitle: "{cli} (version: {version}) isn't verified for: {what}. AgEnD handles these cautiously for now.",
    unverifiedNoVersion: "unknown",
    listSep: ", ",
    gate_ownTool: "recognizing AgEnD tools",
    gate_interject: "interjecting",
    gate_cancelAfterLoad: "stopping a resumed conversation",
    gate_asksPermission: "asking for permission",
    tooltipMode: "Mode: {value}",
    modeAcpTooltip: "ACP (no terminal)",
    noPaneTitle: "No terminal: this agent runs over ACP.",
    noPaneBody: "This agent runs over ACP, so it has no terminal to show. Its thinking, tool progress and permission requests are in Chat and the Log.",
    noPaneChat: "Open Chat",
    noPaneLog: "Open the Log",
    noPaneLogOff: "Turn on the Log",
  },
  "zh-TW": {
    badge: "ACP",
    badgeTitle: "以 ACP 執行：沒有終端機。即時思考與權限要求顯示在聊天與「紀錄」。",
    badgeUnverified: "ACP · 未驗證",
    badgeUnverifiedTitle: "{cli}（版本：{version}）尚未驗證：{what}。AgEnD 暫時以保守方式處理。",
    unverifiedNoVersion: "未知",
    listSep: "、",
    gate_ownTool: "辨識 AgEnD 工具",
    gate_interject: "插話",
    gate_cancelAfterLoad: "停止續接的對話",
    gate_asksPermission: "權限詢問",
    tooltipMode: "模式：{value}",
    modeAcpTooltip: "ACP（沒有終端機）",
    noPaneTitle: "沒有終端機：這個 Agent 以 ACP 執行。",
    noPaneBody: "這個 Agent 以 ACP 執行，所以沒有終端畫面可看。它的思考、工具進度與權限要求都在聊天與「紀錄」。",
    noPaneChat: "開啟聊天",
    noPaneLog: "開啟紀錄",
    noPaneLogOff: "開啟紀錄功能",
  },
});

/** acpMode.* text with named `{key}` replacements. */
export function acpText(key, values = {}) {
  let s = t(`acpMode.${key}`);
  for (const [k, v] of Object.entries(values)) s = s.split(`{${k}}`).join(String(v));
  return s;
}

/**
 * #3731 (must-fix 4): single shared tooltip for an ACP agent whose running CLI release isn't verified for some gated
 * behaviours (`acp_unverified` in the status frame). Translates every gate name and joins with the locale's separator.
 * Returns null when everything is verified (or the agent is not running).
 */
export function unverifiedTitle(inst) {
  const list = inst && Array.isArray(inst.acp_unverified) ? inst.acp_unverified.filter((g) => typeof g === "string") : [];
  if (!list.length) return null;
  const what = list.map((g) => {
    const key = `acpMode.gate_${g}`;
    const label = t(key);
    return label === key ? g : label;
  }).join(t("acpMode.listSep"));
  const cli = inst.backend === "antigravity" ? "agy" : String(inst.backend || "ACP CLI");
  return acpText("badgeUnverifiedTitle", { cli, version: inst.acp_cli_version || acpText("unverifiedNoVersion"), what });
}
