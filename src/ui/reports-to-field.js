// M-4329: the agent page's "Reports to" picker (Settings → agent → Advanced), for the org chart's reporting line
// (`reports_to`, #5058). Its words live here, registered with the field, so a tab opened before an upgrade that keeps an
// old agent-page-strings module never shows a raw key. The choices follow the fleet's own rules (reporting-lines.ts):
// any other agent of this fleet, never one that already reports up to this agent (a cycle), and none for General.
import { register, t } from "/assets/app-i18n.js";

register("reportsTo", {
  en: {
    card: "Org chart",
    label: "Reports to",
    none: "No one (top level)",
    tip: "Where this agent sits on the Fleet org chart: under the agent you choose here. It only changes the chart; it doesn't change who can message whom.",
    generalNote: "General is always at the top of the org chart.",
    unknown: "{0} (not in this Fleet)",
  },
  "zh-TW": {
    card: "組織圖",
    label: "上層 Agent",
    none: "無（最上層）",
    tip: "這個 Agent 在 Fleet 組織圖上的位置：排在這裡選的 Agent 底下。這只影響組織圖，不影響誰能傳訊息給誰。",
    generalNote: "General 一律位於組織圖最上層。",
    unknown: "{0}（不在這個 Fleet 中）",
  },
});
export const rt = (key, ...values) => t(`reportsTo.${key}`, ...values);

/**
 * Whether `name` is its fleet's General after this form is saved (the fleet's own rule: general-instance.ts). The box
 * ticked: yes. A saved true or false: the box decides (unticking a saved true writes `general_topic: false`). No saved
 * value: the agent called `general` stays General, since an unticked box then writes nothing.
 */
export function isGeneralForm(name, generalTopic, inst) {
  if (generalTopic === true) return true;
  if (inst && typeof inst.general_topic === "boolean") return false;
  return name === "general";
}

/**
 * The agents `name` may report to: every other agent of the fleet except those already under it (choosing one would
 * close a cycle, which the fleet refuses). Sorted by name.
 */
export function reportsToChoices(instances, name) {
  const all = instances && typeof instances === "object" ? instances : {};
  const parentOf = (n) => {
    const cfg = all[n];
    return cfg && typeof cfg === "object" && typeof cfg.reports_to === "string" ? cfg.reports_to : undefined;
  };
  const under = (n) => {
    const seen = new Set();
    for (let p = parentOf(n); p !== undefined && !seen.has(p); p = parentOf(p)) {
      if (p === name) return true;
      seen.add(p);
    }
    return false;
  };
  return Object.keys(all).filter((n) => n !== name && !under(n)).sort();
}
