// S-341 (docs/design/agend-connector.md §4.1, C23): the "Only AgEnD connectors" switch in an agent's Tools & modes card,
// under the AgEnD connectors row (agent-connectors-row.js). The switch is the agent's own config key
// (instances.<name>.only_agend_connectors) and saves with the agent form. Below it: what the last launch's check found
// (/api/fleet connectors_only), in the person's language. It is shown as on only after a launch checked it.
import { html } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";

register("agentConnectorsOnly", {
  en: {
    label: "Only AgEnD connectors",
    restart: "Applies when this agent restarts.",
    notChecked: "AgEnD checks it when this agent next starts.",
    active: "Checked at the last launch: this agent loads only AgEnD connectors.",
    partly: "Partly applied. These still load because AgEnD can't switch them off: {0}.",
    notVerified: "Not verified: AgEnD couldn't read the AI tool's server list at the last launch.",
    managed_mcp: "Not applied: this computer has a managed MCP setup (managed-mcp.json), and under it Claude Code can't start with only AgEnD's servers.",
    kiro_shared: "Not applied: this kiro-cli launch uses the shared MCP file, so its own servers load too.",
    kiro_resume: "Not applied: this resumed conversation keeps its saved Kiro agent, which uses the shared MCP file. It applies when the conversation runs as this agent.",
    notApplied: "Not applied at the last launch.",
    unsupported: "Not applied: this AI tool loads its own MCP servers too.",
    leftOut: "Left out at the last launch: {0}.",
  },
  "zh-TW": {
    label: "只用 AgEnD 連接器",
    restart: "這個 Agent 重新啟動後生效。",
    notChecked: "這個 Agent 下次啟動時，AgEnD 會檢查。",
    active: "上次啟動時已檢查：這個 Agent 只載入 AgEnD 連接器。",
    partly: "部分套用。這些伺服器仍會載入，因為 AgEnD 無法關閉它們：{0}。",
    notVerified: "未驗證：上次啟動時，AgEnD 無法讀取 AI 工具的伺服器清單。",
    managed_mcp: "未套用：這台電腦有受管理的 MCP 設定（managed-mcp.json），在這種設定下，Claude Code 無法只帶 AgEnD 的伺服器啟動。",
    kiro_shared: "未套用：這次 kiro-cli 啟動使用共用的 MCP 檔案，所以它自己的伺服器也會載入。",
    kiro_resume: "未套用：這段接續的對話仍使用先前儲存的 Kiro agent 設定，它用的是共用的 MCP 檔案。對話改以這個 Agent 執行後就會生效。",
    notApplied: "上次啟動時未套用。",
    unsupported: "未套用：這個 AI 工具也會載入它自己的 MCP 伺服器。",
    leftOut: "上次啟動時未載入：{0}。",
  },
});
const oc = (key, ...args) => t(`agentConnectorsOnly.${key}`, ...args);

/** The CLIs whose launch can leave their own MCP servers out (src/backend: checkOnlyAgendConnectors). */
export const CONNECTORS_ONLY_BACKENDS = Object.freeze(["claude-code", "codex", "muse", "kiro-cli"]);

/** The status lines under the switch: plain sentences, none when there is nothing to say. */
export function connectorsOnlyLines({ on, saved, backend, live }) {
  if (!on && !saved && !live) return [];
  if (on !== saved || (!saved && live)) return [oc("restart")];
  if (backend && !CONNECTORS_ONLY_BACKENDS.includes(backend)) return [oc("unsupported")];
  if (!live || typeof live.state !== "string") return [oc("notChecked")];
  const names = (list) => (Array.isArray(list) ? list.join(", ") : "");
  const lines = [];
  if (live.state === "active") lines.push(oc("active"));
  else if (live.state === "partly") lines.push(oc("partly", names(live.still_loads)));
  else if (live.state === "not-verified") lines.push(oc("notVerified"));
  else if (live.state === "not-applied") lines.push(oc(["managed_mcp", "kiro_shared", "kiro_resume"].includes(live.code) ? live.code : "notApplied"));
  else lines.push(oc("unsupported"));
  if ((live.state === "active" || live.state === "partly" || live.state === "not-verified") && Array.isArray(live.left_out) && live.left_out.length) {
    lines.push(oc("leftOut", names(live.left_out)));
  }
  return lines;
}

/**
 * The switch. `saved` is what the agent runs with now (its own key, else the Fleet default's); `f` / `set` are the agent
 * form's; `live` is ctx.live[name] (backend, connectors_only).
 */
export function OnlyAgendConnectorsSwitch({ f, set, saved, live, hint, idPrefix = "" }) {
  const on = f.only_agend_connectors === true;
  const lines = connectorsOnlyLines({ on, saved: saved === true, backend: live && live.backend, live: live && live.connectors_only });
  return html`<label class="check"><input id=${`${idPrefix}ag-only-agend`} type="checkbox" checked=${on}
      onChange=${(e) => set("only_agend_connectors")(e.target.checked)} /><span>${oc("label")}</span></label>
    ${hint ? html`<p class="note">${hint}</p>` : null}
    ${lines.map((line) => html`<p class="note agent-connectors-only-status">${line}</p>`)}`;
}
