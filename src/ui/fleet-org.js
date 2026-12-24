import { appStore } from "/assets/app-store.js";
import { modelSwitchText, modelName, observationLabel } from "/assets/model-observation.js";
// #1389: Fleet → Org chart (/ui/fleet/org) — General at the top, then the teams fleet.yaml defines, then their
// instances; each node names the instance, says what it does, which backend and model it runs, how it is doing now,
// and links to its thread. Behind the session gate (/ui/js/), imported by the Fleet panel.
//
// Presentation only (the user's Discord-first rule): nothing is edited here, and nothing here is a source of truth.
// The structure is GET /ui/org (read when the tab is opened — a person's navigation); the live state is the app store
// the shell already keeps from the stream (status, activity, `needs`), so the chart moves with it and reads nothing
// on a timer (#1374).
import { html } from "/assets/app-html.js";
import { t, register } from "/assets/app-i18n.js";
import { chatPath } from "/assets/app-route.js";
import { Empty, Skeleton } from "/assets/ui-states.js";
import { Icon } from "/assets/ui-icons.js";
import { reportingTree } from "/assets/reporting-tree.js";
import { backendLabel, modelText, namesOf } from "/assets/instance-nav.js";
import { acpText } from "/assets/acp-mode-shared.js";

register("org", {
  en: {
    starting: "Starting", queued: "Queued", title: "Org chart", general: "General", unteamed: "Not in a team", members: "{0} members", member: "1 member", instances: "{0} instances", instance: "1 instance",
    needs: "Needs you", working: "Working", idle: "Idle", stuck: "Looks stuck", paused: "Paused", stopped: "Stopped", crashed: "Crashed",
    missing: "Not in the fleet", thread_discord: "Discord thread", thread_telegram: "Telegram topic", openChat: "Open chat",
    classic: "ClassicBot room", empty: "No instances yet", emptyHint: "Instances and teams show here once the fleet has them.",
    noTeams: "No teams yet — define them in Fleet → Teams to group the chart.", newTab: "(opens in a new tab)",
    reportsTo: "Reports to {0}",
    sending: "Sending:", queuedNote: "(queued)", workingNote: "(in progress)",
  },
  "zh-TW": {
    starting: "啟動中", queued: "等待啟動", title: "組織圖", general: "General", unteamed: "未加入團隊", members: "{0} 名成員", member: "1 名成員", instances: "{0} 個 Agent", instance: "1 個 Agent",
    needs: "等你回應", working: "工作中", idle: "閒置", stuck: "似乎卡住", paused: "已暫停", stopped: "已停止", crashed: "已當掉",
    missing: "不在 Fleet 中", thread_discord: "Discord 討論串", thread_telegram: "Telegram topic", openChat: "開啟聊天",
    classic: "ClassicBot 頻道", empty: "還沒有 Agent", emptyHint: "Fleet 有 Agent 和團隊後會顯示在這裡。",
    noTeams: "還沒有團隊——到 Fleet → 團隊 定義後，組織圖會依團隊分組。", newTab: "（在新分頁開啟）",
    reportsTo: "直屬於 {0}",
    sending: "傳送中：", queuedNote: "（排隊中）", workingNote: "（進行中）",
  },
});
const to = (k, ...v) => t(`org.${k}`, ...v);
const count = (one, many, n) => (n === 1 ? to(one) : to(many, n));

/** The states a node can show, most pressing first (a team's summary lists them in this order). */
export const ORG_STATES = ["needs", "crashed", "stuck", "starting", "queued", "working", "idle", "paused", "stopped", "missing"];
const DOT = { starting: "busy", queued: "off", needs: "warn", crashed: "bad", stuck: "warn", working: "busy", idle: "ok", paused: "off", stopped: "off", missing: "off" };

/**
 * One instance's live state, from the app store: `i` its status entry (null: the fleet does not list it), `exec` the
 * raw execution state, `awaiting` what it waits on at its terminal (null: nothing), `needs` how many "Needs you" items
 * name it (#1398's registry, over the stream).
 */
export function orgState(i, exec, awaiting, needs) {
  if (!i) return "missing";
  if (awaiting != null || needs > 0) return "needs";
  if (i.startup_phase === "queued") return "queued";
  if (i.startup_phase === "starting") return "starting";
  if (i.status === "crashed") return "crashed";
  if (i.status === "paused") return "paused";
  if (i.status !== "running") return "stopped";
  if (exec === "stuck") return "stuck";
  if (exec === "working") return "working";
  return "idle";
}

/**
 * What a node's card says (fleet-canvas.js; the Office view's desk too, fleet-office.js): its names, its state and
 * backend (`sub`), and all of it in one line (`full`, the card's title and label).
 */
/** #2661: a node's state in words (as its card and tooltip say it). */
export const stateWords = (n) => to(n.state);
export function nodeText(n) {
  const it = n.i;
  const names = it ? namesOf(it) : { primary: n.name, secondary: "" };
  const sub = it ? `${to(n.state)} · ${backendLabel(it.backend)}` : to(n.state);
  return { primary: names.primary, secondary: names.secondary, sub, full: `${names.primary}${names.secondary ? ` (${names.secondary})` : ""} — ${sub}` };
}

/**
 * The chart: the structure from /ui/org, the nodes and their states from the app store. General on top; each team with
 * its members in fleet.yaml's order (an instance in two teams shows in both: that is its place in each); then the
 * instances in no team, in the dashboard's order. General is not repeated there.
 */
export function buildOrgView(org, app) {
  const live = new Map((app.instances || []).map((i) => [i.name, i]));
  const needs = new Map();
  // M-3720 (the user, 11-25): a ClassicBot room's "can switch to restricted mode" suggestion is a low-key hint (Needs you
  // folds them into one quiet group), not a call — it alone never sends the room to the Help desk. Every other item does.
  for (const item of Array.isArray(app.needs) ? app.needs : []) {
    if (item && item.type === "contact" && item.reason === "contact_restricted_suggestion") continue;
    needs.set(item.instance, (needs.get(item.instance) || 0) + 1);
  }
  const awaiting = app.awaiting || {};
  const info = (org && org.instances) || {};
  const node = (name) => {
    const i = live.get(name) || null;
    const waits = Object.prototype.hasOwnProperty.call(awaiting, name) ? awaiting[name] : null;
    const data = Object.hasOwn(info, name) ? info[name] || {} : {};
    const manager = i && live.get(data.reports_to);
    return { name, i, info: data, ...(manager && manager !== i ? { manager } : {}), state: orgState(i, (app.exec || {})[name], waits, needs.get(name) || 0) };
  };
  const counts = (nodes) => {
    const c = {};
    for (const n of nodes) c[n.state] = (c[n.state] || 0) + 1;
    return ORG_STATES.filter((s) => c[s]).map((s) => [s, c[s]]);
  };
  const general = ((org && org.general) || []).filter((n) => live.has(n));
  const teams = ((org && org.teams) || []).map((team) => {
    const nodes = (team.members || []).map(node);
    return { name: team.name, description: team.description || "", nodes, counts: counts(nodes) };
  });
  const placed = new Set([...general, ...teams.flatMap((team) => team.nodes.map((n) => n.name))]);
  const rest = (app.instances || []).filter((i) => !placed.has(i.name)).map((i) => node(i.name));
  const all = (app.instances || []).map((i) => node(i.name));
  return { top: general.map(node), teams, rest: { nodes: rest, counts: counts(rest) }, total: all.length, counts: counts(all) };
}

/** The states in a group, most pressing first, with how many are in each (the canvas's bar shows it too). */
export function OrgSummary({ counts }) {
  return html`<ul class="org-counts">${counts.map(([s, n]) => html`<li key=${s} class=${`org-count st-${s}`}>
    <span class=${`dot ${DOT[s]}`} aria-hidden="true"></span>${n} ${to(s)}</li>`)}</ul>`;
}

/** #1918: what an instance is sending now, in words — the canvas's live traffic for the list (and a screen reader). */
const KIND_WORD = { task: "delegate_task", report: "report_result", query: "request_information", update: "send_to_instance", send: "send_to_instance", broadcast: "broadcast" };
function Sending({ list }) {
  return html`<p class="org-sending"><span class="muted">${to("sending")}</span> ${list.map((s, i) => html`<span key=${s.key} class=${`org-send k-${s.kind}`}>${i ? ", " : ""}${KIND_WORD[s.kind] || s.kind} → ${s.to}${s.working ? ` ${to("workingNote")}` : s.queued ? ` ${to("queuedNote")}` : ""}</span>`)}</p>`;
}

function OrgNodes({ rows, sending, nested = false }) {
  return html`<ul class=${nested ? "org-nodes org-reports" : "org-nodes"}>${rows.map(({ item, children }) =>
    html`<${Node} key=${item.name} n=${item} sending=${sending} children=${children} />`)}</ul>`;
}

function Node({ n, sending, children = [] }) {
  // The public Office drawing also imports this module. Only the authenticated
  // dashboard supplies the CLI picker artwork through chat boot.
  const Mark = appStore.get().cliProductMark;
  const outgoing = sending?.get(n.name);
  const alias = n.i && typeof n.i.display_name === "string" && n.i.display_name.trim() && n.i.display_name.trim() !== n.name ? n.i.display_name.trim() : "";
  const thread = n.info.thread;
  const model = n.i && n.i.model ? modelText(n.i) : "";
  return html`<li class=${`org-node st-${n.state}`}>
    <div class="org-node-head">
      <span class=${`dot ${DOT[n.state]}`} aria-hidden="true"></span>
      <span class="org-names">${alias ? html`<strong class="org-alias">${alias}</strong><span class="org-name mono">${n.name}</span>`
        : html`<strong class="org-name mono">${n.name}</strong>`}</span>
      <span class=${`org-state st-${n.state}`}>${to(n.state)}</span>
    </div>
    ${n.info.description ? html`<p class="org-desc" title=${n.info.description}>${n.info.description}</p>` : null}
    ${n.manager ? html`<p class="muted org-manager">${to("reportsTo", namesOf(n.manager).primary)}</p>` : null}
    ${outgoing?.length ? html`<${Sending} list=${outgoing} />` : null}
    ${n.i ? html`<div class="org-meta">${n.i.backend ? html`<span class="org-chip">${Mark ? html`<${Mark} id=${n.i.backend} size=${14} />` : null}${backendLabel(n.i.backend)}</span>` : null}
      ${n.i.cli_adapter === "acp" ? html`<span class="org-chip" title=${acpText("badgeTitle")}>${acpText("badge")}</span>` : null}
      ${model ? html`<span class="org-model mono" title=${model}>${model}</span>` : null}
      ${n.info.classic ? html`<span class="org-chip">${to("classic")}</span>` : null}</div>` : null}
    ${n.i?.model_observation?.active ? html`<p class="note model-switch" role="status">${modelSwitchText(n.i.model_observation.active)}</p>` : null}
    ${n.i || thread ? html`<div class="org-links">
      ${thread ? html`<a class="org-link" href=${thread.url} target="_blank" rel="noopener noreferrer">
        <${Icon} name="external" size=${14} />${to(`thread_${thread.platform}`)}<span class="sr-only"> ${to("newTab")}</span></a>` : null}
      ${n.i ? html`<a class="org-link" href=${chatPath(n.name)}><${Icon} name="chat" size=${14} />${to("openChat")}</a>` : null}
    </div>` : null}
    ${children.length ? html`<${OrgNodes} rows=${children} sending=${sending} nested=${true} />` : null}
  </li>`;
}

function Team({ id, name, description, nodes, counts, icon, sending }) {
  const { roots } = reportingTree(nodes, (n) => n.name, (n) => n.manager?.name);
  return html`<section class="org-team" aria-labelledby=${id}>
    <header class="org-team-head">
      <h3 id=${id}><${Icon} name=${icon} size=${16} /><span>${name}</span></h3>
      ${description ? html`<p class="org-team-desc">${description}</p>` : null}
      <div class="org-team-sub"><span class="muted">${count("member", "members", nodes.length)}</span><${OrgSummary} counts=${counts} /></div>
    </header>
    <${OrgNodes} rows=${roots} sending=${sending} />
  </section>`;
}

/**
 * The chart as a list. `org`: what /ui/org answered (the Fleet panel's loader); `app`: the app store. #1918: `bare` when
 * the canvas's bar (fleet-canvas.js) already shows the count and the states; `sending` what each instance is sending
 * now (name → list), null when Live is off.
 */
export function OrgChart({ org, app, bare = false, sending = null }) {
  if (!app.ready) return html`<${Skeleton} lines=${4} />`;
  const view = buildOrgView(org, app);
  if (!view.total) return html`<${Empty} icon="team" title=${to("empty")} hint=${to("emptyHint")} />`;
  return html`<div class="org">
    ${bare ? null : html`<div class="list-head org-head"><span>${count("instance", "instances", view.total)}</span><${OrgSummary} counts=${view.counts} /></div>`}
    ${view.top.length ? html`<section class="org-top" aria-labelledby="org-general">
      <h3 id="org-general" class="sr-only">${to("general")}</h3>
      <ul class="org-nodes">${view.top.map((n) => html`<${Node} key=${n.name} n=${n} sending=${sending} />`)}</ul>
    </section>` : null}
    ${view.teams.length ? null : html`<p class="note org-note">${to("noTeams")}</p>`}
    <div class="org-teams">
      ${view.teams.map((team, k) => html`<${Team} key=${team.name} id=${`org-team-${k}`} icon="team" sending=${sending} ...${team} />`)}
      ${view.rest.nodes.length ? html`<${Team} id="org-rest" icon="fleet" name=${to("unteamed")} description="" sending=${sending} ...${view.rest} />` : null}
    </div>
  </div>`;
}
