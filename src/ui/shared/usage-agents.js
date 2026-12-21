// M-4002 (the user, 12-01: 「訂閱用量 旁邊可以氣泡框 裡面寫目前用這個 profile 的 instance」): each login's row in the AI usage
// panel has the one info icon (info-tip.js); its bubble lists the agents that sign in with that login — Fleet and ClassicBot,
// each with its display name and whether it is running, paused or stopped (running first, then paused, then stopped, each
// group by name; the title says how many run of how many) — or says none does. It replaces M-3248's ⓘ,
// which only said "No agents on this profile".
//
// Who is on which login comes from the page's own status frame (appStore): each instance's `backend` and `credential_profile`
// (the account list_instances names — fleet-manager's credentialProfileLabel), matched against the row's `backend` and
// `profile` (none, or the default login's row: the shared sign-in). Nothing is read per render. A Windows agent's login is on
// its own computer (no usage row here): the frame gives it no `credential_profile`, so it is never listed. A guest's frame
// carries neither field: the row then shows only what it did before (the "no agents" ⓘ the server marked).
// Words are registered here (a new module: an older cached strings file never leaves a raw key).
import { html, useId, useState } from "./app-html.js";
import { register, t } from "./app-i18n.js";
import { appStore, useStore } from "./app-store.js";
import { usageText } from "./usage-meter.js";
import { InfoTip } from "./info-tip.js";
import { accountWindows, tokens, windowWord } from "./usage-window.js";

register("usageAgents", {
  en: {
    title: "Running {r} / {n}",
    none: "No agents on this profile",
    noneAccount: "No agents use this account",
    noneDefault: "No agents use the default sign-in",
    more: "and {n} more",
    label: "Agents on {name}",
    agents: "Agents", tokens: "Token use",
    running: "Running", paused: "Paused", stopped: "Stopped", crashed: "Crashed",
  },
  "zh-TW": {
    title: "執行中 {r} / 共 {n}",
    none: "此帳號目前沒有 Agent",
    noneAccount: "此帳號目前沒有 Agent",
    noneDefault: "目前沒有 Agent 使用預設登入",
    more: "還有 {n} 個",
    label: "{name} 的 Agent",
    agents: "Agent", tokens: "Token 用量",
    running: "執行中", paused: "已暫停", stopped: "已停止", crashed: "已當機",
  },
});
const word = (key, values = {}) => {
  let s = t(`usageAgents.${key}`);
  for (const [k, v] of Object.entries(values)) s = s.split(`{${k}}`).join(String(v));
  return s;
};
/** How many names a bubble lists before "and N more" (it is a sentence or two wide, BUBBLE_MAX in info-tip.js). */
export const AGENTS_SHOWN = 12;

/**
 * The agents on a usage row's login, from the status frame's instances: null when the page cannot tell (the row names no
 * CLI; the frame carries no account for any agent — a guest's, or an older fleet's; or an agent of the row's CLI has an
 * account the fleet could not work out, `credential_profile_unknown`). A Windows agent has no account in the frame and no
 * flag: it is on its own computer's login, never this host's, and simply not listed. A profile's row: the agents on that
 * profile; any other row of that CLI (the default login beside profiles, or the CLI's only row): those on its shared sign-in
 * ("default"), or on a CLI with no profiles at all (null).
 */
/**
 * M-4801: the one id a usage row and its Settings → AI accounts & keys row share: this host's login of one CLI (the
 * default login's profile is empty). The panel links to `/settings/accounts#<id>`; Settings opens the panel at it.
 */
export function accountAnchor(backend, profile) {
  return `account:${backend}:${typeof profile === "string" && profile ? profile : ""}`;
}
export function agentsOnRow(p, instances) {
  if (!p || typeof p.backend !== "string" || !p.backend || !Array.isArray(instances)) return null;
  if (!instances.some((i) => i && Object.prototype.hasOwnProperty.call(i, "credential_profile"))) return null;
  // An agent of this CLI whose account the fleet could not work out could be on any of its logins: every login of the CLI
  // is then unknown — never a list or a count that leaves it out (Prism on #4659). Other CLIs' rows are unaffected.
  if (instances.some((i) => i && i.backend === p.backend && i.credential_profile_unknown === true)) return null;
  const profile = typeof p.profile === "string" && p.profile ? p.profile : null;
  return instances.filter((i) => i && typeof i.name === "string" && i.backend === p.backend
      && Object.prototype.hasOwnProperty.call(i, "credential_profile")
      && (profile ? i.credential_profile === profile : i.credential_profile === "default" || i.credential_profile === null))
    .map((i) => ({ name: i.name, label: typeof i.display_name === "string" && i.display_name.trim() ? i.display_name.trim() : i.name, status: i.status }))
    .sort((a, b) => stateRank(a.status) - stateRank(b.status) || a.label.localeCompare(b.label));
}
const STATES = new Set(["running", "paused", "stopped", "crashed"]);
// M-4002 (the user, 12-01: 「要，執行中排前面」): running first, then paused, then stopped (crashed with stopped, then any
// other), each by name.
const STATE_ORDER = ["running", "paused", "stopped", "crashed"];
const stateRank = (status) => { const i = STATE_ORDER.indexOf(status); return i < 0 ? STATE_ORDER.length : i; };

function LocalAccountUsage({ p, reportFor }) {
  const windows = accountWindows(p, Date.now());
  return html`<span class="u-local-usage">
    <strong class="u-agents-title">${windowWord("tokens")}</strong>
    <span class="u-local-note">${windowWord("scope")}</span>
    ${windows.some(w => w.rolling) ? html`<span class="u-local-note">${windowWord("rolling")}</span>` : null}
    ${windows.some(w => w.pool) ? html`<span class="u-local-note">${windowWord("excluded")}</span>` : null}
    ${p.backend === "claude-code" && windows.some(w => w.label === "long") ? html`<span class="u-local-note">${windowWord("manualReset")}</span>` : null}
    ${windows.map(w => {
      const key = JSON.stringify([w.pool?.label, w.label]);
      const title = w.pool ? usageText(w.pool.label, w.pool.labelI18n) + " · " + windowWord(w.label) : windowWord(w.label);
      if (!w.hours || Date.now() >= w.reset) return html`<span class="u-local-window" key=${key}><strong>${title}</strong>
        <span class="u-local-note">${windowWord("unavailable")}</span></span>`;
      const cached = reportFor(w);
      const report = cached?.report, total = report?.totals?.total;
      const rows = report?.rows?.filter(row => row.total > 0).sort((a, b) => b.total - a.total || a.key.localeCompare(b.key)).slice(0, 3);
      const about = (cached?.fromMs ?? w.hours.fromMs) % 3_600_000 !== 0;
      const unread = report?.notMeasured?.length && !report.rows.length ? "notMeasured" : "unrecorded";
      return html`<span class="u-local-window" key=${key}>
        <span class="u-window-heading"><strong>${title}</strong><span aria-live="polite">
          ${Number.isFinite(total) && report.rows.length ? (about ? windowWord("about", tokens(total)) : tokens(total))
            : cached ? windowWord(unread) : "…"}
        </span></span>
        ${report?.totals?.estimated ? html`<span class="u-local-note">${windowWord("estimated")}</span>` : null}
        ${about && report?.rows?.length ? html`<span class="u-local-note">${windowWord("boundary")}</span>` : null}
        ${rows?.length ? html`<span class="u-local-note">${windowWord("agents")}</span>
          ${rows.map(row => html`<span class="u-agents-row" key=${row.key}><span class="u-agents-name">${row.key}</span><span>${tokens(row.total)}</span></span>`)}` : null}
        ${report ? html`<a href=${`/ui/fleet/usage?${cached.query}`}>${windowWord("open")}</a>` : null}
      </span>`;
    })}
    ${!windows.length ? html`<span class="u-local-note">${windowWord("unavailable")}</span>` : null}
  </span>`;
}

const TAB_KEY = "agend_usage_info_tab";
const TABS = ["agents", "tokens"];

function UsageTipTabs({ body, p, reportFor, name }) {
  const id = useId();
  const [tab, setTab] = useState(() => {
    try { return localStorage.getItem(TAB_KEY) === "tokens" ? "tokens" : "agents"; }
    catch { return "agents"; }
  });
  const choose = (next) => {
    setTab(next);
    try { localStorage.setItem(TAB_KEY, next); } catch { /* Storage can be disabled. */ }
  };
  const onKeyDown = (event) => {
    const next = event.key === "Home" ? TABS[0] : event.key === "End" ? TABS[1]
      : event.key === "ArrowLeft" || event.key === "ArrowRight" ? TABS.find(value => value !== tab) : null;
    if (!next) return;
    event.preventDefault();
    choose(next);
    document.getElementById(`${id}-${next}`)?.focus();
  };
  return html`<span class="u-tip-tabs" role="tablist" aria-label=${name} onKeyDown=${onKeyDown}>
    ${TABS.map(key => html`<button key=${key} type="button" role="tab" id=${`${id}-${key}`}
      aria-selected=${tab === key} aria-controls=${`${id}-panel`} tabIndex=${tab === key ? 0 : -1}
      onClick=${() => choose(key)}>${word(key)}</button>`)}
  </span>
  <span class="u-tip-panel" id=${`${id}-panel`} role="tabpanel" aria-labelledby=${`${id}-${tab}`} tabIndex="0">
    ${tab === "agents" ? body : html`<${LocalAccountUsage} p=${p} reportFor=${reportFor} />`}
  </span>`;
}

/**
 * The row's ⓘ and its bubble. `name`: the row's name as the page shows it (for the button's label). Nothing (no ⓘ) when the
 * page cannot tell who is on the login and the server did not mark it unused.
 */
export function AgentsTip({ p, name, reportFor, manage = null }) {
  const { instances } = useStore(appStore);
  const agents = agentsOnRow(p, instances);
  const isDefault = !(typeof p.profile === "string" && p.profile);
  // Nobody on it: a profile's "No agents on this profile" (M-3248's words), the default sign-in's, or a CLI's only login's.
  const none = word(!isDefault ? "none" : p.defaultLogin ? "noneDefault" : "noneAccount");
  const link = manage ? html`<a class="u-manage-account" href=${manage}>${t("usagePanel.manageAccount")}</a>` : null;   // M-4801
  const advice = p.needsUsageSignin || link ? html`${p.needsUsageSignin ? html`<span class="u-signin-advice">${t(p.id === "claude" ? "usagePanel.loginEnded" : "usagePanel.usageAddSignin")}</span>` : null}${link}` : null;
  if (!agents) {
    // As before (M-3248): the server's own mark, when this page cannot list the agents.
    // M-4801 (agy): with the link the bubble is a region (focus can move into it), not a tooltip that hides on blur.
    const content = html`${p.noAgents ? html`<span class="u-agents-none">${word("none")}</span>` : null}${advice}`;
    return p.noAgents || advice ? html`<${InfoTip} text=${link ? undefined : content} details=${link ? () => content : undefined}
      label=${p.noAgents ? word("none") : word("label", { name })} cls="u-na-tip u-agents-tip" below=".u-crow" />` : null;
  }
  const label = word("label", { name });
  const shown = agents.slice(0, AGENTS_SHOWN), rest = agents.length - shown.length;
  // The title: how many of them run, of how many ("Running 6 / 25"; 「執行中 6 / 共 25」), the default sign-in's row alike.
  const running = agents.filter((a) => a.status === "running").length;
  const body = !agents.length ? none : html`<span class="u-agents-title">${word("title", { r: running, n: agents.length })}</span>
    ${shown.map((a) => html`<span class="u-agents-row" key=${a.name} data-agent=${a.name}><span class="u-agents-name">${a.label}</span>${STATES.has(a.status)
      ? html`<span class=${`u-agents-state is-${a.status}`}>${word(a.status)}</span>` : null}</span>`)}
    ${rest > 0 ? html`<span class="u-agents-more">${word("more", { n: rest })}</span>` : null}`;
  const details = reportFor ? () => html`<${UsageTipTabs} body=${body} p=${p} reportFor=${reportFor} name=${name} />${advice}`
    : link ? () => html`${body}${advice}` : undefined;   // M-4801: a link needs the focusable region (see above)
  return html`<${InfoTip} text=${details ? undefined : advice ? html`${body}${advice}` : body} label=${agents.length ? label : `${label}: ${none}`}
    details=${details} cls=${agents.length ? "u-agents-tip" : "u-na-tip u-agents-tip is-empty"} below=".u-crow" />`;
}
