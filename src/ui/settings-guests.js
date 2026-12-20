// #2348 (on #1920): Settings → Access & security → Guests. An admin chooses who may sign in as a guest and which
// agents each of them sees — people AgEnD has seen in chat (GET /api/settings/guests/people) — and may send one of them
// a sign-in code by DM. The switches (guest sign-in, guests may chat) and the grants are one draft, staged on every edit
// as PUT /api/settings/fleet/web { guests } (the shell's sticky bar is this section's Save; the server judges what
// waits for a fleet admin: a new person or a new agent does, taking away applies at once). Send sign-in code and Sign
// out are actions: they run at once, outside Save. Before any grant is saved the fleet uses #1920's derived access;
// "Start from today's guests" stages each guest's current reach as a grant.
//
// The shell's contract (agreed with web-claude, #2347): ctx.stage(key, { label, impact, request, count, invalid?,
// onResult }) on every edit, ctx.unstage(key) when the draft is the saved state, ctx.draftEpoch (Discard / after a Save:
// reset from ctx.fleet), ctx.readOnly (the public link: controls disabled, actions hidden), `s-dirty` on edited rows.
import { html, useEffect, useMemo, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { Skeleton } from "/assets/ui-states.js";
import { toast } from "/assets/ui-toast.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { api } from "./settings-confirm.js";
import { DEFAULT_SCHEMA, impactOf } from "./settings-model.js";
import "./settings-strings.js";
import { layoutText } from "./settings-layout.js";
import { Feedback, Impact, InEffect } from "./settings-dialogs.js";
import { dateTimeText, timeText } from "/assets/clock-text.js";

const tn = (k, ...v) => t(`settings.${k}`, ...v);
// M-4051: the note under "Guests may chat" — what is in effect now, or what will be once the draft is saved. Registered here,
// by its only reader, never in settings-strings.js: a tab can hold an older settings-strings.js from Fleet or search (the
// load order panel-settings.js documents), and a word only the new copy had would show as its raw key. The older hint
// (settings.guestsChatHint) stays there for an older copy of this card.
register("guestsNote", {
  en: {
    now: "Now: {0}", afterSave: "After you save: {0}",
    chatOn: "read and reply. Guests can send, attach files, click a reply's buttons and press Cancel in their agents' chats.",
    chatOff: "read only. Guests can read their agents' chats but cannot send, attach files, click a reply's buttons or press Cancel.",
    signInOff: "Guest sign-in is off, so no guest can use this until it is turned on.",
    signInOffAfterSave: "Guest sign-in will be off once you save, so no guest can use this.",
    signInOnPending: "Guest sign-in stays off until this is saved.",
  },
  "zh-TW": {
    now: "目前：{0}", afterSave: "儲存後：{0}",
    chatOn: "可閱讀與回覆。訪客可以在自己的 Agent 聊天中送訊息、附加檔案、按回覆的按鈕和按取消。",
    chatOff: "唯讀。訪客可以讀自己的 Agent 的聊天，但不能送訊息、附加檔案、按回覆的按鈕或按取消。",
    signInOff: "訪客登入目前關閉，開啟後訪客才能使用這項設定。",
    signInOffAfterSave: "儲存後訪客登入會關閉，訪客將無法使用這項設定。",
    signInOnPending: "訪客登入在儲存前仍是關閉的。",
  },
});
const gn = (k, ...v) => t(`guestsNote.${k}`, ...v);
// #5582: strings for adding a guest who has never written (Discord by ID / @username). Registered here (M-4051) so a
// cached settings-strings.js never shows raw keys.
register("guestsAdd", {
  en: {
    discordTitle: "Add by Discord ID",
    discordHint: "Look up someone in this Fleet's Discord server by user ID or @username — they don't need access to any channel.",
    discordConnection: "Discord connection",
    discordPlaceholder: "Discord user ID or @username",
    discordLookup: "Look up",
    discordLooking: "Looking up…",
    discordChoose: "Choose agents",
    discordAdded: "Already in the list",
    discordNotMember: "Not a member of this server. They need to join the server first — channel access isn't needed.",
    discordFleetAdmin: "This account is a Fleet admin and signs in as an admin.",
    discordRateLimited: "Too many lookups. Wait a moment and try again.",
    discordInvalid: "Enter a Discord user ID or @username (2–32 characters).",
    discordFailed: "Couldn't look up this account right now.",
    dmFailedDiscord: "Couldn't DM {0}: ask them to allow direct messages from server members, and confirm they're still in the server.",
    tgTitle: "Add by Telegram invite link",
    tgHint: "Create a one-time link (valid 24 hours). When they open it in a private chat with the bot, their account appears here so you can choose their agents.",
    tgConnection: "Telegram connection",
    tgLabelPlaceholder: "Optional note (e.g. name)",
    tgCreate: "Create invite link",
    tgCreating: "Creating…",
    tgCopy: "Copy link",
    tgCopied: "Invite link copied.",
    tgCopyFailed: "Couldn't copy — select the link and copy it manually.",
    tgShownOnce: "Shown once — copy it and send it privately to the guest.",
    tgRefresh: "Refresh",
    tgWaiting: "Waiting to link · expires {0}",
    tgLinked: "Linked",
    tgCancel: "Cancel",
    tgCancelled: "Invite link cancelled.",
    tgCancelFailed: "Couldn't cancel this invite link.",
    tgNoBotUsername: "This Telegram bot's username isn't known yet. Try again after the bot connects.",
    tgLimitReached: "Too many active invite links. Cancel an unused link first.",
    tgRateLimited: "Too many invite links created recently. Wait a moment and try again.",
    tgFailed: "Couldn't create an invite link right now.",
  },
  "zh-TW": {
    discordTitle: "透過 Discord ID 新增",
    discordHint: "用使用者 ID 或 @使用者名稱查詢這個 Fleet 的 Discord 伺服器成員，對方不需要任何頻道權限。",
    discordConnection: "Discord 連線",
    discordPlaceholder: "Discord 使用者 ID 或 @使用者名稱",
    discordLookup: "查詢",
    discordLooking: "查詢中…",
    discordChoose: "選擇 Agent",
    discordAdded: "已在清單中",
    discordNotMember: "這個帳號不在這個伺服器裡。請對方先加入伺服器，不用開放任何頻道。",
    discordFleetAdmin: "這個帳號是 Fleet 管理員，請直接以管理員身分登入。",
    discordRateLimited: "查詢太頻繁，請稍後再試。",
    discordInvalid: "請輸入 Discord 使用者 ID 或 @使用者名稱（2–32 字元）。",
    discordFailed: "現在無法查詢這個帳號，請稍後再試。",
    dmFailedDiscord: "無法私訊 {0}：請對方在 Discord 開啟「允許來自伺服器成員的私訊」，並確認仍在伺服器內。",
    tgTitle: "透過 Telegram 邀請連結新增",
    tgHint: "建立一個 24 小時內有效的一次性連結。對方在私訊中打開後，帳號會出現在這裡，讓你選擇 Agent。",
    tgConnection: "Telegram 連線",
    tgLabelPlaceholder: "選填備註（例如姓名）",
    tgCreate: "建立邀請連結",
    tgCreating: "建立中…",
    tgCopy: "複製連結",
    tgCopied: "已複製邀請連結。",
    tgCopyFailed: "無法複製，請直接選取連結手動複製。",
    tgShownOnce: "只顯示這一次，請複製後私下傳給訪客。",
    tgRefresh: "重新整理",
    tgWaiting: "等待對方開啟連結 · {0} 到期",
    tgLinked: "已綁定",
    tgCancel: "取消",
    tgCancelled: "已取消邀請連結。",
    tgCancelFailed: "無法取消這個邀請連結。",
    tgNoBotUsername: "還沒取得這個 Telegram bot 的使用者名稱，請等 bot 連線後再試。",
    tgLimitReached: "進行中的邀請連結太多，請先取消未使用的連結。",
    tgRateLimited: "短時間內建立太多邀請連結，請稍後再試。",
    tgFailed: "現在無法建立邀請連結，請稍後再試。",
  },
});
const ga = (k, ...v) => t(`guestsAdd.${k}`, ...v);
// #5582: only render server-inlined data: image URIs so the browser never loads external CDN URLs under CSP.
const SAFE_AVATAR_DATA_URL = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;
const isSafeAvatarDataUrl = (u) => typeof u === "string" && SAFE_AVATAR_DATA_URL.test(u);
/** M-4051: the chat policy's note — the saved policy as "Now", a changed one as "After you save"; and guest sign-in's part in it. */
export function guestChatNote(f, original) {
  const policy = gn(f.chat !== original.chat ? "afterSave" : "now", gn(f.chat ? "chatOn" : "chatOff"));
  const signIn = !f.enabled ? (original.enabled ? "signInOffAfterSave" : "signInOff") : !original.enabled ? "signInOnPending" : null;
  return { policy, signIn: signIn ? gn(signIn) : null };
}
const PLATFORMS = { discord: "Discord", telegram: "Telegram" };
const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const sameList = (a, b) => (a || []).length === (b || []).length && (a || []).every((n) => (b || []).includes(n));
const accountKey = (g) => `${g.adapterId}:${g.userId}`;
// #2855: a grant's level — "trusted", or chat (the default, so never written).
const grantOf = (v) => ({ ...(v.name ? { name: v.name } : {}), instances: [...v.instances], ...(v.level === "trusted" ? { level: "trusted" } : {}) });
const copyGrants = (m) => { const out = {}; for (const [k, v] of Object.entries(m || {})) if (v && Array.isArray(v.instances)) out[k] = grantOf(v); return out; };
const text = (v) => (v === null || v === undefined ? "" : String(v));
/**
 * The saved state, from the fleet's config: `grants` null while the fleet still uses #1920's derived access. M-3276:
 * `sAbs` / `sIdle`, the guest session limits as typed (empty: the default).
 */
export function savedGuests(fleet) {
  const g = (fleet && fleet.web && fleet.web.guests) || {}, session = (g.session && typeof g.session === "object") ? g.session : {};
  return { enabled: g.enabled === true, chat: g.chat !== false, grants: g.grants ? copyGrants(g.grants) : null,
    sAbs: text(session.absolute_hours), sIdle: text(session.idle_minutes) };
}
/**
 * M-3276: GUEST_SESSION_BOUNDS and GUEST_SESSION_POLICY (web-session.ts) — an admin's own bounds: 1–720 h, 15–43200 min
 * (720 h); default 12 h / 120 min.
 */
export const GUEST_SESSION = { absMin: 1, absMax: 720, idleMin: 15, idleMax: 43200, absDefault: 12, idleDefault: 120 };
const typed = (v) => (String(v ?? "").trim() === "" ? null : Number(v));
/**
 * M-3276: the guest session fields' checks, as the validator judges them (config-validator.ts, web.guests.session): each
 * within its bounds, the idle time never over the sign-in length (a typed one; an empty one follows a shorter length) —
 * and what applies: the length, and the idle time (capped by the length).
 */
export function guestSessionCheck(f) {
  const G = GUEST_SESSION, a = typed(f.sAbs), i = typed(f.sIdle);
  const abs = a !== null && (!Number.isFinite(a) || a < G.absMin || a > G.absMax) ? "guestSessionAbsoluteRange" : "";
  const absNow = a === null || abs ? G.absDefault : a;
  const idle = i !== null && (!Number.isFinite(i) || i < G.idleMin || i > G.idleMax) ? "guestSessionIdleRange"
    : i !== null && !abs && i > absNow * 60 ? "guestSessionIdleOver" : "";
  return { abs, idle, absNow, idleNow: Math.min(i === null || idle ? G.idleDefault : i, absNow * 60) };
}
const levelOf = (g) => (g && g.level === "trusted" ? "trusted" : "chat");
const sameGrant = (a, b) => !!a && !!b && (a.name || "") === (b.name || "") && sameList(a.instances, b.instances) && levelOf(a) === levelOf(b);

/**
 * What changed against the saved state, as the PUT /api/settings/fleet/web body's `guests` (null: nothing), and how
 * many things changed (the nav badge). A grant is sent whole; a removed one is null.
 */
export function guestsBody(original, f) {
  const out = {};
  let count = 0;
  if (f.enabled !== original.enabled) { out.enabled = f.enabled ? true : null; count++; }     // off is the default
  if (f.chat !== original.chat) { out.chat = f.chat ? null : false; count++; }                // on is the default
  // M-3276: the session limits, a key each (empty: null, back to the default).
  const session = {};
  for (const [key, field] of [["absolute_hours", "sAbs"], ["idle_minutes", "sIdle"]]) {
    if (String(f[field] ?? "").trim() === String(original[field] ?? "").trim()) continue;
    session[key] = typed(f[field]); count++;
  }
  if (Object.keys(session).length) out.session = session;
  if (f.grants) {
    const was = original.grants || {}, diff = {};
    for (const k of new Set([...Object.keys(was), ...Object.keys(f.grants)])) {
      const a = own(was, k) ? was[k] : undefined, b = own(f.grants, k) ? f.grants[k] : undefined;
      if (a && b && sameGrant(a, b)) continue;
      diff[k] = b ? grantOf(b) : null;
      count++;
    }
    // #2365 review: turning grants on is a change by itself, even with no one in them yet (default deny): `grants: {}`.
    if (Object.keys(diff).length || !original.grants) out.grants = diff;
    if (!original.grants && !Object.keys(diff).length) count++;
  }
  return Object.keys(out).length ? { body: out, count } : null;
}

/** "Wrote to: a, b" with each agent's name kept whole on a narrow screen (a name breaks at its hyphens otherwise). */
function wroteTo(names) {
  const [before, after = ""] = tn("grantsWroteTo", "\u0000").split("\u0000");
  return html`${before}${names.map((n, i) => html`${i ? ", " : ""}<span key=${n} class="g-wrote">${n}</span>`)}${after}`;
}

/** #2667: a granted name as a person reads it — a ClassicBot room by its display name, when it has one. */
const shownName = (rooms, n) => { const r = (rooms || []).find((x) => x.name === n); return (r && r.display_name) || n; };

/** The agents to choose from: fleet.yaml's instances, then (#2667) the ClassicBot rooms, under their own heading. */
function Names({ id, all, rooms = [], value, wrote = [], onChange }) {
  const chosen = new Set(value || []);
  const order = [...all, ...rooms.map((r) => r.name)];
  const box = (n, label, note) => html`<label key=${n} class="check guest-name" title=${note ? n : undefined}>
    <input type="checkbox" checked=${chosen.has(n)} onChange=${(e) => { const s = new Set(chosen); if (e.target.checked) s.add(n); else s.delete(n); onChange(order.filter((x) => s.has(x))); }} />
    <span>${label}${note ? html` <span class="note">${n}</span>` : null}${wrote.includes(n) ? html` <span class="note">${tn("grantsWroteHere")}</span>` : null}</span></label>`;
  return html`<div class="guest-names" id=${id} role="group">${all.map((n) => box(n, n, false))}
    ${rooms.length ? html`<span class="guest-names-group note" key="--rooms">${tn("grantsClassicRooms")}</span>` : null}
    ${rooms.map((r) => box(r.name, r.display_name || r.name, !!r.display_name))}</div>`;
}

const clock = (ms) => timeText(ms, { hour: "2-digit", minute: "2-digit" }, []);
const COOLDOWN_MS = 60_000;

/** A draft as staged (#2365 review: carried in the staged change, so leaving the section and coming back keeps it). */
const cloneDraft = (d) => ({ enabled: !!d.enabled, chat: d.chat !== false, grants: d.grants ? copyGrants(d.grants) : null, sAbs: text(d.sAbs), sIdle: text(d.sIdle) });

export function GuestsSection({ ctx, staged }) {
  const readOnly = !!ctx.readOnly;
  const [original, setOriginal] = useState(() => savedGuests(ctx.fleet));
  // A draft already staged (this section was left with unsaved changes, and is shown again): pick it up, never drop it.
  const prior = (staged && typeof staged.get === "function" && staged.get("guests")) || (ctx.staged && typeof ctx.staged.get === "function" && ctx.staged.get("guests")) || null;
  const [f, setF] = useState(() => (prior && prior.draft ? cloneDraft(prior.draft) : { ...original, grants: original.grants ? copyGrants(original.grants) : null }));
  const [overview, setOverview] = useState(null), [failed, setFailed] = useState(false);
  const [people, setPeople] = useState(null), [query, setQuery] = useState(""), [editing, setEditing] = useState(null);
  const [sendState, setSendState] = useState({}), [now, setNow] = useState(() => Date.now());
  const [viewedGuest, setViewedGuest] = useState(null);
  const [status, setStatus] = useState(null);                 // { kind: "waiting" } | { kind: "failed", error }
  const [dcConn, setDcConn] = useState(""), [dcQuery, setDcQuery] = useState(""), [dcBusy, setDcBusy] = useState(false);
  const [dcResult, setDcResult] = useState(null);             // { matches } | { error }
  const [knownDiscord, setKnownDiscord] = useState({});       // { "adapter:userId": { username, displayName, avatarUrl } }
  const [tgConn, setTgConn] = useState(""), [tgLabel, setTgLabel] = useState(""), [tgBusy, setTgBusy] = useState(false);
  const [tgCancelling, setTgCancelling] = useState("");
  const [tgCreated, setTgCreated] = useState(null);           // { id, url, label, expiresAt }
  const [tgError, setTgError] = useState("");
  const [knownTelegram, setKnownTelegram] = useState({});     // { "adapter:userId": { username, displayName } }
  const load = async () => {
    let r = null;
    try { r = await api("/api/settings/guests"); } catch { r = null; }
    if (r && r.ok && r.body) { setOverview(r.body); setFailed(false); } else setFailed(true);
  };
  const loadPeople = async () => {
    let r = null;
    try { r = await api("/api/settings/guests/people"); } catch { r = null; }
    setPeople(r && r.ok && r.body && Array.isArray(r.body.people) ? r.body.people : []);
  };
  useEffect(() => { load(); if (!readOnly) loadPeople(); }, []);
  // Discard, or a Save the shell finished: start again from what fleet.yaml says now. Until the new shell's draftEpoch
  // exists, the current page's Discard and Apply both reload ctx.fleet (a new object): that is the epoch then.
  const epoch = ctx.draftEpoch !== undefined ? ctx.draftEpoch : ctx.fleet;
  const first = useMemo(() => ({ seen: false }), []);
  useEffect(() => {
    if (!first.seen) { first.seen = true; return; }
    const o = savedGuests(ctx.fleet);
    // #2367 review: an edit made while a Save ran is staged again and outlives that Save; Discard leaves none.
    const since = ctx.staged && typeof ctx.staged.get === "function" ? ctx.staged.get("guests") : null;
    setOriginal(o); setF(since && since.draft ? cloneDraft(since.draft) : { ...o, grants: o.grants ? copyGrants(o.grants) : null });
    setEditing(null); setStatus(null);
    load();
  }, [epoch]);
  // A cooldown on screen counts down.
  useEffect(() => {
    if (!Object.values(sendState).some((s) => s && s.until > Date.now())) return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [sendState]);

  const empty = f.grants ? Object.entries(f.grants).find(([, g]) => !g.instances.length) : null;
  const sessionCheck = guestSessionCheck(f), sessionError = sessionCheck.abs || sessionCheck.idle;
  // Stage on every edit: the shell's bar is this section's Save.
  useEffect(() => {
    const change = (diff) => (diff ? {
      label: tn("guestsTitle"), impact: impactOf(ctx.schema || DEFAULT_SCHEMA, "web.guests"), count: diff.count, draft: cloneDraft(f),
      request: { method: "PUT", url: "/api/settings/fleet/web", body: { guests: diff.body } },
      ...(sessionError ? { invalid: tn(sessionError), section: "access", target: sessionCheck.abs ? "#guestSessionAbsolute" : "#guestSessionIdle" }
        : empty ? { invalid: tn("grantsNoAgents"), section: "access", target: "#guests" } : {}),
      onResult: (outcome) => {
        if (!outcome || outcome.status === "applied") { setStatus(null); load(); }
        else if (outcome.status === "waiting") setStatus({ kind: "waiting" });
        else setStatus({ kind: "failed", error: outcome.error || "" });
      },
    } : null);
    // #2367 r3: an edit made while a Save of this section runs is weighed against both ends of it — what is saved if
    // that Save lands (its draft) and if it fails (what is saved now). The shell keeps the one that came true, so the
    // latest word stands either way (also one that puts a field back where it was before the Save).
    const writing = typeof ctx.savingStaged === "function" ? ctx.savingStaged() : null;
    const sent = writing && writing.get("guests");
    if (sent && sent.draft) {
      const applied = change(guestsBody(cloneDraft(sent.draft), f)), failed = change(guestsBody(original, f));
      if (!applied && !failed) { ctx.unstage("guests"); return; }
      ctx.stage("guests", { ...(applied || failed), afterSave: { applied, failed } }, true);
      return;
    }
    const now = change(guestsBody(original, f));
    if (!now) { ctx.unstage("guests"); return; }
    ctx.stage("guests", now, true);
  }, [f, original]);

  const set = (patch) => { setStatus(null); setF((x) => ({ ...x, ...patch })); };
  const setGrant = (k, grant) => { setStatus(null); setF((x) => { const g = { ...(x.grants || {}) }; if (grant) g[k] = grant; else delete g[k]; return { ...x, grants: g }; }); };
  const guests = (overview && overview.guests) || [];
  const connections = (overview && overview.connections) || [];
  const discordConnections = connections.filter((c) => c.type === "discord");
  const activeDcConn = discordConnections.some((c) => c.id === dcConn) ? dcConn : (discordConnections[0] ? discordConnections[0].id : "");
  const telegramConnections = connections.filter((c) => c.type === "telegram");
  const activeTgConn = telegramConnections.some((c) => c.id === tgConn) ? tgConn : (telegramConnections[0] ? telegramConnections[0].id : "");
  const telegramInvites = (overview && Array.isArray(overview.telegramInvites) && overview.telegramInvites) || [];
  const instances = (overview && overview.instances) || [];
  const rooms = (overview && Array.isArray(overview.rooms) && overview.rooms) || [];
  const choosable = [...instances, ...rooms.map((r) => r.name)];
  const who = (k) => {
    const g = guests.find((x) => accountKey(x) === k), p = (people || []).find((x) => accountKey(x) === k), d = knownDiscord[k], tg = knownTelegram[k];
    const grant = (f.grants && f.grants[k]) || (original.grants && original.grants[k]);
    const at = k.indexOf(":");
    return { key: k, adapterId: k.slice(0, at), userId: k.slice(at + 1), name: (d && d.displayName) || (tg && tg.displayName) || (p && p.name) || (grant && grant.name) || (g && g.name) || k.slice(at + 1),
      platform: (g && g.platform) || (p && p.platform) || (d ? "discord" : tg ? "telegram" : ""), username: (d && d.username) || (tg && tg.username) || (p && p.username), wrote: (p && p.instances) || [], guest: g };
  };
  const lookupDiscord = async () => {
    if (dcBusy) return;
    const qText = dcQuery.trim();
    if (!activeDcConn || !qText) { setDcResult({ error: ga("discordInvalid") }); return; }
    setDcBusy(true); setDcResult(null);
    let r = null;
    try { r = await api("/api/settings/guests/lookup-discord", { method: "POST", body: JSON.stringify({ adapterId: activeDcConn, query: qText }) }); } catch { r = null; }
    setDcBusy(false);
    const b = (r && r.body) || {};
    if (r && r.ok && Array.isArray(b.matches)) { setDcResult({ matches: b.matches }); return; }
    const errKey = b.code === "not_member" ? "discordNotMember"
      : b.code === "fleet_admin" ? "discordFleetAdmin"
      : b.code === "rate_limited" ? "discordRateLimited"
      : b.code === "invalid_query" ? "discordInvalid"
      : "discordFailed";
    setDcResult({ error: ga(errKey) });
  };
  const addDiscordMatch = (m) => {
    const k = accountKey(m);
    setKnownDiscord((prev) => ({ ...prev, [k]: { username: m.username, displayName: m.displayName, avatarUrl: m.avatarUrl } }));
    if (!(f.grants && own(f.grants, k))) {
      setGrant(k, { ...(m.displayName ? { name: m.displayName.slice(0, 100) } : {}), instances: [] });
    }
    setViewedGuest(k); setEditing(k);
  };
  const createTelegramInvite = async () => {
    if (tgBusy || !activeTgConn) return;
    setTgBusy(true); setTgError(""); setTgCreated(null);
    let r = null;
    try {
      const label = tgLabel.trim();
      r = await api("/api/settings/guests/telegram-invite", {
        method: "POST",
        body: JSON.stringify({ adapterId: activeTgConn, ...(label ? { label } : {}) }),
      });
    } catch { r = null; }
    setTgBusy(false);
    const b = (r && r.body) || {};
    if (r && r.ok && b.invite && b.invite.url) {
      setTgCreated(b.invite);
      setTgLabel("");
      load();
      return;
    }
    const errKey = b.code === "bot_username_unavailable" ? "tgNoBotUsername"
      : b.code === "limit_reached" ? "tgLimitReached"
      : b.code === "rate_limited" ? "tgRateLimited"
      : "tgFailed";
    setTgError(ga(errKey));
  };
  const cancelTelegramInvite = async (id) => {
    if (tgCancelling) return;
    setTgCancelling(id);
    let r = null;
    try { r = await api("/api/settings/guests/telegram-invite/cancel", { method: "POST", body: JSON.stringify({ id }) }); } catch { r = null; }
    setTgCancelling("");
    if (r && r.ok) {
      if (tgCreated && tgCreated.id === id) setTgCreated(null);
      toast(ga("tgCancelled"));
      load();
    } else {
      toast(ga("tgCancelFailed"), false);
    }
  };
  const copyTelegramLink = async (url) => {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(url);
        toast(ga("tgCopied"));
        return;
      }
    } catch { /* fall through */ }
    toast(ga("tgCopyFailed"), false);
  };
  const addTelegramInvite = (inv) => {
    if (!inv || !inv.redeemedUserId) return;
    const k = `${inv.adapterId}:${inv.redeemedUserId}`;
    const displayName = inv.redeemedDisplayName || inv.label || inv.redeemedUserId;
    setKnownTelegram((prev) => ({ ...prev, [k]: { username: inv.redeemedUsername || "", displayName } }));
    if (!(f.grants && own(f.grants, k))) {
      setGrant(k, { ...(displayName ? { name: displayName.slice(0, 100) } : {}), instances: [] });
    }
    setViewedGuest(k); setEditing(k);
  };
  // "Start from today's guests": each guest's current reach, as a grant (staged like any edit).
  const convert = () => {
    const grants = {};
    for (const g of guests) if (g.scope && g.scope.length) grants[accountKey(g)] = { ...(g.name ? { name: g.name } : {}), instances: [...g.scope] };
    set({ grants });
  };
  const signOut = async (person) => {
    const yes = await confirmDialog({ title: tn("guestSignOutTitle"), message: tn("guestSignOutConfirm", person.name), confirmLabel: tn("guestSignOut"), danger: true });
    if (!yes) return;
    let r = null;
    try { r = await api("/api/settings/guests/revoke", { method: "POST", body: JSON.stringify({ adapterId: person.adapterId, userId: person.userId }) }); } catch { r = null; }
    if (r && r.ok) { toast(tn(r.body && r.body.durable === false ? "guestSignedOutNotDurable" : "guestSignedOut", person.name)); load(); }
    else toast(tn("guestSignOutFailed"), false);
  };
  const sendCode = async (person) => {
    setSendState((s) => ({ ...s, [person.key]: { sending: true } }));
    let r = null;
    try { r = await api("/api/settings/guests/send-code", { method: "POST", body: JSON.stringify({ adapterId: person.adapterId, userId: person.userId }) }); } catch { r = null; }
    const b = (r && r.body) || {};
    const until = b.outcome === "sent" ? Date.now() + COOLDOWN_MS : b.outcome === "wait" ? Date.now() + (b.retryAfterMs || COOLDOWN_MS) : 0;
    setSendState((s) => ({ ...s, [person.key]: { result: { ...b, at: Date.now() }, until } }));
    setNow(Date.now());
    if (b.outcome === "wait") toast(tn("grantsWait"), false);
    else if (b.outcome === "admin_limit") toast(tn("grantsAdminLimit"), false);
    else if (b.outcome !== "sent" && b.outcome !== "dm_failed") toast(tn("grantsCodeFailed", guestCodeReason(b)), false);
    load();
  };
  /** The state pill: what happened last with this person's code, or whether they are signed in. */
  const pill = (person) => {
    const mine = sendState[person.key];
    // #2365 review (P3): the time it was sent, captured once — never "now" on every render.
    const code = (mine && mine.result && mine.result.outcome) ? mine.result : person.guest && person.guest.code;
    if (code && code.outcome === "dm_failed") {
      const text = code.platform === "telegram" && code.startUrl ? tn("grantsDmFailedTg", person.name, code.startUrl)
        : code.platform === "discord" && /cannot send messages|50007|unknown (?:user|member)/i.test(code.reason || "") ? ga("dmFailedDiscord", person.name)
        : tn("grantsDmFailed", person.name, code.reason || "");
      return html`<span class="g-state warn" role="status">${text}</span>`;
    }
    if (code && code.outcome === "sent" && code.expiresAt && code.expiresAt > now) return html`<span class="g-state sent">${tn("grantsSent", clock(code.at || now), clock(code.expiresAt))}</span>`;
    const g = person.guest;
    return g && (g.sessions || g.devices) ? html`<span class="g-state on">${tn("grantsSignedIn", g.devices || g.sessions)}</span>` : html`<span class="g-state">${tn("grantsNotSignedIn")}</span>`;
  };

  const rows = f.grants ? [...new Set([...Object.keys(f.grants), ...Object.keys(original.grants || {})])] : [];
  const activeGuest = rows.includes(editing) ? editing : rows.includes(viewedGuest) ? viewedGuest : rows[0];
  const q = query.trim().toLowerCase();
  const candidates = (people || []).filter((p) => !(f.grants && own(f.grants, accountKey(p))))
    .filter((p) => !q || [p.name, p.username, p.userId].some((x) => typeof x === "string" && x.toLowerCase().includes(q))).slice(0, 8);

  return html`<section class="card s-guests" id="guests"><h3>${tn("guestsTitle")}</h3>
    <p class="note">${tn("grantsHint")}</p>
    <fieldset class="s-guest-fields" disabled=${readOnly}>
<div class="s-guest-policy"><div>      <label class=${`check${f.enabled !== original.enabled ? " s-dirty" : ""}`}><input class="s-ui-toggle" id="guestsEnabled" type="checkbox" checked=${f.enabled} onChange=${(e) => set({ enabled: e.target.checked })} /><span>${tn("guestsEnabled")}</span></label>
      <p class="note">${tn("guestsEnabledHint")}</p>
</div><div>      <label class=${`check${f.chat !== original.chat ? " s-dirty" : ""}`}><input class="s-ui-toggle" id="guestsChat" type="checkbox" checked=${f.chat} onChange=${(e) => set({ chat: e.target.checked })} /><span>${tn("guestsChat")}</span></label>
      ${(() => { const note = guestChatNote(f, original); return html`<p class="note" id="guestsChatState">${note.policy}${note.signIn ? html` <strong>${note.signIn}</strong>` : null}</p>`; })()}
</div></div>
      ${/* M-3276: a guest's sign-in length and idle sign-out (web.guests.session), as the local session fields. */ ""}
      <div class="s-guest-session" id="guestSession">
        <h4>${tn("guestSessionTitle")}</h4>
        <div class="grid2">
          <div class=${`field${f.sAbs.trim() !== original.sAbs.trim() ? " s-dirty" : ""}`}><label for="guestSessionAbsolute">${tn("guestSessionAbsolute")}<${Impact} schema=${ctx.schema || DEFAULT_SCHEMA} field="web.guests.session.absolute_hours" /></label>
            <input id="guestSessionAbsolute" type="number" min=${GUEST_SESSION.absMin} max=${GUEST_SESSION.absMax} step="any" class=${sessionCheck.abs ? "invalid" : ""} value=${f.sAbs} onInput=${(e) => set({ sAbs: e.target.value })} />
            <${Feedback} error=${sessionCheck.abs} />
            ${f.sAbs.trim() === "" ? html`<${InEffect} text=${tn("hoursValue", GUEST_SESSION.absDefault)} />` : null}</div>
          <div class=${`field${f.sIdle.trim() !== original.sIdle.trim() ? " s-dirty" : ""}`}><label for="guestSessionIdle">${tn("guestSessionIdle")}<${Impact} schema=${ctx.schema || DEFAULT_SCHEMA} field="web.guests.session.idle_minutes" /></label>
            <input id="guestSessionIdle" type="number" min=${GUEST_SESSION.idleMin} max=${GUEST_SESSION.idleMax} step="any" class=${sessionCheck.idle ? "invalid" : ""} value=${f.sIdle} onInput=${(e) => set({ sIdle: e.target.value })} />
            <${Feedback} error=${sessionCheck.idle} />
            ${f.sIdle.trim() === "" && !sessionCheck.abs ? html`<${InEffect} text=${tn("minutesValue", sessionCheck.idleNow)} why=${sessionCheck.idleNow < GUEST_SESSION.idleDefault ? tn("cappedBySession") : null} />` : null}</div>
        </div>
        <p class="note" id="guestSessionNote">${tn("guestSessionNote")}</p>
      </div>
      ${failed ? html`<p class="note" role="status">${tn("guestsLoadFailed")} <button type="button" class="btn btn-sm" onClick=${load}>${t("app.retry")}</button></p>`
        : !overview ? html`<${Skeleton} variant="rows" lines=${3} />` : null}
      ${!f.grants && overview ? html`<div class="g-legacy"><p class="note">${tn("grantsLegacy")}</p>
        ${readOnly ? null : html`<button type="button" class="btn btn-sm" id="grantsConvert" onClick=${convert}>${tn("grantsConvert")}</button>`}</div>` : null}
<div class="s-guest-workbench"><section class="s-guest-list-card"><h4>${layoutText("revGuestManagement")}</h4>
      <div class="s-guest-columns" aria-hidden="true"><span>${tn("guestsTitle")}</span><span>${layoutText("revVisibleAgents")}</span><span>${layoutText("revGuestLevel")}</span><span>${tn("settingsButton")}</span></div>
      ${!rows.length ? html`<p class="note" id="grantsNone">${tn("grantsNoneYet")}</p>` : html`<ul class="guest-list">${rows.map(k => {
        const person=who(k), grant=f.grants?.[k] || original.grants?.[k];
        return html`<li key=${k} class=${`guest-summary${activeGuest === k ? " is-selected" : ""}`}>
          <span class="g-summary-name"><strong>${person.name}</strong><small>${PLATFORMS[person.platform] || person.platform}</small></span>
          <span class="g-summary-agents">${(grant?.instances || []).map(n => html`<span key=${n}>${shownName(rooms,n)}</span>`)}</span>
          <span>${tn(levelOf(grant) === "trusted" ? "grantsLevelTrusted" : "grantsLevelChat")}</span>
          <button type="button" class="btn btn-sm" aria-pressed=${activeGuest === k ? "true" : "false"} aria-controls=${`guest-detail-${encodeURIComponent(k)}`} onClick=${() => {setViewedGuest(k);setEditing(k);}}>${tn("settingsButton")}</button>
        </li>`;
      })}</ul>`}</section>
      <aside class="s-guest-detail-card" aria-label=${layoutText("revGuestDetail")}>${rows.map((k) => {
        const person = who(k), draft = f.grants && f.grants[k], saved = original.grants && original.grants[k];
        const removed = !draft, added = !saved, dirty = removed || added || !sameGrant(draft, saved);
        const applied = !!saved && saved.instances.length > 0 && !dirty;
        const ss = sendState[k] || {}, cooling = ss.until && ss.until > now;
        return html`<section key=${k} hidden=${!readOnly && activeGuest !== k} id=${`guest-detail-${encodeURIComponent(k)}`} class=${`guest-row${dirty ? " s-dirty" : ""}${removed ? " g-removed" : ""}`} data-account=${k}>
          <div class="g-head"><span class="g-av" aria-hidden="true">${(person.name || "?").slice(0, 1).toUpperCase()}</span>
            <div class="g-id"><strong>${person.name}</strong> <span class="note">${PLATFORMS[person.platform] || person.platform}${person.username ? ` · @${person.username}` : ""}</span></div>
            ${removed ? html`<span class="g-state">${tn("grantsWillBeRemoved")}</span>` : added ? html`<span class="g-state">${tn("grantsNew")}</span>` : pill(person)}</div>
          <div class="g-chips">${((draft || saved).instances || []).map((n) => html`<span key=${n} class="g-chip" title=${shownName(rooms, n) !== n ? n : undefined}>${shownName(rooms, n)}</span>`)}</div>
          ${draft && !draft.instances.length ? html`<p class="note g-error" role="alert">${tn("grantsNoAgents")}</p>` : null}
          ${draft ? html`<div class=${`g-level${levelOf(draft) !== levelOf(saved) && saved ? " s-dirty" : ""}`}>
            <span class="note" id=${`level-${k}`}>${tn("grantsLevel", person.name)}</span>
            <div class="seg-inline" role="group" aria-labelledby=${`level-${k}`}>${["chat", "trusted"].map((l) => html`<button key=${l} type="button"
              class=${`btn btn-sm${levelOf(draft) === l ? " btn-primary" : ""}`} aria-pressed=${levelOf(draft) === l ? "true" : "false"} data-level=${l}
              onClick=${() => setGrant(k, { ...draft, level: l === "trusted" ? "trusted" : undefined })}>${tn(l === "trusted" ? "grantsLevelTrusted" : "grantsLevelChat")}</button>`)}</div>
            ${levelOf(draft) === "trusted" ? html`<p class="note">${tn("grantsLevelTrustedHint")}</p>` : null}</div>` : null}
          ${editing === k && draft ? html`<div class="g-edit"><p class="note">${tn("grantsMaySee", person.name)}</p>
            <${Names} id=${`grant-${k}`} all=${instances} rooms=${rooms} value=${draft.instances} wrote=${person.wrote} onChange=${(list) => setGrant(k, { ...draft, instances: list })} /></div>` : null}
          ${readOnly ? null : html`<div class="guest-actions">
            ${draft ? html`<button type="button" class="btn btn-sm" aria-expanded=${editing === k ? "true" : "false"} onClick=${() => setEditing(editing === k ? null : k)}>${tn("grantsEditAgents")}</button>` : null}
            ${draft ? html`<button type="button" class="btn btn-sm g-send" disabled=${!applied || ss.sending || cooling || !f.enabled || !original.enabled}
              title=${applied ? (person.platform ? tn("grantsPublicLinkNote") : undefined) : tn("grantsSendSaveFirst")} onClick=${() => sendCode(person)}>
              ${ss.sending ? tn("grantsSending") : cooling ? tn("grantsSendAgain", `0:${String(Math.ceil((ss.until - now) / 1000)).padStart(2, "0")}`) : tn("grantsSend")}</button>` : null}
            ${draft ? html`<button type="button" class="btn btn-sm btn-danger" onClick=${() => setGrant(k, null)}>${tn("grantsRemove")}</button>`
              : html`<button type="button" class="btn btn-sm" onClick=${() => setGrant(k, { ...saved })}>${tn("grantsUndoRemove")}</button>`}
            ${person.guest && (person.guest.sessions || person.guest.devices) ? html`<button type="button" class="btn btn-sm" onClick=${() => signOut(person)}>${tn("guestSignOut")}</button>` : null}
          </div>`}
        </section>`;
      })}${!rows.length ? html`<p class="note">${layoutText("revSelectGuest")}</p>` : null}</aside></div>
      ${readOnly ? null : html`<details class="s-guest-add"><summary>${tn("grantsAdd")}</summary><div>
        <input type="search" class="input g-search" id="grantsSearch" value=${query} aria-label=${tn("grantsSearch")} placeholder=${tn("grantsSearch")} onInput=${(e) => setQuery(e.target.value)} />
        ${people === null ? html`<${Skeleton} variant="rows" lines=${3} />` : !candidates.length ? html`<p class="note" id="grantsNoPeople">${tn("grantsNoPeople")}</p>`
          : html`<ul class="g-pick">${candidates.map((p) => html`<li key=${accountKey(p)} class="g-cand" data-account=${accountKey(p)}>
            <span class="g-av" aria-hidden="true">${(p.name || "?").slice(0, 1).toUpperCase()}</span>
            <div class="g-id"><strong>${p.name}</strong> <span class="note">${PLATFORMS[p.platform] || p.platform}${p.username ? ` · @${p.username}` : ""} · <span class="g-when">${tn("grantsLastSeen", dateTimeText(p.lastSeen))}</span></span>
              ${p.instances && p.instances.length ? html`<div class="note">${wroteTo(p.instances)}</div>` : null}</div>
            <button type="button" class="btn btn-sm" onClick=${() => { const k = accountKey(p); setGrant(k, { ...(p.name ? { name: p.name } : {}), instances: choosable.filter((n) => (p.instances || []).includes(n)) }); setViewedGuest(k); setEditing(k); }}>${tn("grantsChoose")}</button></li>`)}</ul>`}
        ${discordConnections.length ? html`<div class="g-discord-add" id="grantsDiscordAdd">
          <h4>${ga("discordTitle")}</h4>
          <p class="note">${ga("discordHint")}</p>
          <div class="g-discord-form">
            ${discordConnections.length > 1 ? html`<select class="input" id="grantsDiscordConn" aria-label=${ga("discordConnection")} value=${activeDcConn} onChange=${(e) => { setDcConn(e.target.value); setDcResult(null); }}>${discordConnections.map((c) => html`<option key=${c.id} value=${c.id}>${c.id}</option>`)}</select>` : null}
            <input type="text" class="input g-search" id="grantsDiscordQuery" value=${dcQuery} aria-label=${ga("discordPlaceholder")} placeholder=${ga("discordPlaceholder")}
              onInput=${(e) => setDcQuery(e.target.value)} onKeyDown=${(e) => { if (e.key === "Enter" && !e.isComposing && !dcBusy) { e.preventDefault(); lookupDiscord(); } }} />
            <button type="button" class="btn btn-sm" id="grantsDiscordLookup" disabled=${dcBusy || !dcQuery.trim()} onClick=${lookupDiscord}>${dcBusy ? ga("discordLooking") : ga("discordLookup")}</button>
          </div>
          ${dcResult && dcResult.error ? html`<p class="note g-error" id="grantsDiscordError" role="alert">${dcResult.error}</p>` : null}
          ${dcResult && Array.isArray(dcResult.matches) ? html`<ul class="g-pick" id="grantsDiscordMatches">${dcResult.matches.map((m) => {
            const k = accountKey(m), exists = !!(f.grants && own(f.grants, k));
            return html`<li key=${k} class="g-cand" data-account=${k}>
              ${isSafeAvatarDataUrl(m.avatarUrl) ? html`<img class="g-av g-av-img" src=${m.avatarUrl} alt="" />`
                : html`<span class="g-av" aria-hidden="true">${(m.displayName || m.username || "?").slice(0, 1).toUpperCase()}</span>`}
              <div class="g-id"><strong>${m.displayName}</strong> <span class="note">${PLATFORMS.discord}${` · @${m.username} · ${m.userId}`}</span></div>
              <button type="button" class="btn btn-sm" onClick=${() => addDiscordMatch(m)}>${exists ? ga("discordAdded") : ga("discordChoose")}</button></li>`;
          })}</ul>` : null}
        </div>` : null}
        ${telegramConnections.length ? html`<div class="g-tg-add" id="grantsTgAdd">
          <div class="g-tg-head"><h4>${ga("tgTitle")}</h4>
            <button type="button" class="btn btn-sm" id="grantsTgRefresh" onClick=${load}>${ga("tgRefresh")}</button></div>
          <p class="note">${ga("tgHint")}</p>
          <div class="g-tg-form">
            ${telegramConnections.length > 1 ? html`<select class="input" id="grantsTgConn" aria-label=${ga("tgConnection")} value=${activeTgConn} onChange=${(e) => { setTgConn(e.target.value); setTgError(""); }}>${telegramConnections.map((c) => html`<option key=${c.id} value=${c.id}>${c.id}</option>`)}</select>` : null}
            <input type="text" class="input g-search" id="grantsTgLabel" maxlength="80" value=${tgLabel} aria-label=${ga("tgLabelPlaceholder")} placeholder=${ga("tgLabelPlaceholder")}
              onInput=${(e) => setTgLabel(e.target.value)} onKeyDown=${(e) => { if (e.key === "Enter" && !e.isComposing && !tgBusy) { e.preventDefault(); createTelegramInvite(); } }} />
            <button type="button" class="btn btn-sm" id="grantsTgCreate" disabled=${tgBusy || !activeTgConn} onClick=${createTelegramInvite}>${tgBusy ? ga("tgCreating") : ga("tgCreate")}</button>
          </div>
          ${tgError ? html`<p class="note g-error" id="grantsTgError" role="alert">${tgError}</p>` : null}
          ${tgCreated ? html`<div class="g-tg-created" id="grantsTgCreated">
            <div class="g-tg-form">
              <input type="text" class="input g-tg-link" id="grantsTgLinkUrl" readonly value=${tgCreated.url} aria-label=${ga("tgTitle")} onFocus=${(e) => e.target.select && e.target.select()} />
              <button type="button" class="btn btn-sm" id="grantsTgCopy" onClick=${() => copyTelegramLink(tgCreated.url)}>${ga("tgCopy")}</button>
            </div>
            <p class="note">${ga("tgShownOnce")}</p>
          </div>` : null}
          ${telegramInvites.length ? html`<ul class="g-pick" id="grantsTgInvites">${telegramInvites.map((inv) => {
            if (inv.redeemedAt && inv.redeemedUserId) {
              const k = `${inv.adapterId}:${inv.redeemedUserId}`, exists = !!(f.grants && own(f.grants, k));
              const shown = inv.redeemedDisplayName || inv.label || inv.redeemedUserId;
              return html`<li key=${inv.id} class="g-cand" data-invite=${inv.id} data-account=${k}>
                <span class="g-av" aria-hidden="true">${shown.slice(0, 1).toUpperCase()}</span>
                <div class="g-id"><strong>${shown}</strong> <span class="note">${PLATFORMS.telegram}${inv.redeemedUsername ? ` · @${inv.redeemedUsername}` : ""}${inv.label && inv.label !== shown ? ` · ${inv.label}` : ""} · ${ga("tgLinked")}</span></div>
                <button type="button" class="btn btn-sm" onClick=${() => addTelegramInvite(inv)}>${exists ? ga("discordAdded") : ga("discordChoose")}</button></li>`;
            }
            const title = inv.label || PLATFORMS.telegram;
            return html`<li key=${inv.id} class="g-cand" data-invite=${inv.id}>
              <span class="g-av" aria-hidden="true">${title.slice(0, 1).toUpperCase()}</span>
              <div class="g-id"><strong>${title}</strong> <span class="note">${PLATFORMS.telegram}${telegramConnections.length > 1 ? ` · ${inv.adapterId}` : ""} · <span class="g-when">${ga("tgWaiting", dateTimeText(inv.expiresAt))}</span></span></div>
              <button type="button" class="btn btn-sm" disabled=${tgCancelling === inv.id} onClick=${() => cancelTelegramInvite(inv.id)}>${ga("tgCancel")}</button></li>`;
          })}</ul>` : null}
        </div>` : null}</div></details>`}
    </fieldset>
    ${overview && overview.audit ? html`<details class="s-guest-audit"><summary>${tn("grantsRecent")}</summary>${!overview.audit.length ? html`<p class="note" id="grantsRecentNone">${tn("grantsRecentNone")}</p>`
      : html`<ul class="g-audit" id="grantsRecentList">${overview.audit.map((e, i) => html`<li key=${`${e.at}-${i}`} class="g-audit-row" data-kind=${e.kind}>
        <span class="g-when">${dateTimeText(e.at)}</span> <strong>${e.name}</strong>
        ${e.kind === "grant" ? html`${e.added.map((n) => html` <span key=${`+${n}`} class="g-wrote g-add">+${n}</span>`)}${e.removed.map((n) => html` <span key=${`-${n}`} class="g-wrote g-del">−${n}</span>`)}${e.level ? html` <span class="g-wrote g-level-to">${tn("grantsAuditLevel", tn(e.level === "trusted" ? "grantsLevelTrusted" : "grantsLevelChat"))}</span>` : null}
          <span class="note"> · <span class="g-wrote">${tn(e.via === "confirmed" ? "grantsAuditConfirmed" : "grantsAuditDirect")}</span>${e.endedSessions ? html` · <span class="g-wrote">${tn("grantsAuditEnded", e.endedSessions)}</span>` : null}</span>`
        : html` <span class="note">${e.outcome === "sent" ? tn("grantsAuditCodeSent") : tn("grantsAuditCodeNot", auditOutcome(e.outcome))}</span>`}</li>`)}</ul>`}</details>` : null}
    ${status && status.kind === "waiting" ? html`<p class="note" role="status">${tn("grantsWaiting")}</p>` : null}
    ${status && status.kind === "failed" ? html`<p class="note g-error" role="alert">${tn("grantsSaveFailed", status.error)}</p>` : null}
  </section>`;
}

/** The current Settings page's name for it (panel-settings.js), until the new shell mounts GuestsSection directly. */
export const GuestsCard = GuestsSection;

/**
 * #2347 search: this section's entries, in the registry's shape (web-claude's settings-registry.js merges them in when it
 * lands): id, section, card, label, the words a search finds it by, and the config key.
 */
/** #2390: the send-code outcomes (fleet-manager sendGuestCodeByAdmin) and their words. */
export const CODE_REASONS = { guests_off: "codeGuestsOff", admin: "codeAdmin", nothing: "codeNothing", starting: "codeStarting", paused: "codePaused", busy: "codeBusy", revoked: "codeRevoked" };
/** Why a code was not sent, in this page's language (the server's `error` is English): by its outcome, else as sent. */
/** #2499 review (P3): a code's outcome in the audit, in words — the toasts' words, plus the outcomes only the audit shows. */
const AUDIT_OUTCOMES = { dm_failed: "grantsAuditDmFailed", wait: "grantsAuditWait", admin_limit: "grantsAuditAdminLimit" };
const auditOutcome = (outcome) => (Object.prototype.hasOwnProperty.call(AUDIT_OUTCOMES, outcome) ? tn(AUDIT_OUTCOMES[outcome]) : guestCodeReason({ outcome }));
export const guestCodeReason = (b) => (Object.prototype.hasOwnProperty.call(CODE_REASONS, b.outcome) ? tn(CODE_REASONS[b.outcome]) : b.error || b.outcome || "?");
// The search entries live in settings-guests-entries.js (no imports): settings-registry reads them, and this file uses
// settings-dialogs, which reads settings-registry — kept apart, neither import waits on the other (M-3276).
export { GUESTS_SETTINGS } from "./settings-guests-entries.js";
