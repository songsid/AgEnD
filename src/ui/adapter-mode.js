// #3731 (ACP adapter, phase 1): how an agent runs — `cli_adapter` "tmux" (a terminal pane, today's way) or "acp" (the CLI
// spoken to over ACP on stdio: no terminal, but live thinking, tool progress and permission requests in the Log).
// One module for what the pages share: the execution-mode fields of the create and edit forms, the confirmation before
// a switch, the mode badge, the terminal gating (`pane_view`), and the permission request with its Allow / Deny / Cancel
// turn buttons (the thought is the `thinking` row both pages already draw). Behind the session gate (/ui/js/).
import { html, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { confirmDialog } from "/assets/ui-confirm.js";

register("adapter", {
  en: {
    modeLabel: "Execution mode", modeTmux: "Terminal (tmux)", modeAcp: "ACP (no terminal)",
    modeHint: "ACP shows live thinking and tool progress in chat (and a permission card when permissions are not skipped). There is no terminal view and no attach.",
    skipLabel: "Skip tool permission prompts",
    skipHint: "On (the default, as in a terminal): the agent runs its tools without asking, including commands and file changes. A tool call it ran this way is marked auto in the chat. Off: each request waits in the chat for you to allow or deny.",
    badge: "ACP", badgeTitle: "Runs over ACP: no terminal. Live thinking and permission requests show in chat and the Log.",
    badgeUnverified: "ACP · unverified", badgeUnverifiedTitle: "{cli} {version} is not a verified release for: {what}. Those take their safe path until it is verified.",
    unverifiedNoVersion: "no version reported", gate_ownTool: "telling its own agend tools apart", gate_interject: "interjecting", gate_cancelAfterLoad: "cancelling after a resume", gate_asksPermission: "asking for permission",
    switchTitle: "Switch execution mode?",
    switchToAcp: "{0} will restart in ACP mode and start a new conversation. Existing terminal conversations are not carried over across modes. Its terminal screen will be lost because ACP has no terminal view and no attach.",
    switchToTmux: "{0} will restart in terminal mode (tmux) and start a new conversation. Existing ACP conversations are not carried over across modes. Live thinking and permission buttons will go away and a terminal will appear.",
    switchConfirm: "Switch and restart",
    noPane: "No terminal: this agent runs over ACP.",
    permission: "Permission requested", allow: "Allow", deny: "Deny", cancelTurn: "Cancel turn",
    waiting: "Waiting for you", sending: "Answer sent…", sendFailed: "Could not send the answer: {0}",
    answered: "Answered: {0}", outcomeCancelled: "Turn cancelled", notOffered: "The CLI did not offer this choice",
    what: "Wants to use", noSubject: "(no details)",
  },
  "zh-TW": {
    modeLabel: "執行模式", modeTmux: "終端機（tmux）", modeAcp: "ACP（沒有終端機）",
    modeHint: "ACP 會在聊天裡即時顯示思考與工具進度（不跳過權限時，也會顯示權限卡片）。沒有終端畫面，也不能 attach。",
    skipLabel: "跳過工具權限詢問",
    skipHint: "開啟（預設，和終端機模式一樣）：Agent 直接執行它的工具、不會詢問你，包括執行指令與修改檔案。這樣執行的工具呼叫會在聊天裡標「auto」。關閉：每個要求都會在聊天裡等你允許或拒絕。",
    badge: "ACP", badgeTitle: "以 ACP 執行：沒有終端機。即時思考與權限要求顯示在聊天與「紀錄」。",
    badgeUnverified: "ACP · 未驗證", badgeUnverifiedTitle: "{cli} {version} 不是已驗證的版本：{what}。驗證前這些功能改走安全路徑。",
    unverifiedNoVersion: "沒有回報版本", gate_ownTool: "辨識自己的 agend 工具", gate_interject: "插話", gate_cancelAfterLoad: "續接後取消", gate_asksPermission: "權限詢問",
    switchTitle: "切換執行模式？",
    switchToAcp: "{0} 會以 ACP 模式重新啟動並開始新對話。既有對話不會跨模式搬移，目前的終端畫面也會消失，ACP 沒有終端畫面，也不能 attach。",
    switchToTmux: "{0} 會改用終端機（tmux）重新啟動並開始新對話。既有對話不會跨模式搬移，即時思考與權限按鈕會消失，並出現終端機。",
    switchConfirm: "切換並重新啟動",
    noPane: "沒有終端機：這個 Agent 以 ACP 執行。",
    permission: "要求權限", allow: "允許", deny: "拒絕", cancelTurn: "取消這一輪",
    waiting: "等你決定", sending: "已送出回覆…", sendFailed: "無法送出回覆：{0}",
    answered: "已回覆：{0}", outcomeCancelled: "這一輪已取消", notOffered: "CLI 沒有提供這個選項",
    what: "想要使用", noSubject: "（沒有細節）",
  },
});
const ta = (key, ...a) => t(`adapter.${key}`, ...a);

// ── What a status row says about how the agent runs ──

/** "acp" or "tmux": an instance (a status frame's entry, or a config) with no cli_adapter runs in a terminal. */
export const modeOf = (inst) => (inst && inst.cli_adapter === "acp" ? "acp" : "tmux");
/** Whether the agent has a terminal pane (attach, screen, keys). Unknown (an older server's row) counts as yes. */
export const paneViewOf = (inst) => !inst || inst.pane_view !== false;
/** The adapters a backend may run, from /ui/backends (`adapters`); a server that does not say offers the terminal only. */
export function adaptersOf(rows, backend) {
  const row = Array.isArray(rows) ? rows.find((r) => r && r.name === backend) : null;
  const list = row && Array.isArray(row.adapters) ? row.adapters.filter((a) => a === "tmux" || a === "acp") : [];
  return list.length ? list : ["tmux"];
}
/** The mode in force for a form: the chosen one when the backend offers it, else the terminal. */
export const effectiveMode = (mode, adapters) => (mode === "acp" && adapters.includes("acp") ? "acp" : "tmux");

/** The mode's name as the forms show it ("ACP (no terminal)" / "Terminal (tmux)"), and the field's label. */
export const modeText = (inst) => ta(modeOf(inst) === "acp" ? "modeAcp" : "modeTmux");
export const modeFieldLabel = () => ta("modeLabel");

/** Why a terminal control is off for an agent without one (its tooltip), or undefined when it has one. */
export const noPaneReason = (inst) => (paneViewOf(inst) ? undefined : ta("noPane"));

// ── The form fields (create and edit) ──

/**
 * The "Execution mode" select and, with ACP chosen and an `onSkip` given, the skip-permissions checkbox. Shown only when `adapters` offers more than
 * the terminal (the selected backend's own list). `mode` / `skip` (`skipPermissions`) are the form's values; a mode the backend does not
 * offer reads as the terminal (a backend change never leaves ACP chosen on one that cannot run it).
 */
export function ExecutionModeFields({ adapters, mode, skip, onMode, onSkip, id = "ag-mode", disabled = false, impact = null }) {
  if (!adapters.includes("acp")) return null;
  const shown = effectiveMode(mode, adapters);
  return html`<div class="field exec-mode">
      <label for=${id}>${ta("modeLabel")}${impact ? html` ${impact}` : null}</label>
      <select id=${id} value=${shown} disabled=${disabled} onChange=${(e) => onMode(e.target.value)}>
        <option value="tmux">${ta("modeTmux")}</option>
        <option value="acp">${ta("modeAcp")}</option>
      </select>
      <p class="note">${ta("modeHint")}</p>
    </div>
    ${shown === "acp" && onSkip ? html`<div class="field exec-skip">
      <label class="check"><input id=${`${id}-skip`} type="checkbox" checked=${skip !== false} disabled=${disabled} onChange=${(e) => onSkip(e.target.checked)} /><span>${ta("skipLabel")}</span></label>
      <p class="note" role="note">${ta("skipHint")}</p>
    </div>` : null}`;
}

/** Ask before an existing agent's mode changes (either way): it restarts. Resolves true to go ahead. */
export function confirmModeSwitch(name, to) {
  return confirmDialog({ title: ta("switchTitle"), message: ta(to === "acp" ? "switchToAcp" : "switchToTmux", name), confirmLabel: ta("switchConfirm") });
}

/**
 * The confirmation a staged change owes for the agent's execution mode: `[{ modeSwitch: true, name, to }]` when `patch` changes
 * `cli_adapter` (either way: the agent restarts and its terminal appears or goes), else none. Every place that stages an agent's
 * change adds these to the change's `confirms`; the pages' Save asks each one (`askConfirm`) before anything is written.
 */
export function modeConfirms(name, patch) {
  if (!patch || !("cli_adapter" in patch)) return [];
  return [{ modeSwitch: true, name, to: patch.cli_adapter === "acp" ? "acp" : "tmux" }];
}

/** Ask one entry of a change's `confirms` that is a mode switch; resolves true to go ahead. Other entries are the page's own words. */
export const isModeConfirm = (entry) => !!entry && typeof entry === "object" && entry.modeSwitch === true;
export const askModeConfirm = (entry) => confirmModeSwitch(entry.name, entry.to);

// ── The badge ──

/** A small "ACP" marker for an agent that runs over ACP; nothing for a terminal agent (the default). */
export function ModeBadge({ inst, className = "" }) {
  if (modeOf(inst) !== "acp") return null;
  const unverified = unverifiedTitle(inst);
  if (unverified) return html`<span class=${`mode-badge unverified${className ? ` ${className}` : ""}`} title=${unverified} role="status">${ta("badgeUnverified")}</span>`;
  return html`<span class=${`mode-badge${className ? ` ${className}` : ""}`} title=${ta("badgeTitle")}>${ta("badge")}</span>`;
}

/**
 * #3731 review (must-fix 4): the running agent's CLI release is not verified for some of what ACP mode relies on (`acp_unverified` in the
 * status frame). The sentence that says which, and what happens meanwhile; null when everything is verified (or it is not running).
 */
export function unverifiedTitle(inst) {
  const list = inst && Array.isArray(inst.acp_unverified) ? inst.acp_unverified.filter((g) => typeof g === "string") : [];
  if (!list.length) return null;
  const what = list.map((g) => ta(`gate_${g}`)).join(", ");
  const cli = inst.backend === "antigravity" ? "agy" : String(inst.backend || "");
  return ta("badgeUnverifiedTitle").replace("{cli}", cli).replace("{version}", inst.acp_cli_version || ta("unverifiedNoVersion")).replace("{what}", what);
}

// ── A permission request, as a row (the Log's and the chat's activity block: log-row.js) ──

/** The choices a permission step offers that the page may press: only once-only ones, never an *_always. */
export function permissionChoices(step) {
  const options = Array.isArray(step.options) ? step.options : [];
  return {
    allow: options.find((o) => o && o.kind === "allow_once") || null,
    deny: options.find((o) => o && o.kind === "reject_once") || null,
  };
}
/** A permission step still waits for a person. */
export const permissionPending = (step) => step.status === "running";

/** POST /ui/permission → null on success, else the message to show. */
export async function sendPermission(fetcher, instance, stepId, decision) {
  let r;
  try {
    r = await fetcher("/ui/permission", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ instance, step_id: stepId, decision }) });
  } catch (err) { return (err && err.message) || "network"; }
  let body = null;
  try { body = await r.json(); } catch { /* not JSON */ }
  if (r.ok && body && body.ok === true) return null;
  return (body && body.error) || `HTTP ${r.status}`;
}

/**
 * A permission request as a card: what it wants, and Allow / Deny / Cancel turn while it waits; once answered, the
 * outcome from the step's note. `fetcher` is the page's (a lease's) fetch; `instance` names the agent.
 */
export function PermissionCard({ step, instance, fetcher }) {
  const [sent, setSent] = useState(null);       // the decision just sent, until the step itself says it was answered
  const [error, setError] = useState("");
  const pending = permissionPending(step);
  const choices = permissionChoices(step);
  const busy = sent !== null;
  // A second press before the page has redrawn must not send a second answer.
  const inFlight = useRef(false);
  const answer = async (decision) => {
    if (!pending || busy || inFlight.current) return;
    inFlight.current = true;
    setError(""); setSent(decision);
    const problem = await sendPermission(fetcher || ((u, o) => fetch(u, o)), instance, step.id, decision);
    inFlight.current = false;
    if (problem) { setSent(null); setError(ta("sendFailed", problem)); }
  };
  const button = (decision, label, enabled, why) => html`<button type="button" class=${`btn btn-sm perm-${decision}${decision === "allow" ? " btn-primary" : ""}`}
    disabled=${!pending || busy || !enabled} title=${!enabled && pending ? why : undefined} onClick=${() => answer(decision)}>${label}</button>`;
  const outcome = step.note === "cancelled" ? ta("outcomeCancelled") : step.note ? ta("answered", step.note) : "";
  return html`<div class=${`perm-card${pending ? " pending" : ""}`}>
    <div class="perm-what"><span class="perm-label">${ta("what")}</span>${step.tool ? html` <span class="log-tool mono">${step.tool}</span>` : null}
      ${step.subject ? html` <span class="log-subject mono">${step.subject}</span>` : null}</div>
    ${step.body ? html`<div class="log-text perm-title">${step.body}</div>` : null}
    <div class="perm-actions" role="group" aria-label=${ta("permission")}>
      ${button("allow", ta("allow"), !!choices.allow, ta("notOffered"))}${button("deny", ta("deny"), !!choices.deny, ta("notOffered"))}${button("cancel", ta("cancelTurn"), true)}
    </div>
    ${pending && busy ? html`<p class="note perm-sending" role="status">${ta("sending")}</p>` : null}
    ${pending && !busy && !error ? html`<p class="note perm-waiting">${ta("waiting")}</p>` : null}
    ${!pending && outcome ? html`<p class="note perm-outcome" role="status">${outcome}</p>` : null}
    ${error ? html`<p class="err perm-error" role="alert">${error}</p>` : null}
  </div>`;
}
