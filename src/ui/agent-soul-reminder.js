// M-4553 (#5301): "Read soul.md after a compaction" — an agent's own switch (off by default) in its Tools & modes card.
// When it is on, AgEnD tells the agent to read its soul.md after its conversation is compacted. The fleet sends it
// (soul-after-compact.ts); this field only saves the setting and says where it can't see a compaction.
import { html } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { capsOf } from "./cli-caps.js";

register("agentSoulReminder", {
  en: {
    label: "Read soul.md after a compaction",
    hint: "After this agent's conversation is compacted, AgEnD tells it to read soul.md before it continues. It does so only when the agent keeps a soul.md.",
    notSeen: "AgEnD can't see this AI tool's own compactions, so the reminder comes only after a /compact sent from AgEnD.",
    suggested: "Suggested for this agent: people talk with it for long stretches.",
  },
  "zh-TW": {
    label: "壓縮對話後讀 soul.md",
    hint: "這個 Agent 的對話被壓縮後，AgEnD 會請它先讀 soul.md 再繼續。只在它有 soul.md 時才會提醒。",
    notSeen: "AgEnD 看不到這個 AI 工具自己壓縮對話，所以只有從 AgEnD 送出 /compact 後才會提醒。",
    suggested: "建議這個 Agent 開啟：常有人跟它長時間對話。",
  },
});
const sr = (key) => t(`agentSoulReminder.${key}`);

/** AgEnD sees this AI tool's own compactions — the registry's capability, as the page has it (cli-caps.js). */
export const compactionSeen = (backend) => capsOf(backend || "claude-code")?.transcriptCompactions === true;

/**
 * Suggested for General and the task board's leader (the agents people talk with longest); a suggestion only. The leader is
 * `defaults.task_board.leader` (task-board-tool.ts boardLeader), as the raw fleet config the page reads has it.
 */
export function soulReminderSuggested(fleet, name, general) {
  const leader = fleet && fleet.defaults && fleet.defaults.task_board && fleet.defaults.task_board.leader;
  return !!general || (typeof leader === "string" && leader.trim() !== "" && leader.trim() === name);
}

/** The switch, its hint, a note where automatic compactions can't be seen, and the suggestion where it fits (while off). */
export function SoulReminderField({ f, set, backend, suggested = false, idPrefix = "" }) {
  const on = f.reread_soul_after_compact === true;
  return html`<div class="field" data-soul-reminder>
    <label class="check"><input id=${`${idPrefix}ag-soul-reminder`} type="checkbox" checked=${on}
      onChange=${(e) => set("reread_soul_after_compact")(e.target.checked)} /><span>${sr("label")}</span></label>
    <p class="note">${sr("hint")}</p>
    ${compactionSeen(backend) ? null : html`<p class="note" data-soul-not-seen>${sr("notSeen")}</p>`}
    ${suggested && !on ? html`<p class="note" data-soul-suggested>${sr("suggested")}</p>` : null}</div>`;
}
