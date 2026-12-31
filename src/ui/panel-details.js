import { NativePaneRecovery } from "./native-pane-recovery.js";
import { modelSwitchText, modelName, observationLabel } from "/assets/model-observation.js";
// #1523 N2 (§3.3, Q1 = B): Details — "the Fleet side of one instance", at /ui/fleet/agent/<name>. Behind the session
// gate (/ui/js/). What it holds:
// - runtime and recent activity (what Chat's details dialog showed, now a page);
// - a read-only config summary — directory, binding, tags, description — in the Overview;
// - "Details & settings" — the settings of that agent beside it, by category (agent-details-settings.js), with
//   Settings' own staged Apply and confirmations;
// - the instance's actions (⋯), carried over with their calls and confirmations, none new: start / restart / stop (Chat's
//   ⋯), pause / wake (Settings' agent row). Deletion stays where it already lives (Chat's ⋯, Settings).
// One read of /ui/instance/<name> when it opens (#1374: nothing recurring); the live status is the app's.
import { html, useEffect, useLayoutEffect, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { appStore, useStore } from "/assets/app-store.js";
import { useLease } from "/assets/app-ctx.js";
import * as paneContext from "/assets/app-ctx.js";
import { PanelHeader, setTitle, statusClass, statusLabel, openDrawer } from "/assets/app-shell.js";
import { navigate } from "/assets/app-nav.js";
import { chatPath, detailsPath } from "/assets/app-route.js";
import { InstanceSwitch } from "/assets/instance-switch.js";
import { AgentSheetButton, usePhone } from "/assets/agent-sheet.js";
import { backendLabel, modelText, namesOf, supportsInstanceFeature } from "/assets/instance-nav.js";
import { contextWindowLines, nearAutocompact } from "/assets/context-window.js";
import { effortDefault } from "/assets/effort-shown.js";
import { HeaderTools } from "/assets/header-tools.js";
import { Menu } from "/assets/ui-menu.js";
import { themeMenuItems, themesStore } from "/assets/app-themes.js";
import { colorMenuItem } from "/assets/identity-color.js";
import { IdentityCard, useCard } from "/assets/identity-card.js";
import { AgentWidget, instanceBinds, widgetFor } from "/assets/agent-widget.js";
import { Empty, ErrorState, Skeleton } from "/assets/ui-states.js";
import { toast } from "/assets/ui-toast.js";
import "/assets/chat-strings.js";
import { api } from "./settings-confirm.js";
import { confirmStopAgent } from "./stop-agent.js";   // S-1552
import { InstanceBoardWork } from "./fleet-task-work.js";
import { Icon } from "/assets/ui-icons.js";
import { AgentCategoryNav, AgentPageHead, AgentSettingsPanels, agentKind, categoryFromSearch, useAgentSettings } from "./agent-details-settings.js";
import { ContactPermissionsPanel } from "./contact-permissions.js";
import { WhoCanUsePanel } from "./agent-who-can-use.js";
import "./agent-page-strings.js";
import { pt } from "./agent-page-strings.js";
import { timeText } from "/assets/clock-text.js";

// Local registration also works when this lazy page is paired with retained string modules.
register("agentNavigation", { en: { backToChat: "Back to chat" }, "zh-TW": { backToChat: "回到聊天" } });
import { modeFieldLabel, modeText } from "./adapter-mode.js";
register("agentPage", {
  en: {
    near: "Near limit", full: "At limit", over: "Over limit",
    guideNear: "Near the recommended size", guideFull: "At the recommended size", guideOver: "Over the recommended size",
    guide: "Recommended", shared: "Project total", lines: "{0} lines", chars: "{0} characters",
    missing: "Some instructions may be left out. Shorten the file or move details to a separate note.",
    skipped: "OpenCode skips this entire file. Make it smaller to load it.",
    advice: "Kiro still loads the full text at this threshold.",
    incomplete: "Some files couldn't be read, so limits and the total may be incomplete.",
    sizes: "Sizes are in bytes (B) and include the instructions AgEnD adds. Files without a known limit show only their size.",
    soulFile: "soul.md", onDemand: "Read on request",
    loadedTruncatesAgy: "Antigravity reads only the first {0} of each rules file; the rest is cut off. Shorten it, or move details into skills. " },
  "zh-TW": {
    near: "接近上限", full: "達到上限", over: "超過上限",
    guideNear: "接近建議值", guideFull: "達到建議值", guideOver: "超過建議值",
    guide: "建議值", shared: "專案合計", lines: "{0} 行", chars: "{0} 個字元",
    missing: "部分指示可能不會載入。請縮短檔案，或把細節移到另一份筆記。",
    skipped: "OpenCode 會略過整份檔案。請把檔案縮小，它才會被載入。",
    advice: "達到這個建議值時，Kiro 仍會載入全文。",
    incomplete: "有些檔案無法讀取，所以上限和合計可能不完整。",
    sizes: "大小以位元組（B）計，包含 AgEnD 加上的指示。上限不明的檔案只顯示大小。",
    soulFile: "soul.md", onDemand: "需要時才讀取",
    loadedTruncatesAgy: "Antigravity 每個規則檔只讀前 {0}，後面的內容會被截掉。請縮短，或把細節移到 skill。" },
});

// M-4327: the name this page shows for the agent — its chat header's: a Windows agent's display name, else the
// person's names choice. Kept here, not exported from instance-nav.js: a tab opened before an upgrade still has the
// older instance-nav.js, and a page loaded later may take only what that one has (chat-stale-shell-3052).
const shownName = (it, name) => !it ? name : it.runtime === "windows" ? (typeof it.display_name === "string" && it.display_name.trim()) || name
  : namesOf(it).primary || name;

export function DetailsPanel({ route, navKey }) {
  const pane = paneContext.usePane?.();
  const app = useStore(appStore);
  const name = route.instance;
  const inst = app.instances.find((i) => i.name === name) || null;
  const shown = shownName(inst, name);
  useEffect(() => { if (pane?.focused !== false) setTitle(`${shown} · ${t("app.details")}`); }, [shown, navKey, pane?.focused]);
  if (!app.ready) return html`<div data-effect-panel="details" class="panel p-details"><${PanelHeader} title=${name} /><div data-trust="panel-content" class="panel-body"><${Skeleton} lines=${6} /></div></div>`;
  if (!inst) {
    return html`<div data-effect-panel="details" class="panel p-details"><${PanelHeader} title=${name} />
      <div data-trust="panel-content" class="panel-body center"><${Empty} icon="alert" title=${t("chat.notFound", name)} hint=${t("chat.notFoundHint")}
        action=${html`<button type="button" class="btn only-narrow" onClick=${openDrawer}>${t("chat.backToList")}</button>`} /></div></div>`;
  }
  return html`<${DetailsView} key=${name} name=${name} inst=${inst} navKey=${navKey} exec=${app.exec[name]}
    awaiting=${Object.prototype.hasOwnProperty.call(app.awaiting, name) ? app.awaiting[name] : null} />`;
}

function DetailsView({ name, inst, navKey, exec, awaiting }) {
  const phone = usePhone();   // M-3166 PR 5: a phone's header is "← name ● ⋯" (the ⋯ sheet holds the rest)
  const pane = paneContext.usePane?.();
  useStore(themesStore);   // #1629: Lock / Unlock follows the themes as read
  const lease = useLease(`details:${name}`);
  // #1629 r4 §1: the identity card at the top, read when the status frame's card_v moves.
  const card = useCard(name, inst.card_v);
  const [d, setD] = useState(null);
  const observed = Object.prototype.hasOwnProperty.call(inst, "model_observation") ? inst.model_observation : d?.model_observation;
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState("");
  const body = useRef(null);
  // the category the address names (`?cat=`); none is Overview on a wide screen, the list of categories on a phone.
  const [opened, setOpened] = useState(false);
  const [dirty, setDirty] = useState(() => new Set());
  const kind = agentKind(d, inst);
  const cat = categoryFromSearch(kind, pane?.search);
  const shownCat = cat || "overview";
  useEffect(() => { if (d && cat && cat !== "overview") setOpened(true); }, [!!d, cat]);
  const sess = useAgentSettings({ name, lease, enabled: opened, navKey });
  const onDirty = (next) => setDirty((cur) => (cur.size === next.size && [...cur].every((c) => next.has(c)) ? cur : next));
  // Each read is numbered: only the latest one (on this page) may set what is shown — a Retry still on its way never
  // overwrites a newer answer, failed or not (#1561 review).
  const reads = useRef(0);
  const load = async () => {
    const mine = ++reads.current;
    const current = () => lease.current() && reads.current === mine;
    try {
      const r = await lease.fetch(`/ui/instance/${encodeURIComponent(name)}`, { headers: { "Content-Type": "application/json" } });
      if (!current()) return;
      const j = await r.json();
      if (!current()) return;
      if (!r.ok) { setFailed(true); return; }
      setFailed(false); setD(j);
    } catch { if (current()) setFailed(true); }
  };
  useEffect(() => { load(); }, [lease]);
  // Bars are sized after they are drawn, through the CSSOM (never a style attribute, #1300).
  useLayoutEffect(() => { if (body.current) for (const f of body.current.querySelectorAll(".progress-fill[data-pct]")) f.style.width = `${f.dataset.pct}%`; });

  // ── Actions: the existing calls, one at a time ──
  const act = async (key, work) => {
    if (busy) return;
    setBusy(key);
    try { await work(); } finally { if (lease.current()) setBusy(""); }
  };
  const lifecycle = (verb) => act(verb, async () => {
    let r;
    try { const res = await fetch(`/ui/${verb}/${encodeURIComponent(name)}`, { method: "POST", headers: { "Content-Type": "application/json" } }); r = await res.json(); }
    catch (err) { r = { error: err && err.message ? err.message : t("chat.disconnected") }; }
    if (r && r.error) toast(r.error, false);
    else if (r && r.held) toast(r.message);
    else toast(t(verb === "start" ? "chat.started" : verb === "stop" ? "chat.stoppedInst" : "chat.restarted", name));
  });
  // S-1552: asked first, as in Settings. The page may have moved to another agent while the question was open.
  const stopAgent = async () => { if (await confirmStopAgent(shownName(inst, name)) && lease.current()) await lifecycle("stop"); };
  const pauseWake = (verb) => act(verb, async () => {
    const res = await api(`/api/settings/instances/${encodeURIComponent(name)}/${verb}`, { method: "POST" }).catch(() => ({ ok: false, body: {} }));
    if (!res.ok) toast((res.body && res.body.error) || t("chat.dActionFailed"), false);
    else if (res.body && res.body.held) toast(res.body.message);
    else toast(t(verb === "pause" ? "chat.dPaused" : "chat.dWoken", name));
  });
  // A ClassicBot room (classicBot.yaml) keeps Classic's split: its own Settings dialog, and only the actions Settings'
  // Classic rows have (pause / wake) — never the fleet agent's (#1561 review).
  const classic = !!(d && d.kind === "classic");
  const st = inst.status;
  // Until its read is in, the page does not know which kind it is: no actions yet (only Edit is offered once known).
  const items = !d ? [] : classic ? [
    st === "running" ? { key: "pause", label: t("chat.dPause"), icon: "pause", disabled: !!busy, onSelect: () => pauseWake("pause") } : null,
    st === "paused" ? { key: "wake", label: t("chat.dWake"), icon: "play", disabled: !!busy, onSelect: () => pauseWake("wake") } : null,
    colorMenuItem(name, inst),   // #1958
    ...themeMenuItems(name),   // #1629
  ] : [
    st === "running" ? null : st === "paused" ? null : { key: "start", label: t("chat.start"), icon: "play", disabled: !!busy, onSelect: () => lifecycle("start") },
    st === "running" ? { key: "restart", label: t("chat.restart"), icon: "restart", disabled: !!busy, onSelect: () => lifecycle("restart") } : null,
    st === "running" ? { key: "stop", label: t("chat.stopInstance"), icon: "stop", disabled: !!busy, onSelect: stopAgent } : null,
    st === "running" ? { key: "pause", label: t("chat.dPause"), icon: "pause", disabled: !!busy, onSelect: () => pauseWake("pause") } : null,
    st === "paused" ? { key: "wake", label: t("chat.dWake"), icon: "play", disabled: !!busy, onSelect: () => pauseWake("wake") } : null,
    colorMenuItem(name, inst),   // #1958: its identity colour (the public link too)
    // #1629: a person's Lock and Reset of this agent's own web theme (not over the public link).
    ...themeMenuItems(name),
  ];

  const cls = statusClass(inst, exec, awaiting);
  // On a phone the header shows only the dot (the name needs the room): the word is in `title` and the accessible name.
  const statusText = statusLabel(inst, exec, awaiting);
  const sub = html`<span class="status" role="img" title=${statusText} aria-label=${statusText}><span class=${`dot ${cls}`} aria-hidden="true"></span><span class="status-text">${statusText}</span></span>`;
  const src = (s) => (s === "instance" ? ` ${t("chat.configured")}` : s === "fleet-default" ? ` ${t("chat.fleetDefault")}` : "");
  const bar = (pct, level) => html`<span class="progress-bar"><span class=${`progress-fill${level ? ` ${level}` : ""}`} data-pct=${Math.max(0, Math.min(Number(pct) || 0, 100))}></span></span>`;
  const row = (k, v) => html`<div class="kv"><span class="k">${k}</span><span class="v">${v}</span></div>`;
  // Exact counts distinguish a full file from a single byte past the limit.
  const bytes = n => n.toLocaleString() + " B";
  const loaded = f => {
    if (!Array.isArray(f?.files) || (!f.incomplete && !f.files.length && f.soulBytes == null)) return null;
    const budgets = f.files.flatMap(x => x.budgets || []);
    const format = (unit, n) => unit === "bytes" ? bytes(n) : pt(unit, n.toLocaleString());
    const guideStatus = { near: "guideNear", full: "guideFull", over: "guideOver" };
    const meter = b => html`<span class=${b.status === "ok" ? "" : "warn"} data-over=${b.status === "over" ? "1" : undefined}>
      ${b.effect === "guide" ? pt("guide") : ""} ${format(b.unit, b.used)} / ${format(b.unit, b.max)}
      ${b.status === "ok" ? "" : " · " + pt(b.effect === "guide" ? guideStatus[b.status] : b.status)}</span>`;
    const over = budgets.find(b => b.status === "over");
    return html`<section class="card d-loaded" data-instruction-files>
      <h3>${pt("loadedTitle")}</h3>
      ${f.files.map(x => {
        const limits = (x.budgets || []).filter(b => !b.shared);
        return row(x.kind === "inline" ? x.label : html`<span class="mono">${x.label}</span>`,
          x.includedIn ? html`<span class="muted" data-included-in=${x.includedIn}>${pt("loadedIncluded", x.includedIn, bytes(x.bytes))}</span>`
            : html`<span class="d-measures">${limits.some(b => b.unit === "bytes") ? null : bytes(x.bytes)}${limits.map(meter)}</span>`);
      })}
      ${budgets.filter(b => b.shared).map(b => row(pt("shared"), meter(b)))}
      <div class="kv d-loaded-total"><span class="k">${pt("loadedTotal")}</span><span class="v">${bytes(f.total)}</span></div>
      ${f.incomplete && html`<p class="note warn" role="status">${pt("incomplete")}</p>`}
      ${over && html`<p class="note warn" role="status" data-instruction-warning>${over.effect === "guide" ? pt("advice")
        : over.effect === "skip" ? pt("skipped") : d.backend === "antigravity" ? pt("loadedTruncatesAgy", bytes(over.max)) : pt("missing")}</p>`}
      <p class="note">${pt("sizes")}</p>
      ${f.soulBytes != null && row(pt("onDemand"), html`<span class="mono">${pt("soulFile")}</span> · ${bytes(f.soulBytes)}`)}
    </section>`;
  };
  let content;
  if (failed) content = html`<${ErrorState} message=${t("chat.loadFailed")} onRetry=${load} />`;
  else if (!d) content = html`<${Skeleton} lines=${6} />`;
  else {
    const sl = d.statusline || {}, cost = sl.cost?.total_cost_usd ?? 0, ctx = d.context_pct;
    // M-4428: the bar is amber at 85 % of where Claude last compacted on its own; with no such point, past 80 % of the window.
    const ctxWarn = ctx != null && (d.autocompact_seen > 0 ? nearAutocompact(d) : ctx > 80);
    const rl5 = sl.rate_limits?.five_hour?.used_percentage ?? 0, rl7 = sl.rate_limits?.seven_day?.used_percentage ?? 0;
    // Where it is bound, as the fleet resolves it: no channel_id is the first connection (said so); "web only" only
    // when the fleet has no connection at all (#1561 review).
    const b = d.binding || {};
    const conn = b.channel_id ? (b.implicit ? t("chat.dBindingDefault", b.channel_id) : b.channel_id) : null;
    const binding = d.room ? t("chat.dBindingRoom", d.room.name, d.room.adapter_id || t("chat.dPrimary"))
      : !conn ? t("chat.dBindingNone")
      : b.general_topic ? t("chat.dBindingGeneral", conn)
      : b.topic_id ? t("chat.dBindingTopic", conn, b.topic_id)
      : t("chat.dBindingNoTopic", conn);
    content = html`<section class="card d-config"><h3>${t("chat.dConfig")}</h3>
        ${row(t("chat.dDisplay"), d.display_name || "--")}
        ${row(t("chat.dDescription"), d.description || "--")}
        ${d.working_directory ? row(t("chat.dDirectory"), html`<span class="mono">${d.working_directory}</span>`) : null}
        ${row(t("chat.dBinding"), binding)}
        ${row(t("chat.dTags"), Array.isArray(d.tags) && d.tags.length ? html`<span class="d-tags">${d.tags.map((x) => html`<span key=${x} class="tag">${x}</span>`)}</span>` : "--")}</section>
      <section class="card"><h3>${t("chat.dRuntime")}</h3>
        ${row(t("chat.dBackend"), d.backend || "--")}
        ${inst.cli_adapter === "acp" ? row(modeFieldLabel(), modeText(inst)) : null}
        ${row(observed ? observationLabel("selection") : t("chat.dModel"), observed ? modelName(observed.session) || observationLabel("unresolved") : `${(d.model && modelText(d)) || sl.model?.display_name || "--"}${d.model_source === "live" ? "" : src(d.model_source)}`)}
        ${observed ? html`${row(observationLabel("configured"), modelName(observed.configured) || observationLabel("unresolved"))}
          ${row(observationLabel("served"), modelName(observed.lastServed) || observationLabel("unresolved"))}
          ${observed.active ? html`<p class="note model-switch" role="status">${modelSwitchText(observed.active)}</p>` : null}` : null}
        ${d.effort ? row(t("chat.dEffort"), `${d.effort}${src(d.effort_source)}`)
          : d.effort_observed ? row(t("chat.dEffort"), effortDefault(d.effort_observed)) : null}
        ${row(t("chat.dCost"), `$${cost.toFixed(2)} ${t("chat.dCostNote")}`)}
        ${row(t("chat.dContext"), html`<span class="pct">${ctx != null ? `${Math.round(ctx)}%` : "--"}</span>${ctx != null ? bar(ctx, ctxWarn ? "warn" : "") : null}`)}
        ${(() => { const lines = contextWindowLines(d, backendLabel(d.backend)); // M-4428: the window, and where it last compacted
          return lines.length ? html`<p class="note d-ctx-window" data-ctx-window>${lines.map((l, i) => html`${i ? html`<br />` : null}${l}`)}</p>` : null; })()}
        ${row(t("chat.dRate5"), html`<span class="pct">${Math.round(rl5)}%</span>${bar(rl5, rl5 > 90 ? "error" : rl5 > 70 ? "warn" : "")}`)}
        ${row(t("chat.dRate7"), html`<span class="pct">${Math.round(rl7)}%</span>${bar(rl7, rl7 > 90 ? "error" : rl7 > 70 ? "warn" : "")}`)}</section>
      ${loaded(d.instruction_files)}
      <${InstanceBoardWork} name=${name} onOpen=${(id) => navigate(`/ui/fleet?card=${encodeURIComponent(id)}`)} />
      <section class="card"><h3>${t("chat.dActivity")}</h3>${d.recent_activity?.length ? d.recent_activity.map((a, i) => html`<div key=${i} class="activity">
        <span class="mono muted">${a.timestamp ? timeText(`${a.timestamp.replace(" ", "T")}Z`, { hour: "2-digit", minute: "2-digit" }, []) : ""}</span>
        <span class="ev">${a.event}</span> ${a.summary || ""}</div>`) : html`<p class="note">${t("chat.dNoActivity")}</p>`}</section>`;
  }
  const actions = items.filter((i) => i && ["start", "restart", "stop", "pause", "wake"].includes(i.key));
  const backToChat = { path: chatPath(name), label: t("agentNavigation.backToChat") };
  const followBack = (event) => {
    if (!pane?.navigate || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault(); pane.navigate(backToChat.path);
  };
  const backLink = () => html`<a class="icon-btn agent-back-chat" href=${backToChat.path} aria-label=${backToChat.label} title=${backToChat.label} onClick=${followBack}><${Icon} name="close" /></a>`;
  const overview = html`<${NativePaneRecovery} name=${name} inst=${inst} lease=${lease} />${busy ? html`<p class="note" role="status">${t("chat.dWorking")}</p>` : null}<${IdentityCard} name=${name} card=${card} />
      <${AgentWidget} slot="details" widget=${widgetFor(name, "details")} binds=${instanceBinds(inst, exec, awaiting)} />${content}
      ${actions.length ? html`<section class="card d-actions"><h3>${pt("actions")}</h3><div class="field-row">${actions.map((i) => html`<button key=${i.key} type="button" class="btn btn-sm" disabled=${i.disabled} onClick=${i.onSelect}>${i.label}</button>`)}</div>
        <p class="note">${pt("actionsNote")}</p></section>` : null}`;
  const Pending = sess.mod && sess.mod.PendingBar, OpCard = sess.mod && sess.mod.OperationCard;
  return html`<div data-effect-panel="details" class="panel p-details p-settings p-agent-page" data-view=${cat ? "section" : "index"}>
    <${PanelHeader} title=${shownName(inst, name)} sub=${sub} pageControls=${{ navKey, usage: supportsInstanceFeature(inst, "usage") }} pageActions=${items} nav=${html`<${InstanceSwitch} name=${name} instance=${inst} current="details" />`}><${HeaderTools} navKey=${navKey} usage=${supportsInstanceFeature(inst, "usage")} /><${Menu} items=${items} label=${t("app.more")} />${phone ? html`<${AgentSheetButton} name=${name} inst=${inst} current="details" items=${items} navKey=${navKey} />` : null}</${PanelHeader}>
    <${AgentCategoryNav} name=${name} kind=${kind} cat=${shownCat} dirty=${dirty}>${!cat ? html`<div class="only-narrow"><div class="s-row agent-settings-index-return"><h2>${pt("title")}</h2>${backLink()}</div></div>` : null}</${AgentCategoryNav}>
    <div data-trust="panel-content" class="panel-body"><div class="col" ref=${body}>
      <div class="s-row agent-settings-heading"><a class="s-back" href=${detailsPath(name)}><${Icon} name="back" size=${16} /><span>${t("app.details")}</span></a><${AgentPageHead} name=${name} kind=${kind} cat=${shownCat} inst=${inst} />${backLink()}</div>
      ${OpCard && sess.op ? html`<${OpCard} op=${sess.op} schema=${sess.data && sess.data.schema} />` : null}
      <div class="s-section-layout" data-agent-category=${shownCat}>
        <div class="ap-panel" id=${pane ? `pane-${pane.id}-ap-panel-overview` : "ap-panel-overview"} hidden=${shownCat !== "overview"}>${overview}</div>
        ${opened ? html`<${AgentSettingsPanels} name=${name} kind=${kind} cat=${shownCat} sess=${sess} onDirty=${onDirty} />` : null}
        ${shownCat === "access" ? html`<div class="ap-panel" id=${pane ? `pane-${pane.id}-ap-panel-access` : "ap-panel-access"}><${WhoCanUsePanel} key=${name} name=${name} display=${inst && inst.display_name} /></div>` : null}
        ${shownCat === "permissions" ? html`<div class="ap-panel" id=${pane ? `pane-${pane.id}-ap-panel-permissions` : "ap-panel-permissions"}><${ContactPermissionsPanel} key=${name} name=${name} /></div>` : null}
      </div></div></div>
    ${sess.staged.size && Pending ? html`<${Pending} staged=${sess.staged} busy=${!!sess.op && ["writing", "posting", "watching"].includes(sess.op.phase)} onApply=${sess.apply} onDiscard=${sess.discard} section="agents" />` : null}
  </div>`;
}
DetailsPanel.workspaceVersion = 1;
