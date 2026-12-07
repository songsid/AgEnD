// S-340 (docs/design/agend-connector.md §4.1 "Where", C7): the AgEnD connectors row of an agent's Tools & modes card.
// It shows which connectors the agent uses and links to Settings → AgEnD connectors, where they are chosen. The C7
// setting (connectors while it answers a Hub question) is this agent's own and saves with the agent form.
// S-341 adds the "Only AgEnD connectors" switch in the slot below; its hint is ONLY_HINT here.
import { html } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { sectionPath } from "/assets/app-route.js";
import { OnlyAgendConnectorsSwitch } from "./agent-connectors-only.js";
import { onlyAgendConnectorsOf } from "./settings-model.js";

register("agentConnectors", {
  en: {
    row: "AgEnD connectors", none: "None", change: "Change",
    hub: "Use AgEnD connectors when answering Hub questions",
    hubHint: "When on, people asking this agent through the Hub also reach its connectors, with the keys saved in Settings. Applies when this agent restarts.",
    onlyHint: "When on, this agent loads none of its AI tool's own MCP servers, not even one tied to its working folder. Keep it off for an agent that needs one.",
  },
  "zh-TW": {
    row: "AgEnD 連接器", none: "無", change: "變更",
    hub: "回答 Hub 問題時使用 AgEnD 連接器",
    hubHint: "開啟後，透過 Hub 提問的人也能用到這個 Agent 的連接器，使用的是設定中儲存的金鑰。這個 Agent 重新啟動後生效。",
    onlyHint: "開啟後，這個 Agent 不會載入 AI 工具自己的任何 MCP 伺服器，包括依工作資料夾運作的伺服器。需要這類伺服器的 Agent 請保持關閉。",
  },
});
const ac = (key, ...args) => t(`agentConnectors.${key}`, ...args);
/** S-341's switch hint (the switch covers every server of the AI tool's own). */
export const ONLY_HINT = () => ac("onlyHint");

/** The connectors an agent uses, from the user-authored config: its own list, else the Fleet default's. */
export function agentConnectorIds(fleet, inst) {
  const servers = (fleet && fleet.mcp_servers) || {};
  const own = inst && Array.isArray(inst.mcp_servers) ? inst.mcp_servers : null;
  const fallback = fleet && fleet.defaults && Array.isArray(fleet.defaults.mcp_servers) ? fleet.defaults.mcp_servers : [];
  return [...new Set(own || fallback)].filter((id) => typeof id === "string" && Object.prototype.hasOwnProperty.call(servers, id));
}

export function AgentConnectorsRow({ fleet, inst, f, set, live, idPrefix = "" }) {
  const servers = (fleet && fleet.mcp_servers) || {};
  const ids = agentConnectorIds(fleet, inst);
  const names = ids.map((id) => (servers[id] && servers[id].display_name) || id);
  return html`<div class="field agent-connectors">
    <div class="agent-connectors-row"><span class="label">${ac("row")}</span>
      <span class="agent-connectors-list">${names.length ? names.join(", ") : ac("none")}</span>
      <a class="link-btn" href=${sectionPath("connectors")}>${ac("change")}</a></div>
    ${/* S-341: the "Only AgEnD connectors" switch (agent-connectors-only.js), with ONLY_HINT. */ ""}
    <div class="agent-connectors-only" data-slot="only-agend-connectors"><${OnlyAgendConnectorsSwitch} f=${f} set=${set} live=${live}
      saved=${onlyAgendConnectorsOf(inst, fleet && fleet.defaults)} hint=${ONLY_HINT()} idPrefix=${idPrefix} /></div>
    <label class="check"><input id=${`${idPrefix}ag-mcp-hub`} type="checkbox" checked=${!!f.mcp_servers_in_hub_answers}
      onChange=${(e) => set("mcp_servers_in_hub_answers")(e.target.checked)} /><span>${ac("hub")}</span></label>
    <p class="note">${ac("hubHint")}</p></div>`;
}
