import { closedChatText } from "./hub-closed-chat-strings.js";
import { hi } from "./hub-agent-intro.js";
import {hp} from "./hub-personal-agent-strings.js";
// M-3092 PR 2 (Hub rooms, track U): a room's composer — the Fleet chat's own ComposerInput, its palette (`cmd-palette`)
// and its reply bar (`reply-bar`), with what a room adds (docs/design/hub-rooms-ux.md §4):
// - typing `@` opens a menu: 「@所有 Agent」 (when this room lets me), 「@房間助理」 (when the room has one), each agent
//   (its owner and status dot; filtered by name or owner), then the people (an @ to a person only reminds them);
// - with @所有 Agent in the text, a line above says how many answer now and how many after they come back;
// - `/` is plain text here (no slash commands); a refusal is worded where the Fleet chat words "Not sent: …".
import { html, useEffect, useLayoutEffect, useMemo, useState, useRef } from "/assets/app-html.js";
import { useStore } from "/assets/app-store.js";
import { shellStore } from "/assets/shell-core.js";
import { ComposerInput, touchScreen } from "/assets/chat-composer.js";
import { register, t } from "/assets/app-i18n.js";
register("hubExternalComposer",{
  "en": {
    "external": "External agent"
  },
  "zh-TW": {
    "external": "外部 Agent"
  }
});
import { Icon } from "/assets/ui-icons.js";
import { hroom } from "./hub-room-strings.js";
import { silentHint } from "./hub-room-silent.js";
import { presenceDot } from "./hub-room-presence.js";
import { pasteToAttach } from "./hub-attachments.js";
import { holdSend, registerDraftSource } from "/assets/page-reload.js";

const ONLINE = new Set(["online", "idle", "working"]);
const agentsOf = (detail) => (detail?.members || []).filter((m) => m.kind === "agent" || m.kind === "later");

/** Lumen (spec §4): where the room's long placeholder doesn't fit (a phone), the short one. */
const SHORT_QUERY = "(max-width: 599px)";
function useShortPlaceholder() {
  const q = typeof matchMedia === "function" ? matchMedia(SHORT_QUERY) : null;
  const [short, setShort] = useState(() => !!q?.matches);
  useEffect(() => { if (!q) return; const on = () => setShort(q.matches); q.addEventListener?.("change", on); return () => q.removeEventListener?.("change", on); }, []);
  return short;
}

/** The @ token being typed at `caret` (from an `@` after a space or the start to the caret), or null. */
export function mentionAt(value, caret) {
  const before = String(value || "").slice(0, caret), at = before.lastIndexOf("@");
  if (at < 0 || (at > 0 && !/\s/.test(before[at - 1]))) return null;
  const q = before.slice(at + 1);
  return /[\s]/.test(q) ? null : { start: at, query: q };
}

/** The @ menu (spec §4), in its order; `query` filters agents and people by name or owner. */
export function mentionOptions(detail, query = "") {
  const q = String(query || "").toLowerCase(), hit = (...v) => !q || v.some((x) => String(x || "").toLowerCase().includes(q));
  const agents = agentsOf(detail), manager = detail?.me?.role === "manager", out = [];
  if ((detail?.settings?.allMention !== false || manager) && agents.length && hit(hroom("mentionAll")))
    out.push({ kind: "all", key: "all", label: hroom("mentionAll"), hint: hroom("mentionAllHint", String(agents.length)) });
  if ((detail?.members || []).some((m) => m.kind === "assistant") && hit(hroom("mentionAssistant")))
    out.push({ kind: "assistant", key: "assistant", label: hroom("mentionAssistant"), hint: hi("assistant") });
  for (const a of agents) if (hit(a.name, a.owner?.name)) out.push({ kind: "agent", key: a.id, label: `@${a.name}`, ...(a.answerOnly?{answerOnly:true}:{}), hint: [silentHint(a)||a.intro,a.answerOnly?hp("answerOnlyAsker"):a.owner?.name].filter(Boolean).join(" · "), dot: presenceDot(a.presence, a.presenceReason) });
  for(const a of (detail?.members||[]).filter(m=>m.kind==="external")) if(hit(a.name,a.owner?.name))
    out.push({kind:"external",key:a.id,label:`@${a.name}`,hint:[t("hubExternalComposer.external"),a.owner?.name].join(" · ")});
  for (const p of (detail?.members || []).filter((m) => m.kind === "person" && m.id !== detail?.me?.id)) if (hit(p.name)) out.push({ kind: "person", key: p.id, label: `@${p.name}`, hint: "" });
  return out;
}

// `@Name` not followed by an ASCII word character or `-` (as agents have always been read: "@研發助理幫我看" names it, no
// space needed). `person`: also not after an ASCII letter, digit, `_`, `@` or `\` — an email address or an escaped @ names no one.
const atName = (name, flags = "", person = false) =>
  new RegExp(`${person ? "(?<![A-Za-z0-9_@\\\\])" : ""}@${String(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`, flags);
/**
 * The mentions a text names (spec seam 1: "all", "assistant" or an agent's exposure id), read from the text as sent.
 * M-3298: and each person it @s (their member id) — the reminder the @ menu promises: their room list's @ and their page's
 * ping (hub-room-unread.js) read it from the message's mentions. A longer name is read first, so "@Alex Chen" is not also
 * "@Alex"; never me; a name two members share, no one. It is the page's preview: the Hub resolves who a person's @ reminds
 * from the text itself (hub/rooms/service.ts post()), and keeps from what a page sends only what routes (@all, assistant, agents).
 */
export function mentionsIn(text, detail) {
  const s = String(text || ""), out = [];
  if (s.includes(hroom("mentionAll"))) out.push("all");
  if (s.includes(hroom("mentionAssistant"))) out.push("assistant");
  for (const a of agentsOf(detail)) if (atName(a.name).test(s)) out.push(a.id);
  const external = (detail?.members || []).filter(m => m.kind === "external");
  const me = detail?.me?.id, named = [
    ...external.map(a => ({ name: a.name, external: a.id, person: null })),
    ...agentsOf(detail).map((a) => ({ name: a.name, person: null })),
    ...(detail?.members || []).filter((m) => m.kind === "person" && m.name).map((m) => ({ name: m.name, person: m.id }))]
    .sort((x, y) => String(y.name).length - String(x.name).length);
  // A name two members share names no one (as the Hub reads it, #4132 review F1): the Hub decides who is reminded.
  const shared = new Map();
  for (const n of named) { const k = String(n.name).toLocaleLowerCase("en-US"); shared.set(k, (shared.get(k) || 0) + 1); }
  // A broadcast or assistant label cannot address a local program, even
  // when it shares a prefix with one. Keep matching longest names first.
  const reserved = /@(All agents|Room assistant|所有 Agent|房間助理|all)(?![\w-])/gi;
  let rest = external.length ? s.replace(reserved, hit => " ".repeat(hit.length)) : s;
  for (const n of named) {
    if (n.external) {
      const token = new RegExp(`(?:^|\\s)${atName(n.name).source}`, "g");
      if (shared.get(n.name.toLocaleLowerCase("en-US")) === 1 && token.test(rest)) out.push(n.external);
      rest = rest.replace(token, hit => " ".repeat(hit.length));
      continue;
    }
    if (!atName(n.name, "", !!n.person).test(rest)) continue;
    if (n.person && n.person !== me && shared.get(String(n.name).toLocaleLowerCase("en-US")) === 1) out.push(n.person);
    rest = rest.replace(atName(n.name, "g", !!n.person), (hit) => " ".repeat(hit.length));
  }
  return [...new Set(out)];
}

/**
 * M-3533 (#4355 review): who a mention put in the box stands for — the office card's "@ it" and the members panel's — is
 * that member, not every member of its name. A binding is one mention where it was put: { name, id, start } (its `@name`
 * at `start`). Edits move or retire it (shiftBindings); only one still whole at its place binds (intactBindings).
 */
const tokenAt = (s, b) => s.startsWith(`@${b.name}`, b.start) && !/[\w-]/.test(s.charAt(b.start + 1 + b.name.length));
/**
 * The edit that turned `prev` into `next`, from the box's selection when it began ({ start, end }) and its caret after
 * (`caret`): prev[a, b) became next[a, caret) — typing, a paste, a cut, Backspace or Delete, an IME's composed text — or
 * null when those do not account for the change (the change is then not the box's own: see shiftBindings).
 */
export function editRange(prev, next, sel, caret) {
  const a0 = String(prev || ""), b0 = String(next || "");
  if (!sel || !Number.isInteger(sel.start) || !Number.isInteger(sel.end) || !Number.isInteger(caret)) return null;
  const a = Math.min(sel.start, caret), b = caret - (b0.length - a0.length);
  if (a < 0 || b < a || b > a0.length || caret > b0.length) return null;
  return a0.slice(0, a) === b0.slice(0, a) && a0.slice(b) === b0.slice(caret) ? { a, b, c: caret } : null;
}
/**
 * The bindings after the text changed from `prev` to `next` by `range` (editRange: prev[a, b) became next[a, c)): a
 * mention wholly before the edit stays, one wholly after it moves by the change in length, one the edit touches is gone
 * (deleted or edited: a later pick or a name retyped by hand cannot revive it). With no range, the edit could be anywhere
 * the two texts allow (two identical mentions: either one) — every binding it could have touched is gone, none is moved
 * onto another member's mention.
 */
export function shiftBindings(prev, next, bindings = [], range = null) {
  const a0 = String(prev || ""), b0 = String(next || ""), list = Array.isArray(bindings) ? bindings : [];
  if (a0 === b0) return list;
  const d = b0.length - a0.length;
  let lo, hi;
  if (range) { lo = range.a; hi = range.b; } else {
    // The earliest and the latest the edit can be: the longest common start first, and the longest common end first.
    let p = 0; while (p < a0.length && p < b0.length && a0[p] === b0[p]) p++;
    let q = 0; while (q < a0.length - p && q < b0.length - p && a0[a0.length - 1 - q] === b0[b0.length - 1 - q]) q++;
    let q2 = 0; while (q2 < a0.length && q2 < b0.length && a0[a0.length - 1 - q2] === b0[b0.length - 1 - q2]) q2++;
    let p2 = 0; while (p2 < a0.length - q2 && p2 < b0.length - q2 && a0[p2] === b0[p2]) p2++;
    lo = Math.min(p, p2); hi = Math.max(a0.length - q, a0.length - q2);
  }
  return list.flatMap((x) => {
    const end = x.start + 1 + x.name.length;
    if (end <= lo) return [x];
    if (x.start >= hi) return [{ ...x, start: x.start + d }];
    return [];
  });
}
/** The bindings still whole where they were put in `text`. */
export const intactBindings = (text, bindings = []) => (Array.isArray(bindings) ? bindings : [])
  .filter((b) => b && typeof b.name === "string" && typeof b.id === "string" && Number.isInteger(b.start) && tokenAt(String(text || ""), b));
/**
 * The mentions `text` sends: as read (mentionsIn), except that a name whose every `@name` is a bound mention sends the
 * members bound — two agents called Notes, picked one each, send those two; one picked and one typed by hand reads as
 * typed (both).
 */
export function boundMentions(text, detail, bindings = []) {
  const s = String(text || ""), out = mentionsIn(s, detail), live = intactBindings(s, bindings);
  if (!live.length) return out;
  const byName = new Map();
  for (const b of live) { const k = b.name.toLocaleLowerCase("en-US"); byName.set(k, [...(byName.get(k) || []), b]); }
  let result = out;
  for (const [k, list] of byName) {
    const name = list[0].name, said = (s.match(atName(name, "g")) || []).length;
    if (list.length < said) continue;
    const same = new Set([...agentsOf(detail), ...(detail?.members || []).filter(m => m.kind === "external")].filter((a) => String(a.name).toLocaleLowerCase("en-US") === k).map((a) => a.id));
    result = [...result.filter((id) => !same.has(id)), ...list.map((b) => b.id)];
  }
  return [...new Set(result)];
}

// M-3308: the paste helpers live with the Hub's files (hub-attachments.js), shared with the 1:1 question's composer (M-3311).
export { LONG_PASTE_CHARS, pastedFile } from "./hub-attachments.js";

/** Above the box when @所有 Agent is in it: how many answer now, how many after they come back (spec §4). */
export function allBar(detail) {
  const agents = agentsOf(detail), online = agents.filter((a) => ONLINE.has(a.presence)).length;
  return hroom("allBar", String(agents.length), String(online), String(agents.length - online));
}

const REFUSALS = { "all-mention-off": "errAllMention", "not-member": "errNotMember", archived: "errArchived" };
// M-4399: Withdraw — my open question taken back (the Fleet chat's Stop, in a Hub chat).
// M-4522 (Lumen #4, #16): it takes back the newest of my waiting questions, and says so; Esc only where there is a keyboard.
register("hubWithdrawButton", { en: { label: "Withdraw", title: "Withdraw your latest question (Esc)", titleTouch: "Withdraw your latest question" },
  "zh-TW": { label: "撤回", title: "撤回你最新的問題（Esc）", titleTouch: "撤回你最新的問題" } });
// M-4523 (M-4431 item 5): a draft brought back by a reload, whose files could not come with it.
register("hubDraftFiles", { en: { lost: "Attachments weren't kept. Attach them again." }, "zh-TW": { lost: "附件沒有保留，請重新附加。" } });
// M-4217: a person's messages to agents go at 10 a minute (the box keeps the words; send again in a moment).
register("hubRoomPace", {
  en: { agentsPaced: "Not sent: you can send agents up to 10 messages a minute. Wait a moment and send it again." },
  "zh-TW": { agentsPaced: "沒有送出：每分鐘最多傳 10 則訊息給 Agent。請稍等一下再傳送。" },
});
/**
 * A refusal in words (spec §4); the network's own failure as the Fleet chat says it. M-3604: only a send that never got an
 * answer says "check the connection"; a Hub refusal says why (before, every refusal read as a network problem).
 */
export function refusalText(r) {
  if (!r || r.ok) return "";
  if (REFUSALS[r.code]) return hroom(REFUSALS[r.code]);
  if (r.code === "agents-paced") return t("hubRoomPace.agentsPaced");
  const status = Number(r.status) || 0, code = typeof r.code === "string" ? r.code : "";
  const why = !status || code === "unreachable" ? "sendNoConnection"
    : status === 401 ? "sendSignedOut"
    : code === "csrf" || code === "cross-site" ? "sendSession"
    : status === 429 || code === "backpressure" ? "sendBusy"
    : code === "denied" || code === "revoked" || code === "forbidden" ? "sendDenied"
    : code === "invalid" ? "sendInvalid"
    : status >= 500 || code === "unavailable" ? "sendUnavailable" : "";
  return hroom("notSentBecause", why ? hroom(why) : hroom("sendRefused", code || String(status)));
}
/**
 * M-4396: why a send was refused, for a sending bubble, which says "Not sent: {0}" itself: refusalText without its own
 * "Not sent: " (the pacing refusal carries it too), so the bubble never says it twice.
 */
export function refusalReason(r) {
  const text = refusalText(r), lead = hroom("notSentBecause", "");
  return lead && text.startsWith(lead) ? text.slice(lead.length) : text;
}
/** M-4027: a new post's idempotency key (the Hub takes a UUID). */
export function newPostKey() {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  const b = new Uint8Array(16); globalThis.crypto.getRandomValues(b); b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
/** M-3604: 「重試傳送」 only where sending the same thing again can work (no answer, busy, unavailable). */
export function retryable(r) {
  if (!r || r.ok || REFUSALS[r.code] || r.code === "agents-paced") return false;
  const status = Number(r.status) || 0;
  return !status || r.code === "unreachable" || status === 429 || r.code === "backpressure" || status >= 500;
}

/**
 * The composer. `store`: the room's (send); `detail`: the room GET; `reply`/`onReply`: the message being answered (the
 * thread's Reply); `closed`: archived or no longer a member (the box says why, nothing is sent).
 * M-3125: `canSendEmpty` — Send works with an empty box (the caller has files ready).
 * M-3117 (for M-3125's files): `attach` is ComposerInput's own ({ title, onFiles } — the Fleet's ＋ left of the box), `pending`
 * the files waiting, drawn first in the box (where the 1:1 chat puts its PendingFiles). Neither given: no Attach.
 * M-4169: `waiting` — the room's read is out: the box in its full shape, held (no words of the room's, nothing sent).
 * M-4170: a read still out after SLOW_READ_MS (not one that failed: `readFailed`) says so in the held box ("Loading…").
 * M-4399: `withdraw` ({ onClick, busy }) — one of my questions is open (the caller gives none while files are waiting or
 * uploading: the box is then about to send them): with nothing in the box, Send is Withdraw (as the
 * Fleet chat's Send is Stop while its agent works), and Esc withdraws, only then (M-4431: never over a draft) and
 * unless a dialog or menu that Esc closes is open.
 */
const SLOW_READ_MS = 1000;
/**
 * M-4394: what was typed in each room and ask chat — its text, the bound mentions, the message it replies to, and the key
 * of a send whose outcome is unknown (retry) — kept for the page's life, as the Fleet chat keeps its drafts
 * (chat-store.js). Keyed by the caller (`draftKey`: the sign-in and the room), so a draft is only ever its own room's;
 * a successful send empties it; a session boundary drops them all.
 * #5146 review: each pending send has a version (invalidated by an edit) and the page an epoch (it moves when
 * the drafts are dropped): a send that is refused after its composer is gone puts its draft back only when nothing newer
 * was typed for that room since the send emptied it, and only in the session it was sent from.
 */
const hubDrafts = new Map(), draftVersions = new Map();
let draftEpoch = 0;
const draftSig = (d) => (d && (d.text || d.reply || d.filesLost) ? JSON.stringify([d.text || "", (d.bindings || []).map((b) => [b.id, b.name, b.start]), d.reply ?? null, d.retry ?? null, !!d.filesLost]) : "");
/**
 * M-4523 (M-4431 item 5): the files kept with each room's draft (hub-room-thread.js's outbox reports how many, by the same
 * key). A reload can't carry a file: the draft it carries says its files were left behind (`filesLost`), and the box says so.
 */
const draftFiles = new Map();
export function noteHubDraftFiles(key, n) {
  if (!key) return;
  if (n > 0) draftFiles.set(key, n); else draftFiles.delete(key);
  draftMarksChanged();
}
/**
 * M-4523 (M-4431 item 12): which rooms hold a draft (words, a reply, or files) — the chat list's 「草稿」. Its subscribers
 * hear only when a room starts or stops holding one, never on each key typed.
 */
const draftMarkSubs = new Set();
let draftMarkSig = "";
/** Something to send: words (not only spaces), a reply, or files — never a bare "files were left behind" (Neon on #5287). */
const holdsDraft = (d, files) => !!((d?.text || "").trim() || d?.reply || files > 0);
/** `force`: a draft changed from outside its box (a refusal or a reload put words back): the rows read it again. */
/**
 * Carbon on #5287: the rooms whose box is on screen now (a split view shows two) — their rows show no mark (the box
 * shows the draft), and typing there never redraws the list. Counted per key: a room shown in two panes is one.
 */
const shownDrafts = new Map();
export function showingHubDraft(key) {
  if (!key) return () => {};
  shownDrafts.set(key, (shownDrafts.get(key) || 0) + 1); draftMarksChanged(true);
  return () => { const n = (shownDrafts.get(key) || 0) - 1; if (n > 0) shownDrafts.set(key, n); else shownDrafts.delete(key); draftMarksChanged(true); };
}
function draftMarksChanged(force = false) {
  const sig = [...new Set([...hubDrafts.keys(), ...draftFiles.keys()])].filter((k) => !shownDrafts.has(k) && holdsDraft(hubDrafts.get(k), draftFiles.get(k) || 0)).sort().join("\u0000");
  if (sig === draftMarkSig && !force) return;
  draftMarkSig = sig;
  for (const fn of [...draftMarkSubs]) { try { fn(); } catch { /* one list's failure stops no other */ } }
}
export function watchHubDraftMarks(fn) { draftMarkSubs.add(fn); return () => draftMarkSubs.delete(fn); }
/**
 * A room's draft as the chat list shows it (`roomId` under the page's sign-in now), or null: { text, files }. A room
 * (`room`) or an older Hub's one-to-one question (`ask`, Carbon on #5287); none while its box is on screen.
 */
export function hubRoomDraft(roomId) {
  if (!hubSession || !roomId) return null;
  for (const kind of ["room", "ask"]) {
    const key = `${kind}\n${hubSession}\n${roomId}`, d = hubDrafts.get(key), files = draftFiles.get(key) || 0;
    if (shownDrafts.has(key)) return null;
    if (holdsDraft(d, files)) return { text: String(d?.text || ""), files };
  }
  return null;
}
export function hubDraft(key) { return key ? hubDrafts.get(key) || null : null; }
// M-4461: only an in-flight send needs a slot. Never reuse a token after deleting its room's entry.
let nextDraftVersion = 0;
export function hubDraftVersion(key) {
  const version = ++nextDraftVersion;
  if (key) draftVersions.set(key, version);
  return version;
}
export function finishHubDraftSend(key, version) {
  if (draftVersions.get(key) === version) draftVersions.delete(key);
}
export function hubDraftEpoch() { return draftEpoch; }
/** A session boundary (signed out, another account, a session reset): every draft goes, and older sends are fenced. */
export function forgetHubDrafts() { hubDrafts.clear(); draftVersions.clear(); draftFiles.clear(); draftEpoch++; draftMarksChanged(); }
export function keepHubDraft(key, draft) {
  if (!key) return;
  const next = draftSig(draft);
  if (next === draftSig(hubDrafts.get(key))) return;                  // the same as kept: no new version
  if (next) hubDrafts.set(key, draft); else hubDrafts.delete(key);
  draftVersions.delete(key);
  draftMarksChanged();
}
// M-4381 PR2: a reload keeps the rooms' unsent text, and a quiet one waits while there is any. #5160: only for the same
// person, and never a credential in storage. A draft's key here is `<kind>\n<login>\n<CSRF>\n<id>` (panel-hub.js
// signedInAs: the in-memory fence of one sign-in, unchanged); what is carried is `<kind>\n<id>` for the login alone —
// no CSRF — and it comes back under the key of that login's session now (setHubDraftSession). Another login: dropped.
let hubSession = null, hubSessionKnown = null, knownNow = () => {};
hubSessionKnown = new Promise((r) => { knownNow = r; });
/**
 * #5160 (leader): the Hub's session changed in this page (`login\nCSRF` before and now, null for none). Every draft goes
 * as before (forgetHubDrafts: in-flight sends stay fenced), but the old login's are parked in memory — without the
 * CSRF — and come back under the new key when that same login is signed in next; another login, never.
 */
let parked = null;   // { login, drafts: [[kind, id, draft]] }
// A reload hands over the entire source at once and consumes the storage slot. Keep only recent
// write IDs for duplicate pageshow events, never a second copy of every draft or its session key.
const restoredHub = new Set();
const MAX_RESTORED_WRITES = 64;
export function hubDraftsSessionChanged(was, next) {
  if (was) {
    const login = was.split("\n")[0], drafts = [];
    // Prism on #5287: a draft whose only content is the unseen files note is parked too (until it is seen).
    for (const [k, d] of hubDrafts) { const p = k.split("\n"); if (p.length >= 4 && `${p[1]}\n${p[2]}` === was && d && ((d.text || "").trim() || d.filesLost) && !draftFiles.has(k)) drafts.push([p[0], p.slice(3).join("\n"), d]); }
    // M-4523 (Neon on #5287): a draft with files is parked too, saying its files were left behind (as a reload's is).
    for (const k of draftFiles.keys()) { const p = k.split("\n"); if (p.length >= 4 && `${p[1]}\n${p[2]}` === was) drafts.push([p[0], p.slice(3).join("\n"), { ...(hubDrafts.get(k) || { text: "", bindings: [] }), filesLost: true }]); }
    parked = drafts.length ? { login, drafts } : parked && parked.login === login ? parked : null;
    forgetHubDrafts();
  }
  if (next) {
    const login = next.split("\n")[0];
    if (parked && parked.login === login) for (const [kind, id, d] of parked.drafts) { const key = `${kind}\n${next}\n${id}`; if (!hubDraft(key)) keepHubDraft(key, d); }
    parked = null;                                            // restored for that login, or another person's: never shown
  }
}
/** panel-hub.js: who the Hub page is signed in as now (`login\nCSRF`, or null). */
export function setHubDraftSession(signedIn) {
  hubSession = signedIn || null;
  if (hubSession) knownNow(hubSession.split("\n")[0]);
}
const carriedKey = (key) => { const p = key.split("\n"); return p.length >= 4 ? [p[0], p.slice(3).join("\n"), p[1]] : null; };
registerDraftSource({
  id: "hub",
  who: async () => { const login = await hubSessionKnown; return login ? `hub-login:${login}` : null; },
  // Signed out with drafts parked (#5163 review): they are the parked login's, kept for that login alone.
  whoNow: () => (hubSession ? `hub-login:${hubSession.split("\n")[0]}` : parked ? `hub-login:${parked.login}` : null),
  save: () => {
    const out = {};
    if (!hubSession && parked) for (const [kind, id, d] of parked.drafts) out[`${kind}\n${id}`] = d;   // no CSRF: none stored
    else {
      // Prism on #5287: …and a draft whose only content is the unseen files note, until it is seen.
      for (const [k, d] of hubDrafts) { const c = carriedKey(k); if (c && d && ((d.text || "").trim() || d.filesLost)) out[`${c[0]}\n${c[1]}`] = d; }
      // M-4523: a draft with files goes too, saying its files were left behind (a reload carries no file).
      for (const k of draftFiles.keys()) { const c = carriedKey(k); if (c) out[`${c[0]}\n${c[1]}`] = { ...(hubDrafts.get(k) || { text: "", bindings: [] }), filesLost: true }; }
    }
    return Object.keys(out).length ? out : null;
  },
  restore: (kept, owner, from) => {
    // One snapshot of the session: the owner is proved against it, and every key is built from it (#5160 review).
    const snap = hubSession;
    if (!snap || !kept || typeof kept !== "object" || owner !== `hub-login:${snap.split("\n")[0]}`) return;
    if (from) {
      if (restoredHub.has(from)) return;
      restoredHub.add(from);
      if (restoredHub.size > MAX_RESTORED_WRITES) restoredHub.delete(restoredHub.values().next().value);
    }
    for (const [k, d] of Object.entries(kept)) {
      const at = k.indexOf("\n"); if (at < 0 || !d || typeof d.text !== "string") continue;
      const key = `${k.slice(0, at)}\n${snap}\n${k.slice(at + 1)}`;
      // #5163 review: never over something typed since — the kept text goes below it (unless it is that very text, or
      // was put back here already), and a box already on screen gets it through its watcher, as a refused send does.
      const have = hubDraft(key);
      if (have && have.text === d.text && (!d.filesLost || have.filesLost)) continue;
      const next = !have || !(have.text || "").trim() ? d
        : have.text === d.text ? { ...have, filesLost: true }
        : { ...have, text: `${have.text}\n\n${d.text}`, ...(d.filesLost ? { filesLost: true } : {}) };
      keepHubDraft(key, next);
      for (const fn of [...(draftWatchers.get(key) || [])]) { try { fn(next); } catch { /* one box's failure stops no other */ } }
    }
    draftMarksChanged(true);   // M-4523 (Neon on #5287): a row already marked shows the words put back
  },
  // M-5831: files kept with a room's draft count wherever the person is: a reload would leave them behind.
  // Parked drafts count only while signed out — what `save` keeps then (signed in, they're back in hubDrafts or dropped).
  unsent: () => ({ text: [...hubDrafts.values()].some((d) => d && (d.text || "").trim()) || (!hubSession && !!parked?.drafts.length), files: draftFiles.size > 0 }),
});
/**
 * A refused send's draft back, unless the room's draft moved since the send emptied it (`since`) or the session ended
 * (`epoch`). #5146 review: the box shown for that room now (this composer, or the one of the room opened again before the
 * answer came) gets it too — the same fence decides both.
 */
const draftWatchers = new Map();
export function watchHubDraft(key, fn) {
  if (!key) return () => {};
  const set = draftWatchers.get(key) || new Set(); set.add(fn); draftWatchers.set(key, set);
  return () => { set.delete(fn); if (!set.size) draftWatchers.delete(key); };
}
/**
 * M-4396: a failed send put back in its room's box (the sending bubble's Put back): its words before what is typed there
 * now (each mention moved with them), its reply when none is started, and its post key while nothing else was typed.
 */
export function putBackHubDraft(key, put) {
  if (!key || !put) return false;
  const cur = hubDraft(key) || { text: "", bindings: [] };
  const lead = put.text ? (cur.text ? `${put.text}\n` : put.text) : "";
  const draft = {
    text: lead + (cur.text || ""),
    bindings: [...(put.bindings || []).map((b) => ({ ...b })), ...(cur.bindings || []).map((b) => ({ ...b, start: b.start + lead.length }))],
    reply: cur.reply || put.reply || null,
    retry: cur.text ? null : (put.retry || null),
  };
  keepHubDraft(key, draft);
  for (const fn of [...(draftWatchers.get(key) || [])]) { try { fn(draft); } catch { /* one box's failure stops no other */ } }
  draftMarksChanged(true);
  return true;
}
/**
 * M-4398: a room's draft moved to its own window (hub-popout.js, once that window said it has it): emptied here, and the
 * box shown for the room now empties with it — its words, mentions and the message it replied to.
 */
export function clearHubDraft(key) {
  if (!key) return false;
  keepHubDraft(key, null);
  const empty = { text: "", bindings: [], reply: null, retry: null, cleared: true };
  for (const fn of [...(draftWatchers.get(key) || [])]) { try { fn(empty); } catch { /* one box's failure stops no other */ } }
  draftMarksChanged(true);
  return true;
}
export function restoreHubDraft(key, draft, since, epoch) {
  if (!key || epoch !== draftEpoch || !since || draftVersions.get(key) !== since) return false;
  keepHubDraft(key, draft);
  for (const fn of [...(draftWatchers.get(key) || [])]) { try { fn(draft); } catch { /* one box's failure stops no other */ } }
  draftMarksChanged(true);
  return true;
}
export function RoomComposer({ hidden = false, pane = null, bubbleRef = null, draftKey = "", store, detail, reply = null, onReply = () => {}, closed = false, waiting = false, readFailed = false, blockedNote = null, inputRef, insertRef, editRef = null, attach = null, pending = null, canSendEmpty = false, withdraw = null, onNamed = null, imeRef = null }) {
  const kbSlim = useStore(shellStore, (st) => !!st.keyboard);
  const saved = useMemo(() => hubDraft(draftKey), [draftKey]);
  const [value, setValue] = useState(() => saved?.text || ""), [msg, setMsg] = useState(null), [busy, setBusy] = useState(false), [pick, setPick] = useState(0);
  // M-3533: the mentions put in the box for a member, where they were put; each edit moves or retires them by its own
  // range (editRange: the selection when it began, the caret after), never by guessing from the text.
  // M-4523: this draft's files were left behind by a reload — said under the box until files are attached again or it is sent.
  const [filesLost, setFilesLost] = useState(() => !!saved?.filesLost);
  useEffect(() => { if (canSendEmpty) setFilesLost(false); }, [canSendEmpty]);
  // …and once it has been seen: leaving the room drops it from the draft (Neon on #5287: never a note that can't go).
  // Carbon on #5287: seen only where it was drawn — not behind the office, a closed room's banner, a paused share or a
  // box still held for the room's read (which may yet close it).
  const lostSeen = useRef(false);
  if (!filesLost) lostSeen.current = false; else if (!hidden && !closed && !blockedNote && !waiting) lostSeen.current = true;
  // The box on screen: its room's row in the list shows no 「草稿」 (the box shows it), a split view's second pane too.
  useLayoutEffect(() => showingHubDraft(draftKey), [draftKey]);
  useEffect(() => () => {
    if (!lostSeen.current) return;
    const d = hubDraft(draftKey);
    if (d?.filesLost) { const { filesLost: _gone, ...rest } = d; keepHubDraft(draftKey, rest); }
  }, [draftKey]);
  const bindings = useRef(saved?.bindings ? saved.bindings.map((b) => ({ ...b })) : []), edit = useRef({ input: null, key: null, ime: null, composing: false });
  // M-4394: back in a room — the message its draft replied to comes back with it (unless the page already set one).
  useEffect(() => { if (saved?.reply && !reply) onReply(saved.reply); }, [draftKey]);
  // #5146 review: a refused send's draft, put back while this box is the room's (restoreHubDraft decides; see there).
  useLayoutEffect(() => watchHubDraft(draftKey, (d) => {
    bindings.current = (d.bindings || []).map((b) => ({ ...b })); retryOf.current = d.retry || null;
    setValue(d.text || ""); if (d.reply) onReply(d.reply); else if (d.cleared) onReply(null);
    if (d.filesLost) setFilesLost(true); else if (d.cleared) setFilesLost(false);
  }), [draftKey]);
  // …and what is in the box now is the room's draft (the send empties the box at once, so a sent draft is gone). Kept as
  // each change is drawn (a layout effect), not after the next paint: a room left within that frame keeps its last state.
  useLayoutEffect(() => { keepHubDraft(draftKey, { text: value, bindings: bindings.current.map((b) => ({ ...b })), reply, retry: retryOf.current, ...(filesLost ? { filesLost: true } : {}) }); }, [draftKey, value, reply, filesLost]);
  const own = useRef(null), input = inputRef || own;
  // M-4396: the room page's sending bubble says a refusal in these words and puts a failed send back through here.
  if (bubbleRef) bubbleRef.current = { refusal: refusalReason, putBack: (put) => putBackHubDraft(draftKey, put),
    // A send's room left before its refusal: that room's draft comes back, unless something newer was typed for it since.
    restore: (key, draft, since, epoch) => restoreHubDraft(key, draft, since, epoch) };
  // M-4027: the key of a send whose outcome is unknown (no answer, busy, unavailable), with exactly what it sent. Retrying
  // that same draft sends the same key, so a post the Hub stored before its answer was lost is not stored twice; a changed
  // draft is a new post with a new key.
  // #5146 review: a draft brought back carries its send's key, so retrying the same words after a room switch is the same post.
  const retryOf = useRef(saved?.retry || null);
  const [caret, setCaret] = useState(0);
  const at = mentionAt(value, caret), options = at ? mentionOptions(detail, at.query) : [];
  const palette = at && options.length ? options : null, chosen = palette ? palette[Math.min(pick, palette.length - 1)] : null;
  const room = detail?.room || {}, group = room.kind === "group";
  const short = useShortPlaceholder();
  // M-4399: the button is Withdraw only with nothing in the box to send; Esc follows the button (M-4431).
  // M-5893: with Withdraw in the row above (`inRow`) the button stays Send; Esc takes that question back as before.
  const escWithdraws = !!withdraw && !value.trim() && !canSendEmpty && !waiting, showsWithdraw = escWithdraws && !withdraw.inRow;
  // The agents the draft names, for that row: one known to be silent is said before the question goes out.
  const namedNow = group && value.includes("@") ? boundMentions(value, detail, bindings.current).join(",") : "";
  useEffect(() => { onNamed?.(namedNow ? namedNow.split(",") : []); }, [namedNow]);
  const [slow, setSlow] = useState(false);
  useEffect(() => { setSlow(false); if (!waiting) return undefined; const timer = setTimeout(() => setSlow(true), SLOW_READ_MS); return () => clearTimeout(timer); }, [waiting]);
  // M-3117: the Fleet chat's box takes the focus when its conversation opens (panel-chat.js Composer): a room's too.
  useEffect(() => { if (!closed && !waiting && (!pane || pane.focused)) input.current?.focus(); }, [room.id || "", closed, waiting]);
  // 「在這裡 @ 它」 from the members panel or the office card: the mention goes into the box, after what is there, bound to
  // the member it was picked for (`bind`: { name, id }; see boundMentions).
  if (insertRef) insertRef.current = (text, bind = null) => {
    setValue((v) => {
      const base = v && !/\s$/.test(v) ? `${v} ` : v;
      // Appended after everything: no mention already in the box moves; this one is bound where it is put.
      if (bind) bindings.current = [...bindings.current, { ...bind, start: base.length + text.indexOf(`@${bind.name}`) }];
      return `${base}${text} `;
    });
    setTimeout(() => input.current?.focus(), 0);
  };
  // M-3591: the preview panel's "Reply about this page" / Point at it — a line put after what is in the box (`edit`: the
  // box's text → the next; a line only ever goes after the end, so no bound mention moves).
  if (editRef) editRef.current = (edit) => setValue((v) => edit(v));
  // Where the box's selection was when this edit began: the edit's own beforeinput (each one, so a caret moved since is
  // never stale); an IME's, where its composition started (kept to its end: the text arrives once, at compositionend);
  // the latest key's (each keydown, an arrow too, replaces it) only where no beforeinput came. Spent by each edit.
  useEffect(() => {
    const el = input.current;
    if (!el?.addEventListener) return undefined;
    const at = () => ({ start: el.selectionStart, end: el.selectionEnd });
    // M-5877: a blur ends the mark (its compositionend may never come, and Enter and the @ menu waited for it); from then to
    // the next start or end, each input says whether the IME still composes, as the Fleet chat's box has it (panel-chat.js).
    let cut = false, implicit = false, lastCaret = null;
    const noteCaret = () => { if (!edit.current.composing) lastCaret = at(); };
    const composingInput = (e) => !!e.isComposing && e.inputType !== "insertFromComposition" && /^(insertCompositionText|deleteCompositionText|deleteContentBackward|deleteContentForward)$/.test(e.inputType || "");
    const again = (e) => {
      if (cut || implicit) {
        edit.current.composing = composingInput(e);
        if (e.type === "input" && !edit.current.composing) implicit = false;
      } else if (!edit.current.composing && composingInput(e)) {
        implicit = true; edit.current.composing = true;
      }
    };
    const on = {
      focusin: noteCaret,
      click: noteCaret,
      pointerup: noteCaret,
      keyup: (e) => { if (!(e.isComposing || e.keyCode === 229 || edit.current.composing)) lastCaret = at(); },
      beforeinput: (e) => { again(e); if (!edit.current.composing) { const p = at(); edit.current.input = p; lastCaret = p; } },
      input: (e) => { again(e); if (!edit.current.composing && !e.isComposing) lastCaret = at(); },
      blur: () => { cut = cut || edit.current.composing; edit.current.composing = false; implicit = false; },
      // An IME's own key (the checks onKeyDown makes): the selection is not read (M-3356: iOS redraws its candidate bar), and
      // an earlier key's is not kept for it (lastCaret keeps the pre-composition caret for compositionstart).
      keydown: (e) => {
        if (e.isComposing || e.keyCode === 229 || edit.current.composing) { edit.current.key = null; return; }
        const p = at(); edit.current.key = p; lastCaret = p;
      },
      // M-5944: never read selectionStart/End inside compositionstart (iOS redraws/drops its candidate bar, M-3356).
      compositionstart: () => { cut = false; implicit = false; edit.current.composing = true; edit.current.ime = edit.current.input || edit.current.key || lastCaret || { start: el.value.length, end: el.value.length }; },
      compositionend: () => { cut = false; implicit = false; edit.current.composing = false; },
    };
    for (const [k, fn] of Object.entries(on)) el.addEventListener(k, fn);
    return () => { for (const [k, fn] of Object.entries(on)) el.removeEventListener(k, fn); };
  }, [input.current]);
  const complete = (o) => {
    const next = `${value.slice(0, at.start)}${o.label} ${value.slice(caret)}`;
    bindings.current = shiftBindings(value, next, bindings.current, { a: at.start, b: caret, c: at.start + o.label.length + 1 });
    if(o.kind==="external")bindings.current.push({id:o.key,name:o.label.slice(1),start:at.start});
    setValue(next); setPick(0);
    setTimeout(() => { const el = input.current; if (el) { const n = at.start + o.label.length + 1; el.focus(); try { el.setSelectionRange(n, n); } catch { /* not a text field */ } setCaret(n); } }, 0);
  };
  const send = async () => {
    // M-3125: `canSendEmpty` — files are ready to go, so a post may be the files alone (the server takes it).
    const text = value.trim(); if ((!text && !canSendEmpty) || busy || closed || waiting) return;
    setBusy(true); setMsg(null); setFilesLost(false);
    // M-3951: the box empties at once, as the Fleet chat's does (the message is already drawn); a refusal puts it back
    // unless something new was typed meanwhile.
    const was = { value, bindings: bindings.current, reply };
    setValue(""); bindings.current = []; onReply(null);
    // #5146 review: the room's draft is empty from this send on, at once (whether or not this composer is still here when
    // the answer comes); `since`/`epoch`: what a refusal may put back, below.
    keepHubDraft(draftKey, null);
    const since = hubDraftVersion(draftKey), epoch = hubDraftEpoch();
    const mentions = boundMentions(was.value, detail, was.bindings), replyTo = was.reply ? was.reply.roomMessage : undefined;
    const draft = JSON.stringify([text, mentions, replyTo ?? null]);
    const idempotencyKey = retryOf.current?.draft === draft ? retryOf.current.key : newPostKey();
    // M-4396: what the room page needs to put this send back in the box (its words as typed, mentions, reply).
    // M-4396 (Prism on #5159): a put-back post's key goes with the files it was posted with (the room page decides
    // whether this send is that same post).
    const retryFiles = retryOf.current?.draft === draft && typeof retryOf.current.files === "string" ? retryOf.current.files : undefined;
    // M-4381 PR2 (#5160 review): the text is in no draft until this is answered — a reload waits for it. (A room page
    // takes it into its outbox at once, which holds it from there.)
    const sendHold = {};
    holdSend(sendHold, true);
    let r;
    try { r = await store.send(text, { mentions, ...(replyTo ? { replyTo } : {}), idempotencyKey, source: was.value, bindings: was.bindings, reply: was.reply, draftKey, since, epoch, ...(retryFiles !== undefined ? { retryFiles } : {}) }); }
    finally {
      // Allow the synchronous refusal below to put the draft back before releasing its token.
      queueMicrotask(() => { finishHubDraftSend(draftKey, since); holdSend(sendHold, false); });
    }
    setBusy(false);
    // Prism #4676 (1): remember the key that was actually sent — the room page gives a key a new one when its files changed.
    retryOf.current = !r.ok && retryable(r) ? { draft, key: typeof r.sentKey === "string" ? r.sentKey : idempotencyKey } : null;
    if (!r.ok) {
      // The room's draft again — with this send's key — unless something newer was typed for the room since (here or in
      // the room opened again), or the session it was sent from has ended. Then the box here, if it is still shown and empty.
      // With no key (a caller that keeps no drafts) the box here, if it is still empty, as before.
      if (draftKey) restoreHubDraft(draftKey, { text: was.value, bindings: was.bindings.map((b) => ({ ...b })), reply: was.reply, retry: retryOf.current }, since, epoch);
      else if (!input.current?.value) { setValue(was.value); bindings.current = was.bindings; if (was.reply) onReply(was.reply); }
      setMsg({ text: refusalText(r), retry: retryable(r) });
    }
  };
  const onKeyDown = (e) => {
    // M-4037: while an IME is composing (Chinese, Japanese…), its keys are its own: ArrowDown/Up move its candidates and
    // Enter commits one — the @ menu must not pick or send on them. Some engines report the commit's Enter as keyCode 229
    // with isComposing already false; the shared guard (chat-render composerKey) checks both, and so does this.
    if (e.isComposing || e.keyCode === 229 || edit.current.composing) return;
    if (palette && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); setPick((i) => (i + (e.key === "ArrowDown" ? 1 : palette.length - 1)) % palette.length); return; }
    if (palette && (e.key === "Enter" || e.key === "Tab") && !e.isComposing) { e.preventDefault(); complete(chosen); return; }
    if (palette && e.key === "Escape") { e.preventDefault(); setCaret(-1); return; }
    // M-4399: Esc withdraws my open question (the Fleet chat's Esc stops its reply) — not while something Esc closes is open.
    // M-4431 (PR3): only while the button shows Withdraw — an empty box (nothing typed, nothing to send) — never over a draft.
    if (e.key === "Escape" && escWithdraws && !withdraw.busy && !closed && !e.defaultPrevented
      && !document.querySelector("dialog[open], .menu-list, .pop")) { e.preventDefault(); withdraw.onClick(); return; }
    // Enter sends, Shift+Enter is a new line — the Fleet chat's own rule (and a phone's).
    if (globalThis.AgendChatRender?.composerKey(e, { touch: touchScreen() }) === "send") { e.preventDefault(); void send(); }
  };
  const track = (v) => {
    const c = input.current ? input.current.selectionStart ?? v.length : v.length;
    const e = edit.current, began = e.ime || e.input || e.key;
    bindings.current = shiftBindings(value, v, bindings.current, editRange(value, v, began, c));
    edit.current = { input: null, key: null, ime: null, composing: e.composing };
    setValue(v); setMsg(null); setCaret(c);
  };
  // M-3308 (the user: a screenshot pasted with Ctrl+V did nothing in a room): the Fleet chat's paste, through the room's own
  // Attach and its file rules (hub-attachments.js pasteToAttach). A room that takes no files keeps the text (as before).
  const onPaste = (e) => { if (!closed) pasteToAttach(e, attach); };
  const paletteId = `hubMention-${room.id || "room"}`, optId = (o) => `${paletteId}-${o.key}`;
  // M-3117: as the Fleet chat's dock has it — the box, then a failed send, then the line under it (its .composer-row).
  if (closed) return html`<p class="hub-banner warn" role="status">${detail?.room?.kind === "direct" && detail.room.state === "closed" ? closedChatText("closed") : hroom(detail?.room?.archived ? "errArchived" : "errNotMember")}</p>`;
  // M-4052: no box while the shared agent is paused; why, in its place (the caller's words).
  if (blockedNote) return html`<p class="hub-banner warn hub-share-paused" role="status">${blockedNote}</p>`;
  return html`<div class="composer-box hub-room-composer">
    ${pending}
    ${palette ? html`<ul data-trust="palette" class="cmd-palette" id=${paletteId} role="listbox" aria-label=${hroom("mentionAll")}>
      ${palette.map((o) => html`<li key=${o.key} id=${optId(o)} role="option" aria-selected=${o === chosen ? "true" : "false"} class=${o === chosen ? "on" : ""}
        onMouseDown=${(e) => { e.preventDefault(); complete(o); }}>
        <span class="cmd-name">${o.dot ? html`<span class=${`dot ${o.dot}`} aria-hidden="true"></span> ` : null}${o.label}</span><span class=${`cmd-desc${o.answerOnly?" hub-answer-only-note":""}`}>${o.hint}</span></li>`)}
    </ul>` : null}
    ${group && value.includes(hroom("mentionAll")) ? html`<p class="note hub-room-allbar" role="status">${allBar(detail)}</p>` : null}
    ${reply ? html`<div class="reply-bar" data-trust="composer" role="status"><span class="reply-text">${reply.sender ? `${reply.sender} · ` : ""}${String(reply.text || "").slice(0, 80)}</span>
      <button type="button" class="icon-btn reply-cancel" title=${hroom("cancel")} aria-label=${hroom("cancel")} onClick=${() => { onReply(null); input.current?.focus(); }}><${Icon} name="close" size=${14} /></button></div>` : null}
    <${ComposerInput} imeRef=${imeRef} ids=${pane?.secondary ? { msgIn: "hubSecondMsg", sendBtn: "hubSecondSend", attachBtn: "hubSecondAttach" } : undefined} inputRef=${input} value=${value} attach=${attach} onPaste=${onPaste} held=${waiting} placeholder=${waiting ? (slow && !readFailed ? t("app.loading") : "") : room.assistant ? hroom("composerAssistant") : group ? (short ? hroom("composerShort") : hroom("composer", room.name || "")) : hroom("composerDirect", room.name || "")} onValue=${track} onKeyDown=${onKeyDown} rowKey=${kbSlim}
      controls=${palette ? paletteId : undefined} expanded=${!!palette} activeDescendant=${chosen ? optId(chosen) : undefined}
      stop=${{ hidden: true, disabled: true, title: t("chat.stopReply"), label: t("chat.stopReply"), onClick: () => {} }}
      send=${showsWithdraw
        ? { hidden: false, stop: true, disabled: !!withdraw.busy, label: t("hubWithdrawButton.label"), title: t(touchScreen() ? "hubWithdrawButton.titleTouch" : "hubWithdrawButton.title"), onClick: () => withdraw.onClick() }
        : { hidden: false, disabled: (!value.trim() && !canSendEmpty) || busy || waiting, label: t("chat.send"), onClick: () => { void send(); } }} />
  </div>
  ${filesLost && !waiting ? html`<p class="note hub-draft-files-lost" role="status">${t("hubDraftFiles.lost")}</p>` : null}
  ${msg ? html`<p class="err" role="alert">${msg.text}${msg.retry ? html` <button type="button" class="btn btn-sm" onClick=${send}>${hroom("retrySend")}</button>` : null}</p>` : null}
  ${/* M-3311 (3): the Fleet chat's line under the box — Enter sends, Shift+Enter a new line. */ ""}
  <div class="composer-row"><span class="hint hub-enter-hint">${t(touchScreen() ? "chat.nativeComposerHintTouch" : "chat.nativeComposerHint")}</span></div>`;
}
