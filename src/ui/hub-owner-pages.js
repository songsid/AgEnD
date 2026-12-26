// M-4849 W2-9: lazy owner / exposures / person pages — defers owner management, grants, pairings and person UI from Hub chat cold boot.
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { lang, register, t } from "/assets/app-i18n.js";
import { useStore } from "/assets/app-store.js";
import { navStore } from "/assets/app-nav.js";
import { PanelHeader } from "/assets/hub-shell.js";
import { Icon } from "/assets/ui-icons.js";
import { Menu } from "/assets/ui-menu.js";
import { Dialog } from "/assets/ui-dialog.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { ErrorState, Skeleton } from "/assets/ui-states.js";
import { PageHead } from "/assets/page-head.js";
import { dateTimeText, timeText } from "/assets/clock-text.js";
import { compareGroups, hubClient } from "./hub-client.js";
import { hw } from "./hub-strings.js";
import { hc } from "./hub-chat-strings.js";
import { hroom } from "./hub-room-strings.js";
import { ha as hApps } from "./hub-ai-apps-strings.js";
import { hg } from "./hub-grant-strings.js";
import { ho, linkHubOwnerCss } from "./hub-owner-strings.js";
import { personLink, personTarget, personText } from "./hub-person.js";
import { OwnedFleetRevoke } from "./hub-quick-pairing.js";
import { AgentTest, useTestResults } from "./hub-test-question.js";
import * as panelHub from "./panel-hub.js";

const Avatar = (props) => html`<${panelHub.Avatar} ...${props} />`;
const LazyRoomPart = (props) => html`<${panelHub.LazyRoomPart} ...${props} />`;
const PageHold = (props) => html`<${panelHub.PageHold} ...${props} />`;
const dateOnly = (...a) => panelHub.dateOnly(...a);
const daysLeft = (...a) => panelHub.daysLeft(...a);
const errText = (...a) => panelHub.errText(...a);
const hoa = (...a) => panelHub.hoa(...a);
const openDirectChat = (...a) => panelHub.openDirectChat(...a);
const pointer = (...a) => panelHub.pointer(...a);
const roomPath = (...a) => panelHub.roomPath(...a);
const roomsLive = (...a) => panelHub.roomsLive(...a);
const useRead = (...a) => panelHub.useRead(...a);
const useSession = (...a) => panelHub.useSession(...a);
const when = (...a) => panelHub.when(...a);
const MY_AGENTS_PATH = "/ui/hub/exposures";
const AI_APPS_PATH = "/ui/hub/exposures?section=ai-apps";

function ownerMessageTime(ms) {
  const date = new Date(ms), now = new Date();
  return dateTimeText(ms, {
    hour: "numeric", minute: "2-digit",
    ...(date.toDateString() === now.toDateString() ? {} : {
      month: "numeric", day: "numeric",
      ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    }),
  });
}
function ownerLogTime(ms) {
  const date = new Date(ms), now = new Date();
  if (date.toDateString() === now.toDateString()) return dateTimeText(ms, { hour: "numeric", minute: "2-digit" });
  return dateTimeText(ms, { month: "numeric", day: "numeric", ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}
function ownerMessageDetails(row) {
  const answer = row.kind.endsWith("answer"), group = row.kind.startsWith("room-");
  const kind = group ? hroom(answer ? "agentRoomAnswer" : "agentRoomPost") : hroom(answer ? "agentDirectAnswer" : "agentDirectPost");
  const location = group ? "" : row.recipient || hroom("agentRecipient");
  return [kind, location].filter(Boolean).join(" · ");
}
function ownerConversationLabel(row) {
  return row.preview?.kind === "unavailable" && !row.roomTitle && row.conversationNumber
    ? hroom("agentConversation", row.conversationNumber) : "";
}
function ownerMessageText(row) {
  if (row.preview?.kind === "text") return row.preview.text;
  return hroom({
    attachment: "agentPreviewAttachment", removed: "agentPreviewRemoved", empty: "agentPreviewEmpty",
  }[row.preview?.kind] || "agentPreviewUnavailable");
}
function ownerMessageHead(row, showPreview) {
  const group = row.kind.startsWith("room-"), answer = row.kind.endsWith("answer");
  const kind = hroom(group ? (answer ? "agentRoomAnswer" : "agentRoomPost") : (answer ? "agentDirectAnswer" : "agentDirectPost"));
  const where = group ? (showPreview && row.roomTitle) || "" : row.recipient || hroom("agentRecipient");
  return [ownerLogTime(row.at), row.agent || hroom("unknownAgent"), kind, where].filter(Boolean);
}
function ownerMessagePreview(row, showPreview) {
  const kind = row.preview?.kind;
  return !showPreview || !kind || kind === "unavailable" ? "" : ownerMessageText(row);
}

export function OwnerAgentMessages({ client, scope, showPreview }) {
  const generation = useRef(0), acting = useRef(false), conversations = useRef(new Map());
  const [page, setPage] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const work = async (run) => {
    if (acting.current) return;
    const version = generation.current, current = () => version === generation.current;
    acting.current = true; setError(null); setBusy(true);
    try { await run(current); }
    finally { if (current()) { acting.current = false; setBusy(false); } }
  };
  const labelConversation = (row) => {
    const key = row.conversationKey;
    if (!key || row.roomTitle || row.preview?.kind !== "unavailable") return row;
    if (!conversations.current.has(key)) conversations.current.set(key, conversations.current.size + 1);
    return { ...row, conversationNumber: conversations.current.get(key) };
  };
  const load = (next = null) => work(async (current) => {
    const result = await client.ownedMessages(next);
    if (!current()) return;
    if (!result.ok) { setError(errText(result)); return; }
    const rows = result.messages.map(labelConversation);
    setPage(old => {
      const messages = next ? old?.messages || [] : [];
      const seen = new Set(messages.map(row => row.id));
      return { messages: [...messages, ...rows.filter(row => !seen.has(row.id))], next: result.next };
    });
  });
  useEffect(() => {
    generation.current++;
    acting.current = false;
    conversations.current.clear();
    setPage(null);
    void load();
    return () => { generation.current++; };
  }, [client, scope]);
  const erase = (row) => work(async (current) => {
    const label = hroom(row.kind.endsWith("answer") ? "deleteAnswer" : "deleteMessage");
    let message = hroom("deleteConfirm");
    if (showPreview) {
      const fresh = await client.ownedMessage(row.id);
      if (!current()) return;
      const { roomTitle, questionAt, preview, ...metadata } = row;
      const target = labelConversation(fresh.ok && fresh.message
        ? fresh.message
        : { ...metadata, preview: { kind: "unavailable" } });
      setPage(previous => previous && { ...previous, messages: previous.messages.map(msg => msg.id === row.id ? target : msg) });
      const heading = [target.agent || hroom("unknownAgent"), ownerMessageDetails(target),
        target.roomTitle || ownerConversationLabel(target)].filter(Boolean).join(" · ");
      message = [heading, ownerMessageText(target),
        target.questionAt == null ? "" : hroom("agentQuestionTime", ownerMessageTime(target.questionAt)),
        ownerMessageTime(target.at), message].filter(Boolean).join("\n\n");
    }
    if (!await confirmDialog({ title: label, message, confirmLabel: label, danger: true }) || !current()) return;
    const result = await client.deleteOwnedMessage(row.id);
    if (!current()) return;
    if (!result.ok) { setError(errText(result)); return; }
    setPage(previous => previous && { ...previous, messages: previous.messages.filter(msg => msg.id !== row.id) });
  });
  const messages = page?.messages || [];
  if (!messages.length && !error && !page?.next) return null;
  return html`<section class="hub-agent-section" aria-labelledby="hub-owned-messages-title">
    <h2 id="hub-owned-messages-title">${hroom("agentMessages")}</h2>
    <div class="card hub-owned-messages"><p class="note">${hroom("agentMessagesLead")}</p>
      ${error ? html`<${ErrorState} message=${error} onRetry=${() => load()} />` : null}
      <div class="hub-rows hub-owned-log">${messages.map(row => {
        const label = hroom(row.kind.endsWith("answer") ? "deleteAnswer" : "deleteMessage");
        const head = ownerMessageHead(row, showPreview), preview = ownerMessagePreview(row, showPreview);
        return html`<div class="s-row hub-row hub-owned-message" key=${row.id}><span class="hub-row-text">
            <span class="hub-owned-message-head" title=${[ownerMessageTime(row.at), ...head.slice(1)].join(" · ")}><span class="note hub-owned-message-time">${head[0]}</span><span class="hub-owned-message-sep"> · </span><span class="hub-owned-message-body"><strong class="hub-owned-message-agent">${head[1]}</strong>${head.length > 2
              ? html`<span class="hub-owned-message-rest"><span class="hub-owned-message-sep"> · </span>${head.slice(2).join(" · ")}</span>` : null}</span></span>
            ${preview ? html`<small class=${row.preview?.kind === "text" ? "hub-owned-message-preview" : "note hub-owned-message-preview"}>${preview}</small>` : null}
          </span>
          <${Menu} cls="agent-menu hub-owned-message-menu" fit=${true} topLayer=${true} label=${label} items=${[{ key: "delete", label, icon: "trash", danger: true, disabled: busy, onSelect: () => erase(row) }]} /></div>`;
      })}</div>
      ${page?.next ? html`<div class="field-row"><button type="button" class="btn btn-sm" disabled=${busy}
        onClick=${() => load(page.next)}>${hroom("agentOlder")}</button></div>` : null}
    </div>
  </section>`;
}

const ownerAskOffered = (s, client) => s?.features?.includes("owner-who-may-ask-v1") === true && client?.ownerWhoMayAskV1 === true;
const agentParam = () => { try { const v = new URLSearchParams(location.search).get("agent"); return v && /^[a-f0-9-]{36}$/.test(v) ? v : null; } catch { return null; } };
const OWNER_DAYS = [1, 7, 30, 90], DAY_MS = 86_400_000;
const ownerDays = (n) => (n === 1 ? hoa("dayOne") : hoa("days", n));
function untilLeft(ms) {
  const mark = "\u0001";
  const [head, tail = ""] = ho("untilLeft", dateOnly(ms), mark).split(mark);
  const open = /[(（]$/.test(head) ? head.slice(-1) : "";
  return html`${open ? head.slice(0, -1) : head}<span class="hub-nowrap">${open}${daysLeft(ms)}${tail}</span>`;
}
register("hubOwnerSilent", {
  en: { line: "Hasn't answered the last {0} questions from Hub rooms, since {1}", oneToOneNone: "No one has asked it one-to-one yet. Questions from rooms aren't listed here." },
  "zh-TW": { line: "從 {1} 起，Hub 房間的最近 {0} 個問題都沒有回答", oneToOneNone: "還沒有人一對一問過它。房間裡的問題不會列在這裡。" },
});
/** S-699: the owner's own line for an agent that leaves room questions unanswered, or null. The Fleet's Needs you says the same. */
const silentNote = (e) => (e?.unanswered?.count > 1 ? t("hubOwnerSilent.line", e.unanswered.count > 99 ? "99+" : e.unanswered.count,
  dateTimeText(new Date(e.unanswered.since), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })) : null);
const stateTag = (state) => state === "published" ? html`<span class="tag ok">${ho("stateShared")}</span>`
  : state === "paused" ? html`<span class="tag warn">${t("hubSharing.paused")}</span>`
  : state === "frozen" ? html`<span class="tag warn">${ho("statePaused")}</span>` : html`<span class="tag">${ho("stateWithdrawn")}</span>`;
const mayAsk = (n) => (n === 0 ? ho("mayAskNone") : n === 1 ? ho("mayAskOne") : ho("mayAsk", n));
const grantSummary = (grants = []) => grants.some(g => ["group", "team"].includes(g.subject?.kind)) ? hoa("count", grants.length) : mayAsk(grants.length);
const fleetShared = (mine) => (Array.isArray(mine) ? mine : []).filter(e => e && e.kind !== "personal")
  .map(e => ({ ...e, grants: (e.grants || []).filter(g => g.exposureRevision === e.revision) }));
const SharedAgentsCrumb = () => html`<a class="hub-crumb" href="/ui/hub/exposures"><${Icon} name="back" size=${14} />${hoa("back")}</a>`;

register("hubAccess", {
  en: { ask:"Ask for access", need:"What do you need?", hint:"Up to 1,000 characters.", send:"Send request",
    declineTitle:"Decline request", confirmDecline:"Decline", declineBody:"Decline the request from {0}? They’ll be notified and can ask again in 24 hours.",
    empty:"Share an agent before allowing access.", duration:"For how long",
    agents:"Choose agents", expiredNotice:"Your request to {0} expired.",
    title:"Access requests", pending:"Requested", allowed:"Allowed", declined:"Declined", expired:"Expired",
    group:"Your group permissions don’t allow you to chat with agents.", limit:"You already have five open requests.",
    cooldown:"You can ask again 24 hours after a decline.", one:"{0} asked for access for 1 day.", many:"{0} asked for access for {1} days.",
    yes:"{0} allowed access to {1}.", no:"{0} declined your request." },
  "zh-TW": { ask:"申請開通", need:"你需要什麼協助？", hint:"最多 1,000 字。", send:"送出申請",
    declineTitle:"拒絕申請", confirmDecline:"拒絕", declineBody:"要拒絕 {0} 的申請嗎？對方會收到通知，24 小時後才能再次申請。",
    empty:"請先分享 Agent，才能開通提問權限。", duration:"開通多久",
    agents:"選擇 Agent", expiredNotice:"你向 {0} 提出的申請已到期。",
    title:"開通申請", pending:"已申請", allowed:"已開通", declined:"已拒絕", expired:"已到期",
    group:"你的群組權限不允許你與 Agent 聊天。", limit:"你已有五筆待回覆的申請。",
    cooldown:"申請遭拒後需等 24 小時才能再次申請。", one:"{0} 申請開通 1 天。", many:"{0} 申請開通 {1} 天。",
    yes:"{0} 已開通 {1} 的提問權限。", no:"{0} 拒絕了你的申請。" },
});
const accessText = (key, ...args) => t("hubAccess." + key, ...args);
const durationField = (days, setDays, label = ho("allowDays")) => html`<label class="field"><span>${label}</span>
  <select value=${String(days)} onChange=${e => setDays(Number(e.target.value))}>
  ${OWNER_DAYS.map(d => html`<option value=${String(d)}>${ownerDays(d)}</option>`)}
  </select></label>`;

function AskAccess({ target, request, refresh }) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [need, setNeed] = useState(""), [days, setDays] = useState(7);
  const count = [...need].length;
  const submit = async () => {
    if (busy || request.reason) return;
    setBusy(true);
    try {
      const result = await hubClient().askAccess({ ...(target.person ? { owner: target.person } : target), days, need: need.trim() });
      if (result.ok) { setOpen(false); setNeed(""); }
      else setError(errText(result));
      await refresh();
    } finally { setBusy(false); }
  };
  return html`<div class="field-row">
    ${request.state ? html`<span role="status" class="tag">${accessText(request.state)}</span>` : null}
    ${request.reason && request.reason !== "pending" ? html`<span class="note">${accessText(request.reason)}</span>` : null}
    ${!request.reason ? html`<button class="btn" type="button" onClick=${() => { setError(""); setOpen(true); }}>${accessText("ask")}</button>` : null}
    ${open && !request.reason ? html`<${Dialog} title=${accessText("ask")} onClose=${() => setOpen(false)}
      actions=${html`<button class="btn" disabled=${busy} onClick=${() => setOpen(false)}>${hw("pickCancel")}</button>
        <button class="btn btn-primary" disabled=${busy || !need.trim() || count > 1000} onClick=${submit}>${accessText("send")}</button>`}>
      <div class="form hub-grant">
        <label class="field"><span>${accessText("need")}</span><textarea rows="5" value=${need} onInput=${e => setNeed(e.target.value)}></textarea>
          <small class="note">${count} / 1,000</small>
          ${count > 1000 ? html`<small class="err" role="alert">${accessText("hint")}</small>` : null}</label>
        ${durationField(days, setDays, accessText("duration"))}
        ${error ? html`<p class="err" role="alert">${error}</p>` : null}
      </div>
    </${Dialog}>` : null}
  </div>`;
}

function AccessNotice({ row, refresh, target }) {
  const card = useRef(null);
  useEffect(() => {
    if (target) card.current?.scrollIntoView?.({ block: "nearest" });
  }, [target]);
  const [choices, setChoices] = useState(null), [days, setDays] = useState(row.days);
  const [picked, setPicked] = useState([]), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const close = () => { setChoices(null); setPicked([]); };
  const act = async action => {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const c = hubClient();
      if (action === "pick") {
        const cat = await c.catalog();
        if (!cat.ok) setError(errText(cat));
        else setChoices(cat.mine.filter(e => e.state === "published"));
        return;
      }
      if (action === "decline" && !await confirmDialog({
        title: accessText("declineTitle"), message: accessText("declineBody", row.name),
        confirmLabel: accessText("confirmDecline"), danger: true,
      })) return;
      const result = await c.decideAccess(row.id, action === "decline" ? { action } :
        { action, days, agents: choices.filter(e => picked.includes(e.id)).map(({ id, revision }) => ({ id, revision })) });
      close();
      if (!result.ok) setError(errText(result));
      await refresh();
    } finally { setBusy(false); }
  };
  const status = row.state === "pending" ? accessText(row.days === 1 ? "one" : "many", row.name, row.days)
    : row.state === "allowed" && row.agents.length ? accessText("yes", row.name, row.agents.join(", "))
    : row.state === "declined" ? accessText("no", row.name) : row.state === "expired" ? accessText("expiredNotice", row.name) : accessText(row.state);
  return html`<article ref=${card} class="card" data-request=${row.id}>
    <strong>${personLink(row.person, row.name)}</strong><p>${status}</p>
    ${error ? html`<p role="alert" class="err">${error}</p>` : null}
    ${row.state === "pending" ? html`<p class="hub-access-need" dir="auto">${row.need}</p>
      <div class="field-row">
        <button class="btn btn-primary" disabled=${busy} onClick=${() => act("pick")}>${ho("allow")}</button>
        <button class="btn" disabled=${busy} onClick=${() => act("decline")}>${accessText("confirmDecline")}</button>
      </div>` : null}
    ${choices ? html`<${Dialog} title=${ho("allowGo")} onClose=${close}
      actions=${html`<button class="btn" disabled=${busy} onClick=${close}>${hw("pickCancel")}</button>
        <button class="btn btn-primary" disabled=${busy || !picked.length} onClick=${() => act("allow")}>${ho("allowGo")}</button>`}>
      <div class="form hub-grant">
        <strong>${row.name} · ${row.login}</strong>
        <p class="hub-access-need" dir="auto">${row.need}</p>
        ${!choices.length ? html`<p>${accessText("empty")}</p><a href=${MY_AGENTS_PATH}>${personText("mine")}</a>` : html`
        <fieldset><legend>${accessText("agents")}</legend>
        ${choices.map(e => html`<label key=${e.id}><input type="checkbox" checked=${picked.includes(e.id)}
          onChange=${ev => setPicked(ev.target.checked ? [...picked, e.id] : picked.filter(id => id !== e.id))} /> ${e.displayName}</label>`)}
        </fieldset>
        ${durationField(days, setDays)}`}
      </div>
    </${Dialog}>` : null}
  </article>`;
}

export function AccessNotices() {
  const [data, refresh] = useRead(() => hubClient().accessRequests(), 30000);
  const target = new URLSearchParams(location.search).get("request");
  const rows = [...(data?.requests || [])].sort((a, b) => Number(b.id === target) - Number(a.id === target));
  if (data?.error) return html`<${ErrorState} message=${data.error} onRetry=${refresh} />`;
  return rows.length ? html`<section class="hub-notices-col"><h3>${accessText("title")}</h3>
    ${rows.map(row => html`<${AccessNotice} key=${row.id} row=${row} target=${row.id === target} refresh=${refresh} />`)}
  </section>` : null;
}

export function PersonPage({ params }) {
  const target = params.get("self") === "1" ? { self: true } : personTarget(params.get("person") || params.get("member"), params.get("group"));
  const [data, retry] = useRead(() => target ? hubClient().personPage(target) : Promise.resolve({ ok: false, code: "not-found" }));
  const [opening, setOpening] = useState(false);
  const [startError, setStartError] = useState("");
  const start = async agent => {
    setStartError(""); setOpening(true);
    try { if (!await openDirectChat(agent, [], roomPath, setStartError)) await retry(); }
    finally { setOpening(false); }
  };
  const chip = (key, yes) => html`<span class=${yes ? "tag ok" : "tag"}>${personText(yes ? key : key + "Off")}</span>`;
  return html`<div class="panel p-hub" data-effect-panel="hub">
    <${PanelHeader} title=${personText("title")} />
    <div data-trust="panel-content" class="panel-body hub-page-body"><div class="col hub-owner hub-person-page">
      <a class="hub-crumb" href="/ui/hub"><${Icon} name="back" size=${14} />${hc("chats")}</a>
      ${data?.error ? html`<${ErrorState} message=${data.error} onRetry=${retry} />` : !data ? html`<${Skeleton} variant="rows" lines=${4} />` : html`
        <section class="card">
          <div class="hub-row s-row"><${Avatar} name=${data.name} size="lg" />
            <div class="hub-row-text"><h2>${data.name}</h2><span class="note">${[data.login, data.department, data.email].filter(Boolean).join(" · ")}</span></div>
          </div>
          <div class="hub-person-connections">${chip("fleet", data.fleetConnected)}${chip("app", data.appConnected)}</div>
          ${data.accessRequest ? html`<${AskAccess} target=${target} request=${data.accessRequest} refresh=${retry} />` : null}
        </section>
        <section class="card"><div class="hub-card-head"><h3>${personText("ask")}</h3>
          ${data.self ? html`<a class="btn btn-sm" href=${MY_AGENTS_PATH}>${personText("mine")}</a>` : null}</div>
          ${startError ? html`<p class="err" role="alert">${startError}</p>` : null}
          ${data.agents.length ? html`<div class="hub-rows">${data.agents.map(agent => html`
            <div key=${agent.id} class="hub-row s-row"><${Avatar} name=${agent.name} size="sm" />
              <strong class="hub-row-text">${agent.name}</strong>
              <button type="button" class="btn btn-primary btn-sm" disabled=${opening} onClick=${() => start(agent)}>${personText("start")}</button>
            </div>`)}</div>` : html`<p class="note">${personText("empty")}</p>`}
        </section>`}
    </div></div>
  </div>`;
}

export function HubOwnerPointer({ retired = false }) {
  const session = useSession();
  useStore(navStore);
  const agent = !retired && ownerAskOffered(session, hubClient()) ? agentParam() : null;
  return html`<${PageHold} key=${retired ? "retired" : agent ? `agent:${agent}` : "pointer"}>${client => retired ? html`<div class="col hub-owner"><section class="card hub-personal-retired">
    <p>${pointer("personalRetired")}</p><a class="btn btn-primary" href=${AI_APPS_PATH}>${pointer("openAiApps")}</a>
  </section></div>` : agent ? html`<${HubOwnerAgent} client=${client} id=${agent} />` : html`<${HubOwnerFleetList} client=${client} />`}</${PageHold}>`;
}

function HubOwnerFleetList({ client }) {
  const session = useSession();
  const ownerAsk = ownerAskOffered(session, client);
  const [result, reload] = useRead(() => client.myFleets());
  // M-5221: a member may revoke their own Fleet here. Its agents leave the list above, which then reads again.
  const revocable = session?.features?.includes("quick-pairing-v1") && client?.quickPairingV1 === true;
  const [revoked, setRevoked] = useState(0);
  const onRevoked = () => { setRevoked(n => n + 1); void reload(); };
  return html`<div class="col hub-owner s-section-layout" data-hub-owner-pointer>
    ${session?.features?.includes("mcp-apps-v1") ? html`<section id="my-ai-apps" class="hub-agent-section" aria-labelledby="my-ai-apps-title">
      <h2 id="my-ai-apps-title">${hApps("title")}</h2>
      <${LazyRoomPart} key=${session.csrf} load=${() => import("./hub-ai-apps.js")} name="MyAiAppsPage" props=${{ client, admin: session.admin === true }} />
    </section>` : null}
    <section class="hub-agent-section" aria-labelledby="hub-shared-agents-title">
      <h2 id="hub-shared-agents-title">${pointer("title")}</h2>
      ${ownerAsk ? html`<${HubSharedAgentList} key=${revoked} client=${client} />` : null}
      <div class="card">
        <p>${ownerAsk ? hoa("shareInFleet") : pointer("moved")}</p>
        ${!result ? html`<${Skeleton} variant="rows" lines=${2} />` : !result.ok
          ? html`<${ErrorState} message=${result.error || hw("errFailed")} onRetry=${reload} />`
          : result.fleets.length ? html`<div class="hub-rows hub-owner-fleet-list">${result.fleets.map(fleet => html`
            <div class="s-row hub-row" key=${fleet.id}>
              <span class="hub-row-text"><strong>${fleet.label || fleet.id}</strong>
                ${fleet.ownerManage === false && !ownerAsk ? html`<small class="note">${pointer("updateFleet")}</small>` : null}</span>
              <span class="status"><span class=${`dot ${fleet.connected ? "ok" : "off"}`} aria-hidden="true"></span>${pointer(fleet.connected ? "online" : "offline")}</span>
              ${revocable ? html`<${OwnedFleetRevoke} fleet=${fleet} onRevoked=${onRevoked} />` : null}
            </div>`)}</div>` : html`<p>${pointer("noFleet")}</p>`}
        ${result?.ok && result.fleets.length && !ownerAsk ? html`<p class="note">${pointer("away")}</p>` : null}
      </div>
    </section>
    ${session?.features?.includes("message-moderation-v1") && typeof client.ownedMessages === "function"
      ? html`<${OwnerAgentMessages} client=${client} scope=${session.csrf} showPreview=${session.features.includes("owner-message-preview-v1") && typeof client.ownedMessage === "function"} />` : null}
    <${HubPendingPairings} client=${client} onEnded=${reload} />
  </div>`;
}

/** #5946: the owner's own test of an agent; a tab from before it has a client that can't ask. */
const starter = (client, id) => typeof client?.testAgent === "function" ? () => client.testAgent(id) : undefined;
function HubSharedAgentList({ client }) {
  const [cat, reload] = useRead(() => client.catalog());
  const mine = fleetShared(cat?.mine);
  useTestResults(mine.map(e => e.test), reload);
  // S-699: the line is its row's second one, drawn by the rules of Connected Fleets' version facts: a tab from before has them too.
  return html`<div class="card hub-fleet-list" data-hub-shared-agents>
    ${!cat ? html`<${Skeleton} variant="rows" lines=${2} />` : cat.error ? html`<${ErrorState} message=${cat.error} onRetry=${reload} />`
      : !mine.length ? html`<p class="note">${hoa("none")}</p>` : html`<p class="note">${hoa("lead")}</p>
      <div class="hub-rows">${mine.map(e => html`<div key=${e.id} class="hub-agent-item"><a class="s-row hub-row hub-row-link" href=${`/ui/hub/exposures?agent=${encodeURIComponent(e.id)}`}>
        <${Avatar} name=${e.displayName} /><span class="hub-row-text"><strong>${e.displayName}</strong><small class="note">${grantSummary(e.grants)}</small></span>
        ${stateTag(e.state)}<${Icon} name="next" size=${16} />${silentNote(e) ? html`<span class="hub-fleet-version"><small class="note" data-hub-silent>${silentNote(e)}</small></span>` : null}</a>
        <${AgentTest} test=${e.test} name=${e.displayName} onHub start=${starter(client, e.id)} changed=${reload} /></div>`)}</div>`}
  </div>`;
}

function HubOwnerAgent({ client, id }) {
  const [cat, reload] = useRead(() => client.catalog());
  const [msg, setMsg] = useState(null);
  useEffect(() => { linkHubOwnerCss(); }, []);
  const act = async (fn, after = reload, refused = (r) => setMsg(errText(r))) => {
    setMsg(null);
    const r = await fn();
    if (!r.ok) refused(r);
    await after();
    return r;
  };
  const x = fleetShared(cat?.mine).find(e => e.id === id);
  useTestResults([x?.test], reload);
  if (!cat) return html`<${Skeleton} variant="rows" lines=${4} />`;
  if (x) return html`<${HubAgentPage} key=${x.id} x=${x} act=${act} msg=${msg} client=${client} refresh=${reload} />`;
  return html`<div class="col hub-owner" data-hub-owner-agent><${SharedAgentsCrumb} />
    ${cat.error ? html`<${ErrorState} message=${cat.error} onRetry=${reload} />` : html`<p class="note">${hoa("missing")}</p>`}</div>`;
}

function HubAgentPage({ x, act, msg, client, refresh }) {
  const session = useSession();
  const pausable = session?.features?.includes("sharing-pause-v1") && client?.sharingPauseV1 === true && typeof client.sharing === "function";
  const [sharingBusy, setSharingBusy] = useState(false);
  const [roomCount, setRoomCount] = useState(null);
  const [allowing, setAllowing] = useState(() => x.state === "published" && new URLSearchParams(location.search).get("grant") === "1");
  const [extending, setExtending] = useState(null);
  const [activity, reloadActivity] = useRead(() => client.activity(x.id));
  const sharing = async () => {
    if (sharingBusy) return; setSharingBusy(true);
    try { await act(() => client.sharing(x.id, x.revision, x.sharingEpoch ?? 0, x.state !== "paused")); }
    finally { setSharingBusy(false); }
  };
  const revoke = async (g) => {
    if (!(await confirmDialog({ message: hw("revokeAsk", g.subjectName || g.subjectLogin), confirmLabel: hw("revoke"), danger: true }))) return;
    await act(() => client.revokeGrant(g.id, g.revision));
  };
  const grants = x.grants || [], shared = x.state === "published", paused = x.state === "paused", live = shared || paused;
  const extendable = (g) => live && (g.subject?.kind !== "group" || (typeof client?.hubAdmin === "function" && client.hubAdmin() === true));
  const stageWord = (s) => (s === "answered" ? html`<span class="tag ok">${hoa("stageAnswered")}</span>`
    : ["queued", "delivered", "consumed"].includes(s) ? html`<span class="tag warn">${hoa("stageWaiting")}</span>` : html`<span class="tag danger">${hoa("stageNot")}</span>`);
  const acts = activity && activity.activity ? activity.activity : [];
  const kindTag = (g) => g.subject?.kind === "group" ? html`<small class="tag">${hoa(g.subject.includeNested ? "kindNested" : "kindGroup")}</small>`
    : g.subject?.kind === "team" ? html`<small class="tag">${hoa("kindTeam")}</small>`
    : g.subjectSignedIn === false ? html`<small class="tag warn">${hoa("neverSignedIn")}</small>` : null;
  return html`<div class="col hub-owner" data-hub-owner-agent>
    <${SharedAgentsCrumb} />
    <${PageHead} title=${x.displayName} scope=${stateTag(x.state)} lead=${!live ? hoa("stopped") : !grants.length && roomCount > 0
      ? `${hroom("agentNoOneToOne")} · ${roomCount === 1 ? hroom("inRoomsOne") : hroom("inRoomsMany", String(roomCount))}` : grantSummary(grants)} />
    <div class="s-section-layout">
      ${msg ? html`<p class="err" role="alert">${msg}</p>` : null}
      ${silentNote(x) ? html`<p class="note" data-hub-silent>${silentNote(x)}</p>` : null}
      ${x.test ? html`<section class="card"><${AgentTest} test=${x.test} name=${x.displayName} onHub start=${starter(client, x.id)} changed=${refresh} /></section>` : null}
      ${live ? html`<section class="card" data-hub-who-may-ask><div class="hub-card-head"><h3>${ho("whoMayAsk")}</h3>${shared ? html`<button type="button" class="btn btn-sm" onClick=${() => setAllowing(true)}><${Icon} name="plus" size=${14} />${ho("allow")}</button>` : null}</div>
        ${grants.length ? html`<div class="hub-rows">${grants.map((g) => html`<div key=${g.id} class="s-row hub-row">
          <${Avatar} name=${g.subjectName || g.subjectLogin} size="sm" />
          <span class="hub-row-text"><strong>${personLink(g.subject?.kind === "person" && g.subject.person, g.subjectName || g.subjectLogin)}</strong><small class="note">${g.subjectLogin ? html`<code>${g.subjectLogin}</code> · ` : null}${untilLeft(g.expiresAt)}</small>${kindTag(g)}</span>
          <${Menu} label=${ho("rowMenu", g.subjectName || g.subjectLogin)} items=${[
            ...(extendable(g) ? [{ key: "extend", label: hoa("extend"), icon: "clock", onSelect: () => setExtending(g) }] : []),
            { key: "revoke", label: ho("revokeItem"), icon: "trash", danger: true, onSelect: () => revoke(g) }]} />
        </div>`)}</div>` : html`<p class="note">${roomCount > 0 ? hroom("agentNoOneToOne") : hw("noGrants")}</p>`}
        ${roomCount > 0 ? html`<p class="note hub-rooms-can-ask">${hroom("roomsCanAskIt")}</p>` : null}
      </section>` : null}
      ${live && roomsLive() ? html`<${LazyRoomPart} load=${() => import("./hub-invitations.js")} name="AgentRoomsSection" props=${{ client, exposureId: x.id, onRooms: setRoomCount, readOnly: true }} />` : null}
      <section class="card" data-hub-recent-questions><h3>${ho("recent")}</h3><p class="note">${ho("recentLead")}</p>
        ${!activity ? html`<${Skeleton} variant="rows" lines=${3} />` : activity.error ? html`<${ErrorState} message=${activity.error} onRetry=${reloadActivity} />` : null}
        ${activity && !activity.error && !acts.length ? html`<p class="note">${roomCount > 0 ? t("hubOwnerSilent.oneToOneNone") : ho("recentNone")}</p>` : null}
        ${acts.length ? html`<div class="hub-rows">${acts.map((a, i) => html`<div key=${i} class="s-row hub-row">
          <${Avatar} name=${a.askerName || "?"} size="sm" /><span class="hub-row-text"><strong>${a.askerName || "—"}</strong><small class="note">${when(a.askedAt)}</small></span>${stageWord(a.stage)}
        </div>`)}</div>` : null}
        <div class="field-row"><button type="button" class="btn btn-sm btn-ghost" onClick=${() => { void reloadActivity(); void refresh(); }}>${ho("refresh")}</button></div>
      </section>
      ${pausable && live ? html`<section class="card hub-sharing-control" data-hub-sharing-pause><h3>${t("hubSharing.title")}</h3><p class="note">${t("hubSharing.lead")}</p>
        <div class="field-row"><button type="button" class="btn btn-sm btn-primary" disabled=${sharingBusy} onClick=${sharing}>${t(sharingBusy ? "hubSharing.waiting" : paused ? "hubSharing.resume" : "hubSharing.pause")}</button></div></section>` : null}
    </div>
    ${allowing && shared ? html`<${AllowDialog} x=${x} act=${act} refresh=${refresh} onClose=${() => setAllowing(false)} />` : null}
    ${extending ? html`<${ExtendDialog} grant=${extending} act=${act} client=${client} onClose=${() => setExtending(null)} />` : null}
  </div>`;
}

function AllowDialog({ x, act, refresh, onClose }) {
  const client = hubClient(), s = useSession(), marked = s?.features?.includes("grant-subjects-v1") && client?.grantSubjectsV1 === true && typeof client.searchGrantSubjects === "function";
  const [Picker, setPicker] = useState(null), [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!marked) return undefined; let live = true;
    import("./hub-grant-picker.js").then(m => { if (live) { if (typeof m.HubGrantPicker === "function") { m.linkHubGrantPickerCss?.(); setPicker(() => m.HubGrantPicker); } else setFailed(true); } })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [marked]);
  if (!marked || failed) return html`<${LoginAllowDialog} x=${x} act=${act} client=${client} onClose=${onClose} />`;
  if (Picker) return html`<${Picker} x=${x} client=${client} act=${act} onSettled=${refresh} onClose=${onClose} />`;
  return html`<${Dialog} title=${ho("allowTitle", x.displayName)} onClose=${onClose}><${Skeleton} rows=${2} /></${Dialog}>`;
}

function LoginAllowDialog({ x, act, client, onClose }) {
  const [form, setForm] = useState({ login: "", days: 7 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const submit = async (e) => {
    e && e.preventDefault && e.preventDefault();
    if (busy || !form.login.trim()) return;
    setError(null); setBusy(true);
    const r = await act(() => client.grant({ exposureId: x.id, exposureRevision: x.revision, login: form.login.trim(), days: form.days }), undefined,
      (r) => setError(r.code === "not-found" ? hg("recipientRefused") : r.code === "unavailable" ? hg("directoryUnavailable") : errText(r)));
    setBusy(false);
    if (r && r.ok) onClose();
  };
  return html`<${Dialog} title=${ho("allowTitle", x.displayName)} onClose=${onClose}
    actions=${html`<button type="button" class="btn" onClick=${onClose}>${hw("pickCancel")}</button><button type="button" class="btn btn-primary" disabled=${busy || !form.login.trim()} onClick=${submit}>${ho("allowGo")}</button>`}>
    <form class="form hub-grant" onSubmit=${submit}>
      ${error ? html`<p class="err" role="alert">${error}</p>` : null}
      <label class="field"><span>${ho("allowLogin")}</span><input autocomplete="off" spellcheck=${false} autocapitalize="none" value=${form.login}
        onInput=${(e) => { const v = e.target.value; setError(null); setForm((f) => ({ ...f, login: v })); }} /><small class="note">${ho("allowLoginHint")}</small></label>
      <label class="field"><span>${ho("allowDays")}</span><select value=${String(form.days)} onChange=${(e) => { const v = Number(e.target.value); setForm((f) => ({ ...f, days: v })); }}>
        ${OWNER_DAYS.map((d) => html`<option value=${String(d)}>${ownerDays(d)}</option>`)}</select></label>
    </form>
  </${Dialog}>`;
}

function ExtendDialog({ grant, act, client, onClose }) {
  const choices = OWNER_DAYS.filter(d => Date.now() + d * DAY_MS > grant.expiresAt);
  const [days, setDays] = useState(choices[0] ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const name = grant.subjectName || grant.subjectLogin;
  const submit = async (e) => {
    e && e.preventDefault && e.preventDefault();
    if (busy || days === null) return;
    setError(null); setBusy(true);
    const r = await act(() => client.extendGrant(grant.id, grant.revision, days), undefined,
      (r) => setError(r.code === "not-longer" ? hoa("notLonger") : errText(r)));
    setBusy(false);
    if (r && r.ok) onClose();
  };
  return html`<${Dialog} title=${hoa("extendFor", name)} onClose=${onClose}
    actions=${html`<button type="button" class="btn" onClick=${onClose}>${hw("pickCancel")}</button>${days !== null ? html`<button type="button" class="btn btn-primary" disabled=${busy} onClick=${submit}>${hoa("extendGo")}</button>` : null}`}>
    <form class="form hub-grant" data-hub-extend onSubmit=${submit}>
      ${error ? html`<p class="err" role="alert">${error}</p>` : null}
      ${days === null ? html`<p class="note">${hoa("notLonger")}</p>` : html`<label class="field"><span>${ho("allowDays")}</span><select value=${String(days)} onChange=${(e) => setDays(Number(e.target.value))}>
        ${choices.map((d) => html`<option value=${String(d)}>${ownerDays(d)}</option>`)}</select></label>
        <p class="note" role="status">${hoa("extendNote", dateOnly(Date.now() + days * DAY_MS))}</p>`}
    </form>
  </${Dialog}>`;
}

register("hubPendingPairing", {
  en: {
    named: "To connect {0} to this Hub, check that the fingerprint matches the one {1} shows, then confirm.",
    unnamed: "To connect your Fleet to this Hub, check that the fingerprint matches the one your Fleet shows, then confirm.",
    local: "If you haven't yet, also press \"It matches the Hub's screen\" in the Fleet's Settings → Hub.",
    quick: "The Fleet then finishes connecting by itself, as long as your account may connect another Fleet.",
    manual: "A Hub administrator then approves the connection.",
    unused: "A pairing code for you hasn't been used yet.",
    stop: "Stop",
    stopAsk: "Stop this connection? The Fleet will not be connected. To try again, you need a new pairing code.",
    ended: "This connection had already finished or ended, so nothing was stopped. If it finished, the Fleet is in the list above.",
  },
  "zh-TW": {
    named: "要把 {0} 連接到這個 Hub，請核對指紋和 {1} 上顯示的一致，再按「確認」。",
    unnamed: "要把你的 Fleet 連接到這個 Hub，請核對指紋和 Fleet 上顯示的一致，再按「確認」。",
    local: "如果還沒按，也請在 Fleet 的「設定 → Hub」按「和 Hub 畫面上的一致」。",
    quick: "之後只要你的帳號還能連接 Fleet，它就會自己完成連接。",
    manual: "之後由 Hub 管理員核准連接。",
    unused: "有一組給你的配對碼還沒使用。",
    stop: "停止",
    stopAsk: "要停止這個連接嗎？Fleet 不會連接到這個 Hub。要再試一次，需要新的配對碼。",
    ended: "這個連接先前已經完成或結束，所以沒有停止任何東西。如果已經完成，Fleet 會出現在上面的清單。",
  },
});
function pendingPairingHelp(pairing) {
  const lines = [pairing.label ? t("hubPendingPairing.named", pairing.label, pairing.label) : t("hubPendingPairing.unnamed")];
  if (pairing.kind === "quick" || pairing.kind === "manual") {
    lines.push(t("hubPendingPairing.local"), t(`hubPendingPairing.${pairing.kind}`));
  }
  return lines.join(lang() === "zh-TW" ? "" : " ");
}
function pendingPairingExpiry(at) {
  const [before, after] = hw("expires", "\u0000").split("\u0000");
  return html`${before}${dateTimeText(at, { dateStyle: "medium" })} <span class="hub-nowrap">${timeText(at, { timeStyle: "short" })}</span>${after}`;
}
function HubPendingPairings({ client, onEnded }) {
  const [result, reload] = useRead(() => client.pairings());
  const [error, setError] = useState("");
  const confirmPendingPairing = async pairing => {
    if (!(await confirmDialog({ message: hw("confirmPairingAsk", compareGroups(pairing.fingerprint)), confirmLabel: hw("confirmPairing") }))) return;
    setError("");
    const answer = await client.confirmPairing(pairing.id, pairing.fingerprint);
    if (!answer.ok) setError(errText(answer));
    await reload();
  };
  // M-5221: end one's own pairing, a code nobody used yet included. One that finished first is said, even with nothing left to list.
  const stopPendingPairing = async pairing => {
    if (!(await confirmDialog({ message: t("hubPendingPairing.stopAsk"), confirmLabel: t("hubPendingPairing.stop"), danger: true }))) return;
    setError("");
    const answer = await client.cancelPairing(pairing.id);
    if (answer.status === 404) { setError(t("hubPendingPairing.ended")); void onEnded?.(); }   // it may be a Fleet by now
    else if (!answer.ok) setError(errText(answer));
    await reload();
  };
  const stopButton = pairing => typeof client.cancelPairing === "function"
    ? html`<button type="button" class="btn btn-sm" onClick=${() => stopPendingPairing(pairing)}>${t("hubPendingPairing.stop")}</button>` : null;
  const unused = result?.unused || [];
  if (!error && (!result?.ok || !(result.pairings?.length || unused.length))) return null;
  return html`<section class="hub-pairings">
    <h3>${ho("pendingPairings")}</h3>
    ${error ? html`<p class="err" role="alert">${error}</p>` : null}
    ${(result?.pairings || []).map(pairing => html`<article class="card hub-pending-pairing" key=${pairing.id}>
      ${pairing.label ? html`<strong class="hub-pairing-name">${pairing.label}</strong>` : null}
      <p class="note">${pendingPairingHelp(pairing)}</p>
      <div class="hub-pairing-actions">
        <div class="hub-pairing-details">
          <code class="hub-fp-groups">${compareGroups(pairing.fingerprint)}</code>
          <small class="note">${pendingPairingExpiry(pairing.expiresAt)}</small>
        </div>
        <div class="hub-pairing-buttons">
          ${pairing.ownerConfirmed ? html`<span class="tag ok">${hw("confirmed")}</span>`
            : html`<button type="button" class="btn btn-sm btn-primary" onClick=${() => confirmPendingPairing(pairing)}>${hw("confirmPairing")}</button>`}
          ${stopButton(pairing)}
        </div>
      </div>
    </article>`)}
    ${unused.map(pairing => html`<article class="card hub-pending-pairing" key=${pairing.id}>
      ${pairing.label ? html`<strong class="hub-pairing-name">${pairing.label}</strong>` : null}
      <p class="note">${t("hubPendingPairing.unused")}</p>
      <div class="hub-pairing-actions">
        <div class="hub-pairing-details"><small class="note">${pendingPairingExpiry(pairing.expiresAt)}</small></div>
        ${stopButton(pairing)}
      </div>
    </article>`)}
  </section>`;
}
