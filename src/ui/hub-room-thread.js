import { regrantText } from "./hub-direct-regrant-strings.js";
import { hs as roomSettingsText } from "./hub-room-settings-strings.js";
import { hi } from "./hub-agent-intro.js";
import {hp} from "./hub-personal-agent-strings.js";
// M-3092 PR 2 (Hub rooms, track U): one room of a Hub with rooms, on the Fleet chat's own thread (/assets/chat-thread.js
// through panel-hub.js's HubThread). docs/design/hub-rooms-ux.md §3 says only where a room differs from the Fleet chat:
// - every message says who wrote it — a person by name (mine: on the right, no name), an agent as 「name · owner 的 Agent」,
//   the room assistant as 「房間助理 · Hub 提供」; the room's own lines (created, joined …) are the thread's status rows;
// - an answer is a reply to the message that asked for it (the thread's own quote, jumping to it);
// - under a message that asked several agents, one line of progress, live: 「已回答 7 · 處理中 2 · 稍後回覆 3」 → 「12 個
//   都回答了」; one agent: the Fleet's delivery marks on my own message; an answer still to come is not a row of its own.
// The store reads the room (seam 1 of docs/design/hub-rooms-split.md), keeps it live from the tab's one stream, sends with
// an idempotency key, and answers HubThread's store interface.
import { html, useEffect, useLayoutEffect, useMemo, useRef, useState } from "/assets/app-html.js";
import { agentStopText, hra } from "./hub-room-agent-strings.js";
import { WorkBarView } from "/assets/chat-composer.js";
import { RailFrame } from "/assets/side-rail.js";
import { Icon } from "/assets/ui-icons.js";
import { Empty, ErrorState, Skeleton } from "/assets/ui-states.js";
import { Dialog } from "/assets/ui-dialog.js";
import { dayKey } from "/assets/chat-time.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { Menu } from "/assets/ui-menu.js";
import { toast } from "/assets/ui-toast.js";
import { isStaleModuleError, StaleTabPrompt } from "/assets/stale-tab.js";
import { lang, register, t } from "/assets/app-i18n.js";
import "./hub-strings.js";
import { hroom, styleName } from "./hub-room-strings.js";
import { hc } from "./hub-chat-strings.js";
import {ha} from "./hub-ai-apps-strings.js";
import { RoomComposer } from "./hub-room-composer.js";
// M-4523: a namespace, so the page still links against an older composer a tab kept (Prism #4676: named imports are
// only RoomComposer); a new export is called only where it is there.
import * as roomComposer from "./hub-room-composer.js";
import { hpo } from "./hub-popout.js";
import { holdFiles, reloadPage } from "/assets/page-reload.js";
// M-4396: the room outboxes' holds, through the namespace — a tab that kept an older page-reload.js still links.
import * as pageReload from "/assets/page-reload.js";
import { TextSizeButton, TEXT_SIZES, setTextSize, textSizeStore } from "/assets/text-size.js";
import { useStore } from "/assets/app-store.js";
import { notifyStore, notifySupport } from "/assets/app-needs.js";
import { HubNotifyToggle } from "./hub-room-notify.js";
import { setHubNotify } from "./hub-notify-keep.js";
import { InstallAppButton, installLabel, installOffered, installStore, runInstall } from "/assets/app-install.js";
import { createHubButtonActions } from "./hub-button-actions.js";
import { linkRoomsU2Css } from "./hub-room-new-strings.js";
import { directStatus, workingLine } from "./hub-room-working.js";
import { activeWorkers, rateStopEnds, rateStopOver, reportedWorking, unansweredQuestion } from "./hub-room-current.js";
import { endedText, lateText, waitingLine } from "./hub-room-waiting.js";
import { silentChange } from "./hub-room-silent.js";
import { RoomStatusRow, silentInfo, statusRow } from "./hub-room-status.js";
import { roomSource, mountSourceAuthor } from "./hub-room-source.js";
import { countsLine } from "./hub-room-list.js";
import { DropOverlay, MAX_FILES, PendingFiles, hf, hubFileAttachment, pageCarriesFiles, putBackText, roomTakesFiles, uploadChosen, useFileDrop } from "./hub-attachments.js";
// M-4524: abortUpload through the namespace — a tab that kept an older hub-attachments.js still links.
import * as hubAttachments from "./hub-attachments.js";
import { LightboxHost, openLightbox } from "/assets/image-lightbox.js";
import { ROOM_PINS_MAX, RoomPinsButton, RoomPinsDialog } from "./hub-room-pins.js";
// M-4849 W2-9: RoomOffice is lazy-loaded only when the Office tab is opened (defers hub-room-office.js from chat cold boot).
let roomOfficeComp = null, roomOfficeLoad = null;
function LazyRoomOffice(props) {
  const [Comp, setComp] = useState(() => roomOfficeComp);
  const [stale, setStale] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (Comp) return undefined;
    let live = true;
    setStale(false);
    setFailed(false);
    const url = attempt ? `./hub-room-office.js?retry=${attempt}` : "./hub-room-office.js";
    (roomOfficeLoad ??= import(url).then(m => { roomOfficeComp = m.RoomOffice; return m.RoomOffice; }, err => { roomOfficeLoad = null; throw err; }))
      .then(C => { if (live && typeof C === "function") setComp(() => C); }, err => {
        if (!live) return;
        if (isStaleModuleError(err)) setStale(true);
        else setFailed(true);
      });
    return () => { live = false; };
  }, [Comp, attempt]);
  if (stale) return html`<${StaleTabPrompt} />`;
  if (failed) return html`<${ErrorState} message=${t("app.loadFailed")} onRetry=${() => setAttempt((n) => n + 1)} />`;
  return Comp ? html`<${Comp} ...${props} />` : null;
}
// M-3591: an HTML page in a room opens in the side panel, as in a one-to-one chat (panel-hub.js HubRoomView).
import { PreviewPanel, closePanel, panelStore } from "/assets/preview-panel.js";
import { chatTime, chatTimeFull } from "/assets/chat-time.js";
import { escAttr, msgKey } from "/assets/chat-thread.js";
import { everyShown } from "/assets/idle-work.js";
import { bindRoomFeedback, bootHubPreview, roomPreviewSharing, downloadHtml, draftWithLine, panelOpenFor, roomPanelKey, setHubPreviewOptIn } from "./hub-preview.js";
// M-3125 PR3: the one quote target an annotated room picture has (here, so a page with an older dictionary has the words).
// M-4353: a question held for a sharing policy, released when the owner saved one (own namespace: a retained tab keeps its dictionary).
register("hubTogether", { en: { label: "Answered together" }, "zh-TW": { label: "已一起回答" } });
register("hubPolicyReleased", { en: { line: "The owner set a sharing policy. Waiting for {0} to answer." }, "zh-TW": { line: "擁有者已設定分享原則。正在等 {0} 回答。" } });
// M-4399: a question its asker withdrew (the line where its answer would be, its progress part, the reason) and the toasts.
register("hubWithdraw", {
  en: { line: "Withdrawn by the person who asked", prog: "Withdrawn {0}", reason: "The person who asked withdrew this question",
    lineMine: "You withdrew this question", reasonMine: "Withdrawn",
    refused: "This question can't be withdrawn anymore.", failed: "Couldn't withdraw the question. Try again.",
    menu: "Withdraw this question" },
  "zh-TW": { line: "提問的人已撤回", prog: "已撤回 {0}", reason: "提問的人撤回了這個問題",
    lineMine: "你已撤回這個問題", reasonMine: "已撤回",
    refused: "這個問題已經無法撤回。", failed: "無法撤回這個問題，請再試一次。",
    menu: "撤回這個問題" },
});
// M-5858: room manager bulk withdraw (own namespace so older cached hub-room-strings.js still links).
register("hubWithdrawAll", {
  en: {
    menu: "Withdraw all waiting",
    confirmTitle: "Withdraw all waiting questions?",
    confirmOne: "Withdraw 1 waiting question in this room, including if someone else asked it? Its question text stays visible, and everyone in the room will see that it was withdrawn.",
    confirmMany: "Withdraw {0} waiting questions in this room, including those other people asked? Their question text stays visible, and everyone in the room will see that they were withdrawn.",
    confirmBtn: "Withdraw all",
    doneOne: "Withdrew 1 waiting question.",
    doneMany: "Withdrew {0} waiting questions.",
    none: "There are no waiting questions to withdraw.",
    failed: "Couldn’t withdraw waiting questions. Try again.",
  },
  "zh-TW": {
    menu: "撤回全部等待中問題",
    confirmTitle: "要撤回全部等待中問題嗎？",
    confirmOne: "要撤回這個房間裡 1 則等待中的問題嗎？其他人問的也會一起撤回。問題文字會保留，房間裡的人都會看到它已撤回。",
    confirmMany: "要撤回這個房間裡 {0} 則等待中的問題嗎？其他人問的也會一起撤回。問題文字會保留，房間裡的人都會看到它們已撤回。",
    confirmBtn: "全部撤回",
    doneOne: "已撤回 1 則等待中問題。",
    doneMany: "已撤回 {0} 則等待中問題。",
    none: "目前沒有等待中的問題可以撤回。",
    failed: "無法撤回等待中的問題，請再試一次。",
  },
});
// M-4523 (M-4431 item 7): a failed bubble's Delete, said with its Undo for UNDO_MS.
register("hubBubbleDelete", { en: { deleted: "Deleted", undo: "Undo" }, "zh-TW": { deleted: "已刪除", undo: "復原" } });
const UNDO_MS = 8000;
register("hubRoomAnnotate", { en: { quote: "Quote in this room" }, "zh-TW": { quote: "引用到這個房間" } });

register("hubDirectPosts",{en:{mute:"Mute this agent’s own messages",muted:"{0}’s own messages are off.",mutedNotice:"{0}’s own messages are off; your questions still get answers.",unmuted:"This agent can send you messages again.",failed:"Could not change this preference. Please try again."},"zh-TW":{mute:"關閉這個 Agent 主動發來的訊息",muted:"已關閉 {0} 主動發來的訊息。",mutedNotice:"已關閉 {0} 主動發來的訊息；你問的問題仍會回答。",unmuted:"這個 Agent 現在可以再次主動發來訊息。",failed:"無法變更這項設定，請再試一次。"}});

linkRoomsU2Css();   // M-3127: the reaction chips and picker are drawn from hub-rooms-u2.css (a room opened before any U2 panel)
/**
 * M-3311 (3): the Fleet chat's 「全寬」 for a Hub conversation — this device's choice (as the Fleet keeps its own), its own key:
 * a Hub page has no Fleet module to share it with.
 */
const WIDE_KEY = "agend_hub_chat_wide";
/** M-4023: how many pages of 50 a catch-up reads back to join what is held. */
const CATCH_UP_PAGES = 10;
/**
 * M-4027: a new post's idempotency key (the Hub takes a UUID). Kept here, not imported: a tab that retains an older
 * hub-room-composer.js must still link this module (Prism #4676), so this file imports nothing new from it.
 */
const freshPostKey = () => {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  const b = new Uint8Array(16); globalThis.crypto.getRandomValues(b); b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};
/** A row of mine carrying this post key (the Hub scopes a key to the room and its author); never my own local stand-in. */
const mineWithKey = (m, key, me) => !!m && !!key && m.idempotencyKey === key && !!me && m.author?.id === me && !String(m.id).startsWith("local:");
const isMine = (author, meId) => author?.kind === "person" && !author.via && !!meId && author.id === meId;
const hasContent = (m) => !m.removed && !m.acknowledgedByReaction && !!(m.text || m.files?.length || m.buttons);
// A waiting row, a no-answer marker and a reaction acknowledgement can all precede the first real answer.
const fillsAnswer = (prev, m) => prev?.answerTo && !prev.removed && !hasContent(prev) && hasContent(m);
const sameAuthor = (a, b) => (a?.author?.id || "") === (b?.author?.id || "");
/** A post's file ids as one comparable string (dashes aside: the Hub and a page may write a file id either way). */
const fileSig = (ids) => (ids || []).map((x) => String(typeof x === "string" ? x : x?.id || "").replace(/-/g, "")).join(",");
/** Prism on #5159: a stored row is a bubble's post only when it is the bubble's bound payload (text and files). */
const rowIsPost = (m, post) => !!post && String(m.text ?? "") === String(post.text ?? "") && fileSig(m.files) === fileSig(post.files);
export function hubChatWide() { try { return localStorage.getItem(WIDE_KEY) === "on"; } catch { return false; } }
function setHubChatWide(on) { try { if (on) localStorage.setItem(WIDE_KEY, "on"); else localStorage.removeItem(WIDE_KEY); } catch { /* this tab only */ } }
/** The Fleet chat's narrow screen (panel-chat.js narrowScreen): no 「全寬」 there — the column is the screen's already. */
const NARROW_QUERY = "(max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)";
/**
 * M-3311 (#4162 review): the narrow screen, kept current as the window is resized — hub-chat.css hides the header's text size
 * and Notify at this same width, so ⋯ gains (or drops) them at once, not at the next render.
 */
function useNarrowScreen() {
  const q = (() => { try { return typeof matchMedia === "function" ? matchMedia(NARROW_QUERY) : null; } catch { return null; } })();
  const [narrow, setNarrow] = useState(() => !!q?.matches);
  useEffect(() => { if (!q) return undefined; const on = () => setNarrow(!!q.matches); on(); q.addEventListener?.("change", on); return () => q.removeEventListener?.("change", on); }, []);
  return narrow;
}
/** M-3311 (3): a room message's address — what Copy link copies; opening it shows that message (jumpParam). */
export const messageLink = (roomId, messageId) => `${location.origin}/ui/hub?room=${encodeURIComponent(roomId)}${messageId ? `&m=${encodeURIComponent(messageId)}` : ""}`;
/** M-3311 (#4159 review): a room row's Copy link — only a message with an address (a room message's id); otherwise none. */
export const roomLinkOf = (roomId) => (x) => (x && x.roomMessage && !x.pending ? messageLink(roomId, x.roomMessage) : null);
/** M-3127 C: the message a search hit opens (`?room=…&m=<id>`), or null. */
export const jumpParam = () => { try { const v = new URLSearchParams(location.search).get("m"); return v && /^[A-Za-z0-9-]{1,64}$/.test(v) ? v : null; } catch { return null; } };
const iso = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : undefined);
const BOOT = "room";

/**
 * One room message's author line (spec §3). `mine`: the viewer’s own label, including in quotes. The assistant is named by
 * its flag, never by its stored name (Ridge: that is an older renderer's fallback): 「房間助理 · Hub 提供」 in a room,
 * 「Hub 助理」 in its own one-to-one (`direct`).
 */
export function authorLine(author, mine = false, direct = false) {
  if (!author) return "";
  if (author.via?.name) return hra("via", String(author.name || ""), String(author.via.name));
  if (mine) return hc("you");
  if (author.kind === "assistant") return direct ? hroom("hubAssistant") : hroom("authorAssistant");
  if (author.kind === "agent") {
    if (!author.owner?.name) return String(author.name || "");
    // 「Alex 的 Agent」: a Latin owner name keeps a space before a CJK word that follows it (Lumen); 「林小華的 Agent」 none.
    const owner = String(author.owner.name), plain = hroom("authorAgent", "\u0001", "\u0002");
    return hroom("authorAgent", String(author.name || ""), /[A-Za-z0-9)]$/.test(owner) && /\u0002[\u3400-\u9fff]/.test(plain) ? `${owner} ` : owner);
  }
  return String(author.name || "");
}
/**
 * A room's own line in this viewer's words (Ridge: `system` { kind, name } beside the stored text): a kind this page does
 * not know, or an older row without `system`, keeps the stored text.
 */
const SYSTEM = { "room-created": "createdSys", "member-joined": "sysJoined", "admin-joined": "sysAdminJoined", "poll-closed": "sysPollClosed" };
export function systemText(m) {
  if (m?.system?.kind === "secret-sent") return hroom("secretSent", m.system.name, m.system.agent);
  if (m?.system?.kind === "direct-reopened") return regrantText("reopened");
  if(m?.system?.kind==="purpose-changed"&&typeof m.system.purpose==="string"&&typeof m.system.name==="string")return hroom(m.system.purpose?"purposeSetSys":"purposeClearedSys",m.system.name,m.system.purpose);
  if (m?.system?.kind === "office-changed" && typeof m.system.enabled === "boolean" && typeof m.system.name === "string") return hroom(m.system.enabled ? "officeOnSys" : "officeOffSys", m.system.name);
  // M-3533 R1b: the style in this reader's words (a style this page does not know: its id, as stored).
  if (m?.system?.kind === "office-style-changed" && typeof m.system.style === "string" && typeof m.system.name === "string") return hroom("officeStyleSys", m.system.name, styleName(m.system.style));
  if(m?.system?.kind==="app-rate-limited")return ha("rateLimited",m.system.name||"");
  if (m?.system?.kind === "agent-mention-stopped") return rateStopOver(m.system) ?? agentStopText(m.system) ?? String(m.text || "");
  const key = m && m.system && SYSTEM[m.system.kind];
  return key && typeof m.system.name === "string" ? hroom(key, m.system.name) : String((m && m.text) || "");
}
/**
 * The progress of a message that asked agents (spec §3, Lumen): one agent → its delivery mark; several → one line, its
 * parts without a 0 ("Answered 1 · Working 1"); every one answered → the delivered tick again, no line. Failed (!) and
 * blocked (⊘) use the Fleet ticks: `failed` / `blocked` on `ask` when the server sends them, else a `not-answered`
 * child counts as failed.
 */
const count = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);
const REASON = { "share-needs-reshare":"noAnswerReshare", "finished-without-answer":"reasonUnanswered",expired: "reasonExpired", unavailable: "reasonUnavailable", interrupted: "reasonInterrupted", retired: "reasonRetired", unknown: "reasonUnknown" };
// M-4399 PR3 (leader copy PASS): the asker's own view says "You withdrew"; everyone else keeps "the person who asked".
export function askReason(code, mine = false) { return code === "withdrawn" ? t(mine ? "hubWithdraw.reasonMine" : "hubWithdraw.reason") : REASON[code] ? hroom(REASON[code]) : ""; }
export function askState(ask) {
  if (!ask || !Number.isSafeInteger(ask.total) || ask.total < 1) return null;
  const answered = count(ask.answered), working = count(ask.working), later = count(ask.later);
  const failed = count(ask.failed), blocked = count(ask.blocked), withdrawn = count(ask.withdrawn);
  const reason = typeof ask.reason === "string" && ask.reason ? ask.reason : "";
  const parts = [[answered, "progAnswered"], [working, "progWorking"], [later, "progLater"], [failed, "progFailed"], [blocked, "progBlocked"]]
    .filter(([n]) => n > 0).map(([n, k]) => hroom(k, String(n)));
  // M-4399: answers that ended because the question was withdrawn — a part of their own, after the others.
  if (withdrawn > 0) parts.push(t("hubWithdraw.prog", String(withdrawn)));
  const allIn = answered + failed + blocked + withdrawn >= ask.total && working < 1 && later < 1;
  if (ask.total === 1 || (allIn && failed < 1 && blocked < 1 && withdrawn < 1)) {
    const delivery = answered >= ask.total ? "delivered" : working >= 1 ? "processing" : failed >= 1 ? "failed" : blocked >= 1 || withdrawn >= 1 ? "cancelled" : "queued";
    return { delivery, ...(reason && (delivery === "failed" || delivery === "cancelled") ? { reason } : {}) };
  }
  return { line: parts.join(" · "), ...(reason ? { reason } : {}) };
}
/**
 * M-3951: my 1:1 question's mark, as the Fleet chat draws its own (◷ waiting, ✓ handed over, ✓✓ the agent has it,
 * ! not delivered, ⊘ dropped). From the Hub's receipt stage, and its answer row: one that is working, or an answer,
 * means the agent has it. Null when the Hub sent no stage (an older Hub): no mark, as before.
 */
function directDeliveryFromAnswer(m, answer) {
  const stage = m && m.receiptStage;
  if (typeof stage !== "string") return null;
  if (stage === "answered" || stage === "consumed" || answer?.stage === "working" || (answer && answer.text)) return "delivered";
  if (stage === "delivered") return "processing";
  if (stage === "queued") return "queued";
  if (stage === "cancelled" || stage === "uncertain") return "cancelled";
  return "failed";
}
// The final row replaces the working row (answerTo) with a reply (replyTo).
// Its event can arrive before the refreshed question receipt. Keep ✓✓ in that gap.
function completedDirectAnswer(m, row) {
  return row?.author?.kind === "agent" && row.id === m.id + ":answer" && row.replyTo === m.id && !row.removed;
}
export function directDelivery(m, messages) {
  const stage = m && m.receiptStage;
  if (typeof stage !== "string") return null;
  const answer = Array.isArray(messages) ? messages.find((x) => x && ((x.answerTo === m.id && x.author?.kind === "agent") || completedDirectAnswer(m, x))) : null;
  return directDeliveryFromAnswer(m, answer);
}
/** M-4522: an answer that ended because its asker withdrew the question (an agent's or the assistant's; no text). */
function withdrawnAnswer(m) {
  return !!m && !!m.answerTo && m.author?.kind !== "person" && !m.text && m.stage === "not-answered" && m.reasonCode === "asker-withdrawn";
}
/**
 * When the server has not yet named failed/blocked, a stored `not-answered` child is failed.
 * M-4522 (Prism #5297): answers this page already holds as withdrawn (a withdraw here, before the Hub's next event for the
 * question) count as withdrawn: taken from the open ones (working, then later), never from settled ones; worked out on
 * every draw, so a page read that brings the question's older counts is reconciled the same way.
 * M-4849 W2-10: reads pre-indexed child counts in O(1) instead of rescanning `messages`.
 */
function askOfIndexed(m, info) {
  let ask = m && m.ask;
  if (!ask) return ask;
  const ended = info ? info.withdrawnCount : 0;
  if (ended > count(ask.withdrawn)) {
    let extra = ended - count(ask.withdrawn);
    const fromWorking = Math.min(extra, count(ask.working)); extra -= fromWorking;
    const fromLater = Math.min(extra, count(ask.later));
    const withdrawn = count(ask.withdrawn) + fromWorking + fromLater;
    ask = { ...ask, working: count(ask.working) - fromWorking, later: count(ask.later) - fromLater, withdrawn,
      ...(ask.total === 1 && withdrawn === 1 ? { reason: "withdrawn" } : {}) };
  }
  if (Number.isSafeInteger(ask.failed) || Number.isSafeInteger(ask.blocked) || Number.isSafeInteger(ask.withdrawn)) return ask;
  const notAns = info ? info.notAnsweredCount : 0;
  return notAns ? { ...ask, failed: notAns } : ask;
}
/**
 * M-3127: a message's reactions as the thread's chips — `mine` from my member id, the label naming who (from the room's
 * members; someone no longer listed counts among "others"): 「Alex、Bob 和其他 3 人 回應了 👍」.
 */
export function reactionBar(reactions, { meId = "", names = new Map() } = {}) {
  if (!Array.isArray(reactions)) return undefined;
  return reactions.filter((r) => r && typeof r.emoji === "string" && Number(r.count) > 0).map((r) => {
    const members = Array.isArray(r.members) ? r.members : [], mine = members.includes(meId);
    const known = members.filter((id) => id !== meId && names.has(id)).map((id) => names.get(id));
    const who = [...(mine ? [hroom("reactYou")] : []), ...known].slice(0, 3), rest = Number(r.count) - who.length;
    const list = who.join(hroom("listSep"));
    return { emoji: r.emoji, count: Number(r.count), mine, label: hroom("reactedWith", rest > 0 ? (who.length ? hroom("reactMore", list, String(rest)) : String(r.count)) : list, r.emoji) };
  });
}
/**
 * M-3127 B: an answer's buttons as the thread draws them. A poll is everyone's. Plain buttons answer only the question's
 * asker: anyone else sees them shut, with whose they are (「只有 Alex 能回答」); the asker sees them open.
 */
export function roomButtons(b, meId = "") {
  if (!b || typeof b.id !== "string" || !Array.isArray(b.labels)) return undefined;
  const { asker, ...view } = b;
  if (view.poll || !asker || asker.id === meId || view.state !== "open") return view;
  return { ...view, state: "locked", note: hroom("onlyAsker", String(asker.name || "")) };
}
/** How many answers of one question show when they are folded, and from how many they fold (Lumen: all up to 5). */
export const ANSWERS_SHOWN = 3, FOLD_FROM = 6;

// M-4144: a quoted message of files alone (no words, or only spaces) reads [Photo] / [File] in the quote, never an empty
// line: its words are cleared, so the thread draws the media label instead.
const quoteWords = (quoted) => {
  if (quoted?.removed) return { text: hroom(quoted.removed === "retention" ? "retentionShort" : "deletedQuote") };
  const text = quoted ? String(quoted.text || "") : "";
  if (quoted && !text.trim() && Array.isArray(quoted.files) && quoted.files.length)
    return { text: "", media: hubFileAttachment(quoted.files[0])?.kind === "photo" ? "photo" : "document" };
  return { text: text.slice(0, 120) };
};
// Only routine joins can be grouped. Every other event (especially an administrator
// entering the room or a change to its purpose) ends the run and remains visible.
function groupJoins(rows) {
  const out = [];
  for (let i = 0; i < rows.length;) {
    const first = rows[i++];
    if (!first.joined || !rows[i]?.joined) { out.push(first); continue; }
    const joins = [first];
    while (rows[i]?.joined) joins.push(rows[i++]);
    out.push({ boot: first.boot, id: first.id, role: "status", bare: true, sender: "",
      text: hroom("membershipUpdates", joins.length), joins });
  }
  return out;
}

// The shared thread mounts status cards as HTML. Escape every value, including display names.
export function membershipCard(row) {
  if (!row.joins) return "";
  const entries = row.joins.map(({ ts, text }) => {
    const time = ts ? `<time class="time" title="${escAttr(chatTimeFull(ts))}">${escAttr(chatTime(ts, { yesterday: hm => t("chat.yesterdayAt", hm) }))}</time>` : "";
    return `<li>${time}<span>${escAttr(text)}</span></li>`;
  });
  return `<details class="hub-membership"><summary>${escAttr(row.text)}</summary><ol>${entries.join("")}</ol></details>`;
}

/**
 * Seam-1 messages (newest last) → the thread's messages. `ids`: a Map from a message id to its number in this thread
 * (the thread's keys and quotes are numbers), extended here in arrival order and kept by the caller.
 */
export function toThreadMessages(messages, { meId, ids, roomId, direct = false, expanded = new Set(), summarise = false, names = new Map(), agentBusy = false, ownAgents = new Set(), directAgent = null }) {
  // Single O(N) pre-pass (M-4849 W2-10): index sender identities, byId, first message index, mention-stop buckets,
  // and per-parent answer metadata so the projection loop below does O(1) lookups per message.
  const senders = new Map();
  const nameKey = (a) => String(a.name || "").trim().normalize().toLowerCase();
  const byId = new Map();
  const msgIndex = new Map();
  const answersByParent = new Map();
  const answerPos = new Map();
  const nonStops = [], stops = [], nonStopIds = new Set(), stopsBySource = new Map();
  const drawn = (m) => !withdrawnAnswer(m) && (!!m.text || (Array.isArray(m.files) && m.files.length > 0) || m.stage === "not-answered");   // its text or files (M-3125), or that none came (Ridge); M-4522: never a withdrawn one (not drawn)
  const getParentInfo = (parentId) => {
    let info = answersByParent.get(parentId);
    if (!info) {
      info = { drawnIds: [], withdrawnCount: 0, notAnsweredCount: 0, hasFinishedWithoutAnswer: false, firstAgentAnswer: null, firstEmptyAgentAnswer: null };
      answersByParent.set(parentId, info);
    }
    return info;
  };
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (!m) continue;
    if (!msgIndex.has(m)) msgIndex.set(m, i);
    byId.set(m.id, m);
    const author = m.author;
    if (author?.name && author.kind !== "system") {
      const name = nameKey(author);
      const identity = JSON.stringify([author.kind, author.id, author.owner?.id ?? author.owner?.name]);
      if (!senders.has(name)) senders.set(name, identity);
      else if (senders.get(name) !== identity) senders.set(name, null);
    }
    if (m.system?.kind === "agent-mention-stopped") {
      stops.push(m);
      const sid = m.system.sourceId;
      let bucket = stopsBySource.get(sid);
      if (!bucket) { bucket = []; stopsBySource.set(sid, bucket); }
      bucket.push(m);
    } else {
      nonStops.push(m);
      nonStopIds.add(m.id);
    }
    if (m.answerTo) {
      const info = getParentInfo(m.answerTo);
      if (drawn(m)) {
        const pos = info.drawnIds.length;
        info.drawnIds.push(m.id);
        if (!answerPos.has(m.id)) answerPos.set(m.id, pos);
      }
      if (withdrawnAnswer(m)) info.withdrawnCount++;
      if (m.stage === "not-answered") info.notAnsweredCount++;
      if (m.reasonCode === "finished-without-answer") info.hasFinishedWithoutAnswer = true;
      if (author?.kind === "agent") {
        if (!info.firstAgentAnswer) info.firstAgentAnswer = m;
        if (!m.text && !info.firstEmptyAgentAnswer) info.firstEmptyAgentAnswer = m;
      }
    }
  }
  // Linear mention-stop reordering: insert each source's stops right after its source message (preserving stop order).
  let ordered;
  if (!stops.length) {
    ordered = nonStops;
  } else {
    ordered = [];
    for (let i = 0; i < nonStops.length; i++) {
      const m = nonStops[i];
      ordered.push(m);
      const bucket = stopsBySource.get(m.id);
      if (bucket) { for (let j = 0; j < bucket.length; j++) ordered.push(bucket[j]); stopsBySource.delete(m.id); }
    }
    for (let i = 0; i < stops.length; i++) {
      if (!nonStopIds.has(stops[i].system?.sourceId)) ordered.push(stops[i]);
    }
  }
  // M-4127: precompute the earliest active working own 1:1 question index once in O(N) so nextAfterMine is O(1).
  let earliestWorkingMineIdx = Infinity;
  if (direct && agentBusy) {
    for (let i = 0; i < messages.length; i++) {
      const p = messages[i];
      if (!p || p.answerTo || p.author?.kind !== "person" || p.author.via || p.author.id !== meId) continue;
      if ((p.receiptStage !== "delivered" && p.receiptStage !== "consumed") || p.stage === "not-answered") continue;
      if (answersByParent.get(p.id)?.firstEmptyAgentAnswer?.stage === "working") { earliestWorkingMineIdx = i; break; }
    }
  }
  const out = [];
  const num = (id) => { if (!ids.has(id)) ids.set(id, ids.size * 2 + 2); return ids.get(id); };
  for (const m of ordered) {
    if (!m || typeof m.id !== "string") continue;
    if (m.answerTo && m.acknowledgedByReaction === true) continue;
    if (direct && m.directReaction && !m.removed && byId.has(m.replyTo) && !byId.get(m.replyTo).removed) continue;
    const author = m.author || {}, kind = author.kind;
    if (m.answerTo && m.answeredTogether && !m.removed) {
      out.push({ boot: BOOT, id: num(m.id), role: "status", sender: "", text: "", bare: true, progressOf: m.answerTo,
        action: { label: t("hubTogether.label"), arg: `together:${m.answeredTogether}` } });
      continue;
    }
    const policyLine = m.reasonCode === "sharing-owner-decision" ? hroom("ownerDecisionWaiting") : m.reasonCode === "sharing-owner-expired" ? hroom("ownerDecisionExpired") : m.reasonCode === "sharing-policy-wait" ? hroom("policyWaiting") : m.reasonCode === "sharing-policy-released" && !m.text ? t("hubPolicyReleased.line", m.author?.name || "") : m.reasonCode === "sharing-policy-expired" ? hroom("policyExpired") : null;
    if (policyLine && m.answerTo && !m.text) {
      out.push({ boot: BOOT, id: num(m.id), role: "status", sender: "", ts: iso(m.at), text: policyLine, progressOf: m.answerTo, bare: true, wrap: true });
      continue;
    }
    // An answer still to come (queued, or being worked on: the working bar says who) is never an empty bubble.
    if (m.answerTo && !m.text && (m.stage === "queued" || m.stage === "working")) continue;
    // M-4522 (Lumen #6): an answer that ended because its question was withdrawn is not a message of the agent's — the
    // question says it, once (its ⊘ and the one line under it, below), never an agent-style card quoting it again. Before
    // the fold (Prism #5297): it is not among the answers counted, shown or folded either.
    if (withdrawnAnswer(m)) continue;
    // A question with FOLD_FROM answers or more shows its first ANSWERS_SHOWN; the rest wait behind one link right under the
    // last one shown (until it is opened). Fewer than FOLD_FROM: every answer shows.
    let foldAfter = null, lastShown = false;
    if (m.answerTo) {
      const list = answersByParent.get(m.answerTo)?.drawnIds || [], at = answerPos.has(m.id) ? answerPos.get(m.id) : -1;
      const folded = !direct && !expanded.has(m.answerTo) && list.length >= FOLD_FROM;
      if (folded && at >= ANSWERS_SHOWN) continue;
      if (folded && at === ANSWERS_SHOWN - 1) foldAfter = { label: hroom("expandRest", String(list.length - ANSWERS_SHOWN)), arg: m.answerTo };
      lastShown = at >= 0 && at === (folded ? ANSWERS_SHOWN - 1 : list.length - 1);
    }
    const id = num(m.id), mine = isMine(author, meId);
    if (m.removed) {
      if (m.removed === "with-question") continue;
      const text = m.removed === "author" ? hroom(m.deletedQuestionAndAnswer ? "deletedQuestionAndAnswer" : "deletedBy", author.name || "")
        : m.removed === "manager" ? hroom("managerRemoved")
        : m.removed === "owner" ? hroom(m.answerTo || m.id.endsWith(":answer") ? "ownerDeletedAnswer" : "ownerDeletedPost", author.name || "")
        : m.retentionDays ? hroom("retentionLine", String(m.retentionDays)) : hroom("retentionShort");
      out.push({ boot: BOOT, id, role: "status", sender: "", ts: iso(m.at), text, bare: true, wrap: true });
      continue;
    }
    if (kind === "system") { out.push({ boot: BOOT, id, role: "status", sender: "", ...(m.system?.kind === "agent-mention-stopped" ? { wrap: true } : { ts: iso(m.at) }), text: systemText(m), bare: true, ...(m.system?.kind === "member-joined" ? { joined: true } : {}) }); continue; }
    // An answer is a reply to the message that asked for it (the Fleet's reply reference): replyTo, else answerTo.
    // The quote chip keeps a stable key even when that original is not in this page (scroll-up / findQuoted loads it).
    const quotedId = m.replyTo || m.answerTo || "";
    const quoted = quotedId ? byId.get(quotedId) : null;
    // Compare adjacent displayed posts, never labels. A status, deletion, or delegated
    // post breaks the run. Agent and app source controls remain on every post.
    const previous = byId.get(out.at(-1)?.roomMessage);
    const continues = kind === "person" && !author.via && !!author.id &&
      previous?.author?.kind === "person" && !previous.author.via && previous.author.id === author.id &&
      Number.isFinite(previous.at) && Number.isFinite(m.at) && dayKey(previous.at) === dayKey(m.at);
    // M-5893: a 1:1 answer right under its question doesn't quote it: it is the line above. With anything between, it does.
    // The Hub names the question in answerTo while the agent works and in replyTo once it answered: either one counts.
    const followsQuestion = direct && kind === "agent" && !!quotedId && previous?.id === quotedId && previous.author?.kind === "person";
    const parentInfo = answersByParent.get(m.id);
    const state = askState(askOfIndexed(m, parentInfo)), sourceBadge = kind === "person" && !author.via && author.id && roomId
      ? { kind: "person", id: author.id, room: roomId } : roomSource(author);
    const sender = authorLine(author, mine, direct);
    if (kind === "agent" && !author.via && author.name && author.owner?.name && sourceBadge) {
      // Older rows have no agentKind. Keep their original ownership line in the source details.
      if (!author.agentKind) sourceBadge.label = sender;
      if (senders.get(nameKey(author))) sourceBadge.shortName = String(author.name);
    }
    const neutralNoReply=direct&&state?.reason==="finished-without-answer";
    const reply = direct && kind === "person" && !m.removed ? byId.get(m.id + ":answer") : null;
    const completed = completedDirectAnswer(m, reply) ? reply : null;
    const child = direct && mine ? completed ?? parentInfo?.firstAgentAnswer : null;
    const directDel = direct && mine ? directDeliveryFromAnswer(m, child) : null;
    const uncertain = direct && kind === "person" && m.receiptStage === "uncertain" && m.stage === "not-answered";
    const deliveredLine=direct&&mine&&state?.delivery==="processing"&&child?.author?.name?hroom("directDelivered",child.author.name):null;
    if(m.stage==="not-answered"&&m.reasonCode==="finished-without-answer"){
      out.push({boot:BOOT,id,role:"status",sender:"",text:hroom("noAnswerUnanswered",author.name||""),bare:true,progressOf:m.answerTo});continue;
    }
    // M-4127: my 1:1 message still on ◷ while its agent reports a turn in progress: why it waits, until ✓ — only when the
    // Hub shows that turn is my previous message (its answer row is working) and that nothing else is ahead of this one
    // (its own queued row counts the open questions before it: exactly that one). Prism #4776: presence alone can't say so.
    // A note on the message itself (right under my bubble), never a line of the thread's own.
    const ownEmpty = parentInfo?.firstEmptyAgentAnswer;
    const isNextAfterMine = ownEmpty?.stage === "queued" && ownEmpty.ahead === 1 && earliestWorkingMineIdx < msgIndex.get(m);
    const busyNote = direct && mine && agentBusy && !deliveredLine && !state?.line && directDel === "queued" && isNextAfterMine ? hroom("directBusyNext") : null;
    out.push({ boot: BOOT, id, role: kind === "person" && !author.via ? "user" : "agent", sender, ts: iso(m.at), text: String(m.text || ""), mine, ...(busyNote ? { statusNote: busyNote } : {}),
      ...(sourceBadge ? { sourceBadge } : {}), ...(kind === "agent" && author.id ? { authorMember: String(author.id) } : {}),
      ...(kind === "person" && !mine && !author.via ? { person: true } : {}),
      // M-4257 (#4971): a person's own .html file gets the same preview card as an agent's — untrusted, in the Hub's isolated
      // preview frame (no Hub cookie, page or other file; connect-src 'none'). Their ```html text stays code, as before.
      ...(kind === "person" && !author.via && Array.isArray(m.files) && m.files.length ? { htmlFileCards: true } : {}),
      roomMessage: m.id, ...(author.agentKind==="external"?{externalAnswer:true}:{}), ...(continues ? { hubContinuation: true } : {}),
      shareablePreview: kind === "agent" && !m.removed && (direct ? m.id.endsWith(":answer")
        : !!m.answerTo && byId.get(m.answerTo)?.author?.id === meId && !byId.get(m.answerTo)?.author?.via),
      canModerate: kind !== "system" && (!m.stage || m.stage === "answered"),
      canDeleteAsOwner: m.canDeleteAsOwner === true, isAnswer: !!m.answerTo,
      ...(direct && kind === "agent" && m.id === `${quotedId}:answer`
        && quoted?.removed === "author" && !quoted.deletedQuestionAndAnswer && !quoted.author?.via && quoted.author?.id === meId
        ? { deleteQuestionId: quotedId } : {}), ...(m.id.startsWith("local:") ? { pending: true } : {}), ...(directDel ? { delivery: directDel }
        : mine && state?.delivery && !neutralNoReply && !deliveredLine ? { delivery: state.delivery } : {}),
      // M-3125: a post's files, as the 1:1 chat maps them (images inline through the Hub's own route; HTML gets its preview card).
      ...(() => { const files = Array.isArray(m.files) ? m.files.map(hubFileAttachment).filter(Boolean) : []; return files.length ? { attachments: files } : {}; })(),
      ...(completed?.directReaction
        ? { reactions: [completed.text], instance: completed.author.name } : {}),
      ...(!direct && Array.isArray(m.reactions) && m.reactions.length ? { reactionBar: reactionBar(m.reactions, { meId, names }) } : {}),
      ...(kind !== "person" && m.buttons ? { buttons: roomButtons(m.buttons, meId) } : {}),
      ...(quotedId && !followsQuestion ? { replyTo: { boot: BOOT, id: num(quotedId), sender: quoted ? authorLine(quoted.author, isMine(quoted.author, meId), direct) : "", ...quoteWords(quoted) } } : {}),
      ...(!uncertain && m.stage === "not-answered" && !(kind === "person" && ["access-ended","share-needs-reshare","sharing-policy-expired","asker-withdrawn","cannot-answer"].includes(m.reasonCode)) ? { text: m.reasonCode === "asker-withdrawn" ? t(byId.get(m.answerTo)?.author?.id === meId ? "hubWithdraw.lineMine" : "hubWithdraw.line") : m.reasonCode === "owner-declined" ? hroom("noAnswerDeclined") : m.reasonCode === "share-needs-reshare" ? hroom("noAnswerReshare") : m.reasonCode === "owner-stopped-sharing" ? hroom("noAnswerStopped", author.owner?.name || "") : m.reasonCode==="finished-without-answer"?hroom("noAnswerUnanswered",author.name||""):endedText(m, byId.get(m.answerTo)?.ask, ownAgents.has(author.id)) ?? hroom("noAnswer") } : {}) });
    if (uncertain)
      out.push({ boot: BOOT, id: num(`uncertain:${m.id}`), role: "status", sender: "", text: hc("uncertain"), bare: true, wrap: true });
    if (kind === "person" && m.stage === "not-answered" && m.reasonCode === "access-ended")
      out.push({ boot: BOOT, id: num(`access-ended:${m.id}`), role: "status", sender: "", text: regrantText("ended"), bare: true, wrap: true });
    // M-4399: my 1:1 question, withdrawn: the line where its answer would be (a group room's answer rows say it themselves).
    if (kind === "person" && m.stage === "not-answered" && m.reasonCode === "asker-withdrawn")
      out.push({ boot: BOOT, id: num(`withdrawn:${m.id}`), role: "status", sender: "", text: t(mine ? "hubWithdraw.lineMine" : "hubWithdraw.line"), bare: true, wrap: true });
    if (kind === "person" && m.stage === "not-answered" && m.reasonCode === "share-needs-reshare")
      out.push({ boot: BOOT, id: num(`unavailable:${m.id}`), role: "status", sender: "", text: hroom("noAnswerReshare"), bare: true, wrap: true });
    // M-5468: my 1:1 question to an agent that can take none: the group room's own sentence, where the answer would be.
    if (kind === "person" && m.stage === "not-answered" && m.reasonCode === "cannot-answer")
      out.push({ boot: BOOT, id: num(`cannot-answer:${m.id}`), role: "status", sender: "", text: endedText({ stage: m.stage, reasonCode: m.reasonCode, author: { kind: "agent", ...directAgent } }, null, mine && directAgent?.owner?.mine === true) ?? hroom("noAnswer"), bare: true, wrap: true });
    if (foldAfter) out.push({ boot: BOOT, id: num(`expand:${foldAfter.arg}`), role: "status", sender: "", text: "", bare: true, fold: true, action: foldAfter });
    // Spec §10: once an @所有 Agent has answers, under the last one shown, 「請房間助理整理」 (it sends 「@房間助理 整理上面的回答」).
    if (summarise && lastShown && byId.get(m.answerTo)?.mentions?.includes("all"))
      out.push({ boot: BOOT, id: num(`summarise:${m.answerTo}`), role: "status", sender: "", text: "", bare: true, action: { label: hroom("askSummarise"), arg: `summarise:${m.answerTo}` } });
    // M-4522 (Lumen #6): a question withdrawn (its only answer ended so) says it in one line — the asker's 「你已撤回這個問題」,
    // everyone else's 「提問的人已撤回」 — unless a 1:1's own withdrawn line (above) already said it.
    // Its answers' own end counts too: right after a withdraw here, before the Hub's next read brings the question's `ask`.
    const answersWithdrawn = kind === "person" && (parentInfo?.withdrawnCount || 0) > 0;
    const withdrawnLine = (state?.reason === "withdrawn" || (answersWithdrawn && !state?.line))
      && !(kind === "person" && m.stage === "not-answered" && m.reasonCode === "asker-withdrawn")
      // M-5127: withdrawn by someone other than its asker (an agent's owner, a room manager): neutral, for the asker too.
      ? (m.ask?.withdrawnBy === "other" || m.withdrawnByOther === true ? hroom("withdrawnNeutral") : t(mine ? "hubWithdraw.lineMine" : "hubWithdraw.line")) : "";
    const line = policyLine || deliveredLine || state?.line, why = !line && withdrawnLine ? withdrawnLine
      : !line && mine && !(neutralNoReply && parentInfo?.hasFinishedWithoutAnswer) ? askReason(state?.reason, true) : "";
    // Its status, not an event: under it, without a time of its own.
    if (line) out.push({ boot: BOOT, id: id + 1, role: "status", sender: "", text: line, progressOf: m.id, bare: true });
    else if (why) out.push({ boot: BOOT, id: id + 1, role: "status", sender: "", text: why, progressOf: m.id, bare: true, wrap: state?.reason === "share-needs-reshare" });
    if (mine && m.warning === "assistant-unavailable") out.push({ boot: BOOT, id: id + 1, role: "status", sender: "", ts: iso(m.at), text: hroom("errAssistant"), bare: true });
  }
  return direct ? out : groupJoins(out);
}

/** The Hub's answers that end this person's access to a room (hub-client.js codes), as against a read that failed. */
const REFUSALS = new Set(["denied", "not-member", "revoked", "not-found"]);
/** W2-11 (P7g): max live rows kept per room when at the live bottom or parked; older rows paginate via before=. */
export const HUB_LIVE_HELD = 200;
/** W2-11 (P7g): bounded session-scoped pool of parked Hub room stores (paired with panel-hub's parked threads). */
export const HUB_ROOM_STORE_KEEP = 8;
export const HUB_ROOM_STORE_KEEP_NARROW = 4;
const hubRoomStorePool = new Map(); // key ("room\n<scope>\n<roomId>") -> { key, scope, roomId, client, store, refs, reply }
let hubRoomEvictHook = null;
/** panel-hub registers its parked-thread disposal callback so store eviction/access-loss disposes DOM too. */
export function setHubRoomEvictHook(fn) { hubRoomEvictHook = typeof fn === "function" ? fn : null; }
const hubRoomKeepLimit = () => (typeof matchMedia === "function" && matchMedia("(max-width: 720px)").matches ? HUB_ROOM_STORE_KEEP_NARROW : HUB_ROOM_STORE_KEEP);
function dropRoomStoreEntry(key, forceStop = false) {
  const entry = hubRoomStorePool.get(key);
  if (!entry) return;
  hubRoomStorePool.delete(key);
  if (forceStop || entry.refs <= 0) { try { entry.store.stop(); } catch { /* stopped */ } }
  try { hubRoomEvictHook?.(key); } catch { /* detached */ }
}
function trimRoomStorePool(protectKey = null) {
  const limit = hubRoomKeepLimit();
  while (hubRoomStorePool.size > limit) {
    let victim = null;
    for (const [k, e] of hubRoomStorePool) {
      if (k !== protectKey && e.refs <= 0) { victim = k; break; }
    }
    if (!victim) break;
    dropRoomStoreEntry(victim);
  }
}
export function acquireHubRoomStore(key, roomId, opts) {
  if (!key) {
    const store = createRoomStore(roomId, opts);
    return { store, pooled: false, key: "" };
  }
  const existing = hubRoomStorePool.get(key);
  if (existing && existing.client === opts.client && !existing.store.removed() && !REFUSALS.has(existing.store.error())) {
    hubRoomStorePool.delete(key);
    hubRoomStorePool.set(key, existing);
    const wasParked = existing.refs <= 0;
    existing.refs += 1;
    if (wasParked) existing.store.resume();
    return { store: existing.store, pooled: true, key };
  }
  if (existing) dropRoomStoreEntry(key);
  const store = createRoomStore(roomId, { ...opts, onEvict: () => { dropRoomStoreEntry(key); opts.onEvict?.(); } });
  const entry = { key, scope: opts.scope || "", roomId, client: opts.client, store, refs: 1, reply: null };
  hubRoomStorePool.set(key, entry);
  trimRoomStorePool(key);
  return { store, pooled: true, key };
}
export function releaseHubRoomStore(key, store) {
  if (!key) { store.stop(); return; }
  const entry = hubRoomStorePool.get(key);
  if (!entry || entry.store !== store) { store.stop(); return; }
  entry.refs = Math.max(0, entry.refs - 1);
  if (entry.refs > 0) return;
  if (store.removed() || store.closed() || REFUSALS.has(store.error())) { dropRoomStoreEntry(key); return; }
  store.park();
  trimRoomStorePool(null);
}
export function evictHubRoomStore(roomIdOrKey, scope = null) {
  if (hubRoomStorePool.has(roomIdOrKey)) { dropRoomStoreEntry(roomIdOrKey); return; }
  for (const [k, e] of [...hubRoomStorePool]) {
    if (e.roomId === roomIdOrKey && (scope === null || e.scope === scope)) dropRoomStoreEntry(k);
  }
}
export function forgetHubRoomStores() {
  for (const k of [...hubRoomStorePool.keys()]) dropRoomStoreEntry(k, true);
}
export function hubRoomStorePoolSize() { return hubRoomStorePool.size; }
function keptRoomReply(key) { return key ? (hubRoomStorePool.get(key)?.reply ?? null) : null; }
function setKeptRoomReply(key, reply) { const e = key && hubRoomStorePool.get(key); if (e) e.reply = reply || null; }

/**
 * One room's store: `subscribe(fn)` → unsubscribe (fn receives senders only for live messages); `detail()` (the room GET: room, me, members, settings), `messages()`
 * (the thread's), `raw()` (seam-1 messages), `loaded()`, `error()`, `closed()` (archived, or I am no longer in it), `room()`;
 * `send(text, { mentions, replyTo })` → the client's answer (a refusal's code is the caller's to word; a soft warning is
 * stored and drawn), `older()`, `findQuoted(key)`, `markRead()`, `refresh()`, `stop()`. M-3127 B: `clickButton` / `vote` / `busy` / `mine` are the direct chat's button actions (hub-button-actions.js), on group and supported direct rooms.
 */
export function createRoomStore(roomId, { client, meId = "", pinsOn = false, outbox = makeOutbox(), describeOut = null, onEvict = null, initialSeed = null } = {}) {
  const subs = new Set(), presenceSubs = new Set(), ids = new Map(), expanded = new Set();
  // M-3340: `pins` — my own pins in this group room (null: this Hub offers none, or not read yet); nobody else's, ever.
  // `error`: the room read's (a refusal, or a read that failed with nothing read yet); `pageError`: the message pages'. Kept
  // apart (Prism on #4841): a page's outcome never writes over, or clears, what the room's read said.
  const st = { live: true, parked: false, revalidating: false, verified: false, coldFallback: false, readingUp: false, detail: null, messages: [], loaded: false, error: null, pageError: null, removed: false, more: false, view: [], pins: null };
  let loadingOlder = false, findingQuoted = false, dirtyWhileParked = false, pinsDirty = false, viewDirty = true, everParked = false, revalidateSeq = 0;
  let cachedNamesMembers = null, cachedNamesLang = null, cachedNames = new Map();
  let cachedWorkers = [], cachedPendingAnswers = [], cachedOpenQuestions = [], cachedOthersWithdrawable = [];
  const detailRenderKey = (d) => {
    if (!d) return "";
    const r = d.room || {};
    const ms = Array.isArray(d.members) ? d.members.map((m) => `${m?.id || ""}:${m?.kind || ""}:${m?.name || ""}`).join(",") : "";
    const wids = Array.isArray(r.waitingQuestionIds) ? r.waitingQuestionIds.join(",") : "";
    return `${r.kind || ""}|${r.archived === true}|${r.waitingQuestions ?? ""}|${wids}|${r.agent?.reported === true}|${r.agent?.presence || ""}|${d.me?.id || ""}|${d.me?.role || ""}|${lang()}|${ms}`;
  };
  const namesOf = () => {
    const members = st.detail?.members || null, curLang = lang();
    if (members === cachedNamesMembers && curLang === cachedNamesLang) return cachedNames;
    cachedNamesMembers = members; cachedNamesLang = curLang;
    cachedNames = new Map((members || []).filter((x) => x && typeof x.id === "string").map((x) => [x.id, x.kind === "assistant" ? hroom("roomAssistant") : String(x.name || "")]));
    return cachedNames;
  };
  // The room's committed order (Ridge: `sequence`, from the stored row): a waiting answer replaced in place, or an event that
  // arrives out of order, is drawn where the room has it. Rows without it (a direct chat, an older Hub) keep arrival order.
  const closedNow = () => st.removed || st.detail?.room?.archived === true;
  const ordered = () => {
    const msgs = st.messages;
    if (!msgs.length) return;
    let sorted = true;
    for (let i = 0; i < msgs.length; i++) {
      const seq = msgs[i].sequence;
      if (!Number.isSafeInteger(seq)) return;
      if (i > 0 && msgs[i - 1].sequence > seq) sorted = false;
    }
    if (!sorted) msgs.sort((a, b) => a.sequence - b.sequence);
  };
  // M-4399 (Prism #5154, rounds 1–2): a 1:1 question that has ended unanswered (withdrawn here, in another tab or device)
  // has no answer still coming, so its waiting row goes — derived from the question each time the thread is drawn, not
  // stamped once: a history page read before the withdraw that lands after it (and brings the old working row back, or
  // brings it for the first time) is settled the same way, as is the stream's own `:answer` event that projects nothing.
  // M-4399 (Prism #5154): a person's 1:1 chat with an agent (not the Hub assistant's 1:1, which is a group room on the Hub).
  const agentDirect = () => st.detail?.room?.kind === "direct" && !st.detail?.room?.assistant;
  const settleEnded = () => {
    if (!agentDirect()) return;
    let byId = null;
    for (let i = 0; i < st.messages.length; i++) {
      const row = st.messages[i];
      if (!row?.answerTo || row.text || row.removed || (row.stage !== "working" && row.stage !== "queued") || row.id !== `${row.answerTo}:answer`) continue;
      if (!byId) {
        byId = new Map();
        for (let j = 0; j < st.messages.length; j++) { const m = st.messages[j]; if (m) byId.set(m.id, m); }
      }
      const q = byId.get(row.answerTo);
      if (q && q.stage === "not-answered")
        st.messages[i] = { id: row.id, roomId, at: row.at, author: row.author, sequence: row.sequence, text: "", mentions: [], removed: "with-question" };
    }
  };
  const recomputeLive = () => {
    const workers = [], workerKeys = new Set(), pending = [], pendingParents = new Set(), liveAnswerIds = new Set(), anyAnswerIds = new Set();
    const withdrawnByParent = new Map();
    for (let i = 0; i < st.messages.length; i++) {
      const m = st.messages[i];
      if (!m) continue;
      if (m.id.endsWith(":answer")) {
        anyAnswerIds.add(m.id);
        if (!m.removed) liveAnswerIds.add(m.id);
      }
      if (withdrawnAnswer(m)) withdrawnByParent.set(m.answerTo, (withdrawnByParent.get(m.answerTo) || 0) + 1);
      if (m.answerTo && !m.text && (m.stage === "working" || m.stage === "queued")) {
        pending.push(m);
        pendingParents.add(m.answerTo);
        // M-5127: one entry per agent, not per answer row — an agent working on two questions is one agent working.
        if (m.stage === "working" && !m.reasonCode && m.author?.name) {
          const kind = m.author.kind === "assistant" ? "assistant" : "agent";
          const key = `${kind}:${m.author.id ?? m.author.name}`;
          if (!workerKeys.has(key)) { workerKeys.add(key); workers.push({ kind, name: String(m.author.name), id: m.author.id, at: m.at }); }
          else if (typeof m.at === "number") { const w = workers.find((x) => `${x.kind}:${x.id ?? x.name}` === key); if (w && !(w.at >= m.at)) w.at = m.at; }
        }
      }
    }
    // M-5858 / M-5380: also treat a question as open when its server-projected `ask` still has working/later counts
    // after reconciling locally withdrawn placeholders (covers placeholders outside the loaded slice and gateway questions).
    const hasOpenAsk = (q) => {
      if (!q?.ask) return false;
      const ask = askOfIndexed(q, { withdrawnCount: withdrawnByParent.get(q.id) || 0, notAnsweredCount: 0 });
      return count(ask?.working) > 0 || count(ask?.later) > 0;
    };
    cachedWorkers = workers;
    cachedPendingAnswers = pending;
    if (closedNow()) { cachedOpenQuestions = []; cachedOthersWithdrawable = []; return; }
    const me = st.detail?.me?.id || meId, direct = agentDirect(), out = [];
    for (let i = st.messages.length - 1; i >= 0; i--) {
      const q = st.messages[i];
      if (!q || q.answerTo || q.removed || q.id.startsWith("local:") || q.author?.kind !== "person" || q.author.via || q.author.id !== me) continue;
      if (pendingParents.has(q.id) || hasOpenAsk(q)
        || (direct && q.receiptStage === "uncertain" && q.stage === "not-answered" && !liveAnswerIds.has(`${q.id}:answer`))
        || (direct && q.stage === "working" && !anyAnswerIds.has(`${q.id}:answer`))) out.push(q.id);
    }
    cachedOpenQuestions = out;
    // M-5127: open questions I may withdraw though I did not type them, by the Hub's own rule (rooms/service.ts
    // withdrawQuestion): one relayed for me, one my agent asked (canDeleteAsOwner), or any in a group room I manage.
    // M-5370 / M-5858: an agent's answer that @s another agent is a question too, and `hasOpenAsk` covers placeholders
    // outside the loaded slice as well as open external-agent gateway questions.
    const manager = st.detail?.room?.kind === "group" && st.detail?.me?.role === "manager", others = [];
    for (let i = st.messages.length - 1; i >= 0; i--) {
      const q = st.messages[i];
      if (!q || q.removed || q.id.startsWith("local:") || !(pendingParents.has(q.id) || hasOpenAsk(q)) || out.includes(q.id)) continue;
      const kind = q.author?.kind;
      if ((kind === "person" && q.author.via && q.author.id === me) || (kind === "agent" && q.canDeleteAsOwner === true)
        || (manager && (kind === "person" || kind === "agent"))) others.push(q.id);
    }
    cachedOthersWithdrawable = others;
  };
  const trimLive = () => {
    if ((!st.parked && (st.readingUp || findingQuoted)) || st.messages.length <= HUB_LIVE_HELD) return;
    const tailStart = st.messages.length - HUB_LIVE_HELD;
    const kept = [];
    let dropped = false;
    for (let i = 0; i < st.messages.length; i++) {
      const m = st.messages[i];
      if (i >= tailStart || m?.id?.startsWith("local:")) kept.push(m);
      else dropped = true;
    }
    if (!dropped) return;
    st.messages = kept;
    st.more = true;
    viewDirty = true;
    const keptIds = new Set(kept.map((m) => m?.id).filter(Boolean));
    for (const id of rowAt.keys()) if (!keptIds.has(id)) rowAt.delete(id);
    for (const id of askAt.keys()) if (!keptIds.has(id)) { askAt.delete(id); liveAsk.delete(id); }
    for (const id of entered) if (!keptIds.has(id)) entered.delete(id);
  };
  const wipe = () => {
    st.detail = null; st.messages = []; st.view = []; st.pins = null;
    st.loaded = false; st.more = false; st.verified = false; st.coldFallback = false; st.revalidating = false; viewDirty = true;
    cachedWorkers = []; cachedPendingAnswers = []; cachedOpenQuestions = []; cachedOthersWithdrawable = [];
    rowAt.clear(); askAt.clear(); liveAsk.clear(); entered.clear(); expanded.clear();
  };
  // M-5370: a "posting too often" line drops its "try again after" at the minute it names, with no message or reload needed.
  let rateTimer = null;
  const armRateStops = () => {
    if (rateTimer) { clearTimeout(rateTimer); rateTimer = null; }
    const now = Date.now();
    let next = Infinity;
    for (const m of st.messages) { const ends = m ? rateStopEnds(m.system) : null; if (ends !== null && ends > now && ends < next) next = ends; }
    if (next === Infinity) return;
    rateTimer = setTimeout(() => { rateTimer = null; if (st.live) changed(); }, Math.min(next - now, 3_600_000));
    rateTimer?.unref?.();
  };
  // The optional second subscriber argument identifies just the rows to animate
  // after render. Pages, reconnects and outbox patches never supply arrivals.
  const changed = (notice, arrival) => {
    settleEnded(); ordered(); trimLive();
    // W2-11: while parked with no active view subscribers, skip rebuilding the full thread projection until resume.
    if (st.parked && subs.size === 0) { viewDirty = true; return; }
    viewDirty = false; armRateStops();
    recomputeLive(); st.view = toThreadMessages(st.messages, { roomId, meId: st.detail?.me?.id || meId, ids, direct: st.detail?.room?.kind === "direct", expanded,
    ownAgents: new Set((st.detail?.members || []).filter((x) => x?.kind === "agent" && x.owner?.mine === true).map((x) => x.id)),
    summarise: st.detail?.room?.kind === "group" && (st.detail?.members || []).some((x) => x.kind === "assistant") && !closedNow(),
    names: namesOf(), directAgent: st.detail?.room?.kind === "direct" ? { name: st.detail.room.name, owner: st.detail.room.agent?.owner } : null,
    // M-4127: a 1:1's agent reported (by its fleet) as working on a turn; the Hub's room.changed keeps it current.
    agentBusy: st.detail?.room?.kind === "direct" && st.detail.room.agent?.reported === true && st.detail.room.agent?.presence === "working" });
    // M-4396: my messages still being sent (or failed), after the room's rows — the shared thread's sending bubble, from the
    // room's outbox (it outlives this store). Once the room is read, one the Hub already has (its key came back on the
    // stream, or is in a page read after the room was opened again, even when the send's own answer was lost) is retired
    // in favour of that copy: reconciled before it is ever shown as failed.
    let viewByRoomMsg = null;
    const findViewRow = (msgId) => {
      if (!viewByRoomMsg) {
        viewByRoomMsg = new Map();
        for (let i = 0; i < st.view.length; i++) { const v = st.view[i]; if (v.roomMessage) viewByRoomMsg.set(v.roomMessage, v); }
      }
      return viewByRoomMsg.get(msgId);
    };
    if (st.loaded) {
      // Prism on #5159: the Hub scopes a post's key to the room and its author — only my own row with the key confirms it.
      const me = st.detail?.me?.id || meId;
      // A bubble is matched only once its post is bound (its exact payload and wire key): before that its key is the
      // composer's guess, which an earlier post with other files may hold.
      const pendingOut = outbox.list();
      if (me && pendingOut.length) {
        const mineByKey = new Map();
        for (let i = 0; i < st.messages.length; i++) {
          const m = st.messages[i];
          if (m && m.idempotencyKey && mineWithKey(m, m.idempotencyKey, me)) {
            let arr = mineByKey.get(m.idempotencyKey);
            if (!arr) { arr = []; mineByKey.set(m.idempotencyKey, arr); }
            arr.push(m);
          }
        }
        for (const e of pendingOut) {
          const cands = e.bound && e.key ? mineByKey.get(e.key) : null;
          const ack = cands ? cands.find((m) => rowIsPost(m, e.post)) : null;
          if (!ack) continue;
          // Transfer the pending animation to a fast acknowledgement without restarting its clock.
          const row = findViewRow(ack.id);
          if (row) row.clientId = e.clientId;
          outbox.retire(e.clientId, { quiet: true });
        }
      }
      const outs = outbox.list();
      if (outs.length) st.view = [...st.view, ...outs.map((e) => ({ ...e, files: e.files.map((f) => ({ ...f })),
        outgoing: e.outgoing.state === "failed" && !e.outgoing.error ? { ...e.outgoing, error: (describeOut && describeOut(e.outgoing.refusal || {})) || String(e.outgoing.refusal?.code || "failed") } : e.outgoing }))];
    }
    const incoming = notice?.sender ? [notice] : undefined;
    const row = typeof arrival === "string" ? findViewRow(arrival) : arrival;
    for (const fn of [...subs]) { try { fn(incoming, row ? [row] : undefined); } catch { /* a subscriber's own failure */ } } };
  // A completed direct reply carries replyTo instead of answerTo and no stage. Replace its placeholder
  // wholesale so a file-only answer cannot inherit "working", or a late group reply inherit a hidden marker.
  const mergedRow = (prev, m) => {
    if (!prev || m.removed || prev.removed === "with-question" || prev.id.startsWith("local:") || fillsAnswer(prev, m)) return m;
    const next = { ...prev, ...m };
    if (!("reactions" in m)) delete next.reactions;
    return next;
  };
  const upsert = (m) => {
    if (!m || m.roomId !== roomId || typeof m.id !== "string") return;
    // A key is the author's (the Hub scopes it to the room and author): another person's row with the same key is another post.
    const i = st.messages.findIndex((x) => x.id === m.id || (m.idempotencyKey && x.idempotencyKey === m.idempotencyKey && sameAuthor(x, m)));
    if (i >= 0) st.messages[i] = mergedRow(st.messages[i], m);
    else st.messages.push(m);
  };
  // M-4031: which rows the stream changed, and when (a counter, not a clock). A page read that started before a row's live
  // change carries an older copy of it: that row keeps the stream's version; the page's other rows load as read.
  let liveTick = 0;
  // M-4127 (Prism #4776): the room's detail is read in request order. An answer applies only when no later read applied
  // already, and no room.changed (a 1:1 agent's presence) came after it was asked: that is newer. Before any detail, the
  // first answer applies whatever raced it.
  // M-4237 (Prism on #4952): a member's presence.changed after the ask no longer drops the whole answer (a group room's
  // settings, read again after its room.changed, would be lost to an agent going idle): the answer applies with that
  // member's live presence kept, stamped per member like the stream's rows.
  let detailEvent = 0, detailAsked = 0, detailApplied = 0, presenceTick = 0;
  const livePresence = new Map();
  const PRESENCE_KEYS = ["presence", "presenceNote", "presenceReason"];
  // S-679 (Prism): the agents that answered live, each stamped: a read asked before that still counts what they left unanswered.
  let answerTick = 0, detailReading = 0;
  const liveAnswered = new Map();
  const dropCount = (m) => { if (!m?.unanswered) return m; const { unanswered, ...rest } = m; return rest; };
  const withLiveAnswers = (d, since) => (!Array.isArray(d.members) ? d : { ...d, members: d.members.map((m) => (liveAnswered.get(m?.id) > since ? dropCount(m) : m)) });
  /** The answer's members, each one whose presence the stream changed after `since` carrying that live state. */
  const withLivePresence = (d, since) => (!Array.isArray(d.members) ? d : { ...d, members: d.members.map((m) => {
    const p = m && livePresence.get(m.id);
    if (!p || p.at <= since) return m;
    const next = { ...m }; for (const k of PRESENCE_KEYS) { if (p[k]) next[k] = p[k]; else delete next[k]; } return next;
  }) });
  // M-4169 (Prism on #4841): a re-read's definitive refusal (removed, or no longer let in) is an answer too, through the same
  // order as a read: the newest one applied stands — a refusal clears nothing older than it, a later read clears it.
  const askDetail = () => {
    const req = ++detailAsked, since = detailEvent, presenceSince = presenceTick, answeredSince = answerTick;
    detailReading += 1;
    // Asked now, not a tick later (M-4170): the client reads one at a time, so the room's read goes ahead of the history
    // a refresh asks next, and its answer (a failure too) need not wait for that history.
    let asked; try { asked = Promise.resolve(client.room(roomId)); } catch { asked = Promise.resolve(null); }
    return asked.catch(() => null).then((d) => { detailReading -= 1; return { d,
      /** Applies it if it is still the newest: true when applied. */
      take: () => {
        if (!st.live || st.removed || req <= detailApplied) return false;
        if (d?.ok) {
          if (REFUSALS.has(st.error)) return false;
          st.verified = true; st.coldFallback = false;
          if (since !== detailEvent && st.detail) return false;
          detailApplied = req; st.detail = withLiveAnswers(withLivePresence(d, presenceSince), answeredSince); st.error = null; return true;
        }
        if (!REFUSALS.has(d?.code) && d?.status !== 401) return false;
        detailApplied = req; st.error = d?.code || "revoked"; wipe(); onEvict?.(); return true;
      } }; });
  };
  const rowAt = new Map();
  const live = (m) => {
    if (m && typeof m.id === "string") {
      rowAt.set(m.id, ++liveTick);
      if (m.removed && st.pins) st.pins = st.pins.filter(pin => pin.messageId !== m.id);
    }
    upsert(m);
  };
  // Prism #4670 (2, 4): a reply's event also moves its parent's `ask` (who answered so far) — and only that. It is stamped
  // apart from whole rows: a page read before it takes everything else of the parent from the page (a reaction made while
  // offline, say) and only `ask` from the stream; a page that brings the parent later (not loaded yet) takes it too.
  const askAt = new Map(), liveAsk = new Map();
  const liveParent = (parent) => {
    if (!parent || typeof parent.id !== "string") return;
    askAt.set(parent.id, ++liveTick); liveAsk.set(parent.id, parent.ask);
    const p = st.messages.find((x) => x.id === parent.id); if (p) p.ask = parent.ask;
  };
  const sameRow = (x, m) => x.id === m.id || (m.idempotencyKey && x.idempotencyKey === m.idempotencyKey && sameAuthor(x, m));
  /** What to keep of a page row `m` (read from `since`) next to the held copy `x`: the held row when the stream sent a
   *  whole newer copy; else the page row over it (as upsert merges), with the stream's newer `ask` laid on top. */
  const pageRow = (m, since, x) => {
    if (x && !x.id.startsWith("local:") && rowAt.get(x.id) > since) return x;
    let next = mergedRow(x, m);
    if (askAt.get(m.id) > since) next = { ...next, ask: liveAsk.get(m.id) };
    return next;
  };
  const idemKeyOf = (m) => (m?.idempotencyKey && m.author?.id && !m.author.via ? `${m.author.kind || ""}\u0000${m.author.id}\u0000${m.idempotencyKey}` : null);
  /** Apply a batch of page rows read starting at `since` in O(N + P) using temporary id/idempotency indexes. */
  const applyPageRows = (rows, since) => {
    const byIdIdx = new Map(), byIdemIdx = new Map();
    for (let i = 0; i < st.messages.length; i++) {
      const x = st.messages[i];
      if (!x) continue;
      if (!byIdIdx.has(x.id)) byIdIdx.set(x.id, i);
      const ik = idemKeyOf(x);
      if (ik && !byIdemIdx.has(ik)) byIdemIdx.set(ik, i);
    }
    for (const m of rows) {
      if (!m || m.roomId !== roomId || typeof m.id !== "string") continue;
      let i = byIdIdx.get(m.id);
      if (i === undefined) {
        const ik = idemKeyOf(m);
        if (ik !== null) i = byIdemIdx.get(ik);
      }
      const row = pageRow(m, since, i !== undefined ? st.messages[i] : undefined);
      if (i !== undefined) {
        st.messages[i] = row;
        byIdIdx.set(row.id, i);
        const rik = idemKeyOf(row);
        if (rik) byIdemIdx.set(rik, i);
      } else {
        const idx = st.messages.length;
        st.messages.push(row);
        byIdIdx.set(row.id, idx);
        const rik = idemKeyOf(row);
        if (rik && !byIdemIdx.has(rik)) byIdemIdx.set(rik, idx);
      }
    }
  };
  /** A room read's outcome, through the order fence; a read that failed (not a refusal) is said only while nothing is read. */
  const takeDetail = (a) => { if (!a.take() && !a.d?.ok && !st.detail && !REFUSALS.has(st.error)) st.error = a.d?.code || "failed"; };
  const readDetail = async () => { const a = await askDetail(); if (!st.live) return; takeDetail(a); };
  async function refresh() {
    const since = liveTick;
    // M-4170 (Prism on #4842): the room's read is taken (through its fence) when it answers, not when the history does too —
    // a failed read says so, with its retry, while a slow history is still out.
    const detail = askDetail().then((a) => { if (st.live) { takeDetail(a); changed(); } return a; });
    const [asked, page] = await Promise.all([detail, client.roomMessages(roomId, { limit: 50 })]);
    if (!st.live) return;
    const d = asked.d || { ok: false };
    if (page.ok) {
      applyPageRows(page.messages || [], since); st.more = page.more === true; st.loaded = true; st.pageError = null;
      // M-4170: on a cold (never-parked) open where GET /rooms/:id suffered a transient non-refusal failure, THIS
      // visit's 200 OK GET /rooms/:id/messages already authorized the viewer; allow displaying those fresh rows beside
      // the dock retry banner. Parked revisits and refusals (403/404/401) never set coldFallback.
      if (!everParked && !st.verified && !st.removed && !REFUSALS.has(st.error) && !REFUSALS.has(d.code) && d.status !== 401) {
        st.coldFallback = true;
      }
    }
    else if (d.ok && d.room?.kind === "direct" && d.room.state === "closed" && d.room.archived && page.status === 403 && page.code === "revoked") {
      st.messages = []; st.more = false; st.loaded = true; st.pageError = null;
    } else st.pageError = page.code || "failed";
    changed();
    if (st.loaded && catchAfterLoad) { catchAfterLoad = false; void catchUp(); }
    void readPins();
  }
  /**
   * M-4023: catch up after the stream was away (it reconnected, or the page comes back to the foreground). Nothing sent
   * meanwhile is replayed, so read the newest page — and older pages until one meets a message already held — and merge it
   * in the room's order, each message once: a held one is updated in place, a missed one lands where the room has it.
   * Messages that arrived on the stream while this read was out stay after it. More than CATCH_UP_PAGES pages missed: the
   * held rows can't be joined to the new ones, so the thread restarts from the newest page (older ones load on scroll).
   */
  let catching = null, catchAgain = false, catchAfterLoad = false;
  function catchUp({ coalesce = false, skipDetail = false } = {}) {
    // Prism #4670 (1): the stream came back while the first page is still out — that page may predate what was missed.
    if (st.live && !st.loaded) { catchAfterLoad = true; return Promise.resolve(); }
    if (!st.live) return Promise.resolve();
    if (catching) { if (!coalesce) catchAgain = true; return catching; }
    catching = (async () => {
      let skipNextDetail = skipDetail;
      do {
        catchAgain = false;
        const since = liveTick;
        const before = new Set(st.messages.map((m) => m.id));
        const held = new Set(st.messages.filter((m) => !m.id.startsWith("local:")).map((m) => m.id));
        // M-4127: the detail too — a presence change missed while away (working → idle) is not kept on screen. On its own:
        // it never holds the recovered messages back, and a failed message read doesn't drop it (Prism #4776).
        if (!skipNextDetail) void askDetail().then((a) => { if (a.take()) changed(); });
        skipNextDetail = false;
        let page = await client.roomMessages(roomId, { limit: 50 });
        if (!st.live || !page.ok) return;
        let fresh = page.messages || [], more = page.more === true;
        // Nothing held (an empty room): the newest page is the thread; older ones load on scroll.
        for (let n = 1; held.size && more && fresh.length && !fresh.some((m) => held.has(m.id)) && n < CATCH_UP_PAGES; n++) {
          page = await client.roomMessages(roomId, { before: fresh[0].id, limit: 50 });
          if (!st.live || !page.ok) return;
          const known = new Set(fresh.map((m) => m.id));
          fresh = [...(page.messages || []).filter((m) => !known.has(m.id)), ...fresh];
          more = page.more === true;
        }
        const joined = !held.size || fresh.some((m) => held.has(m.id)) || !more;
        const prevById = new Map(), prevByIdem = new Map();
        for (let i = 0; i < st.messages.length; i++) {
          const y = st.messages[i];
          if (!y) continue;
          if (!prevById.has(y.id)) prevById.set(y.id, y);
          const ik = idemKeyOf(y);
          if (ik && !prevByIdem.has(ik)) prevByIdem.set(ik, y);
        }
        const freshIds = new Set(), freshIdems = new Set();
        const merged = fresh.map((m) => {
          freshIds.add(m.id);
          const ik = idemKeyOf(m);
          if (ik) freshIdems.add(ik);
          // M-4031: a whole live copy newer than this read stays; a live `ask` alone is laid over the page's row.
          const prev = prevById.get(m.id) ?? (ik ? prevByIdem.get(ik) : undefined);
          return pageRow(m, since, prev);
        });
        const inFresh = (x) => freshIds.has(x.id) || (!!idemKeyOf(x) && freshIdems.has(idemKeyOf(x)));
        // Held before the read and not in it: older than the page (it reaches back to a held row). Arrived during the read,
        // or still being sent: after it.
        // M-4127 (Prism #4776): a held answer-to-come whose question is in the page but which the page no longer has is gone
        // (the question was answered, cancelled or failed meanwhile): never kept as "working" or "queued".
        const gonePending = (x) => x.answerTo && !x.text && (x.stage === "working" || x.stage === "queued") && freshIds.has(x.answerTo);
        const older = joined ? st.messages.filter((x) => before.has(x.id) && !x.id.startsWith("local:") && !inFresh(x) && !gonePending(x)) : [];
        const after = st.messages.filter((x) => (!before.has(x.id) || x.id.startsWith("local:")) && !inFresh(x));
        st.messages = [...older, ...merged, ...after];
        // Prism #4670 (3): what lies before the page — the page's own answer when nothing was held, more when it couldn't join.
        if (!held.size) st.more = more; else if (!joined) st.more = true;
        changed();
      } while (catchAgain && st.live);
    })().finally(() => { catching = null; });
    return catching;
  }
  /**
   * M-3340: my pins, read again (opening the room; my other tab or device changed them: pins.changed). M-4395: in a
   * one-to-one chat too (the Hub assistant's, and an agent's), mine only, as in a room. A Hub that keeps none for it
   * answers no pins, and none are offered.
   */
  async function readPins() {
    const kind = st.detail?.room?.kind;
    if (!pinsOn || typeof client.roomPins !== "function" || (kind !== "group" && kind !== "direct")) return;
    const r = await client.roomPins(roomId);
    if (!st.live) return;
    if (r?.ok && Array.isArray(r.pins)) { st.pins = r.pins.filter((p) => p && typeof p.messageId === "string"); changed(); }
  }
  // S-679: how many questions each agent left unanswered comes with the room's own read. An answer clears it here at once; a
  // question that ended is one read, also when several end together.
  let silentTimer = null;
  const noteSilent = (m, prev) => {
    if ((st.detail?.room?.kind ?? "group") !== "group") return;                       // not read yet: it may be a group
    const change = silentChange(m, prev, st.detail?.members, detailReading > 0);
    if (change === "answered") {
      liveAnswered.set(m.author.id, ++answerTick);
      if (st.detail) st.detail = { ...st.detail, members: (st.detail.members ?? []).map((x) => (x.id === m.author.id ? dropCount(x) : x)) };
    }
    if (change !== "read") return;
    if (st.parked) { dirtyWhileParked = true; return; }
    if (silentTimer) return;
    silentTimer = setTimeout(() => { silentTimer = null; if (!st.live) return; if (st.parked) dirtyWhileParked = true; else void readDetail().then(changed); }, 300);
    silentTimer?.unref?.();
  };
  // An event can fill an existing waiting row. Edits, reactions, history and reconnect pages stay silent.
  const entered = new Set();
  const onMessage = (added) => (d) => {
    if (!st.live || d?.roomId !== roomId) return;
    const m = d.message;
    const prev = m && st.messages.find((x) => sameRow(x, m));
    // Use the event before folding: a sixth answer can disappear behind "show more" as it arrives.
    const fresh = m?.roomId === roomId && typeof m.id === "string" && m.author?.kind !== "system"
      && (prev ? fillsAnswer(prev, m) : added && hasContent(m));
    const incoming = fresh && !isMine(m.author, st.detail?.me?.id || meId);
    const sender = incoming && authorLine(m.author, false, st.detail?.room?.kind === "direct");
    noteSilent(m, prev);
    // M-5858: keep a group-room manager's server-reported waitingQuestions count fresh when a question opens or settles.
    const waitChanged = st.detail?.room?.kind === "group" && st.detail?.me?.role === "manager" && (
      (m?.answerTo && ((prev?.stage === "working" || prev?.stage === "queued") !== (m.stage === "working" || m.stage === "queued")))
      || (added && m?.ask && (count(m.ask.working) > 0 || count(m.ask.later) > 0))
      || (!added && d.parent?.ask && ((count(prev?.ask?.working) > 0 || count(prev?.ask?.later) > 0) !== (count(d.parent.ask.working) > 0 || count(d.parent.ask.later) > 0)))
    );
    if (waitChanged) {
      if (st.parked) dirtyWhileParked = true;
      else if (!silentTimer) {
        silentTimer = setTimeout(() => { silentTimer = null; if (!st.live) return; if (st.parked) dirtyWhileParked = true; else void readDetail().then(changed); }, 300);
        silentTimer?.unref?.();
      }
    }
    live(m);
    if (!added && d.parent) liveParent(d.parent);
    // Only a live first delivery starts motion. Own sends enter through the outbox.
    const arriving = incoming && st.loaded && !entered.has(m.id);
    if (arriving) entered.add(m.id);
    changed(sender ? { sender, reply: agentDirect() } : undefined, arriving ? m.id : undefined);
  };
  const on = (fn) => (data) => { if (st.live && data && data.roomId === roomId) { fn(data); changed(); } };
  // M-3127 B: an answer's buttons and polls — the direct chat's own actions (one key per intent, my vote kept in this tab),
  // on this room's messages; the Hub says who may press (403 not-asker) and closes polls.
  const actions = createHubButtonActions({ id: roomId, get features() { return closedNow() ? [] : st.detail?.room?.kind === "group" ? ["buttons-v1"] : st.detail?.room?.features || []; } }, {
    client, entries: () => st.view, refresh: () => refresh(), changed: () => { for (const fn of [...subs]) { try { fn(); } catch { /* a subscriber's own failure */ } } },
  });
  const unsubscribe = typeof client.subscribeRooms === "function" ? client.subscribeRooms({
    "message.added": onMessage(true),
    "message.updated": onMessage(false),
    // The member's live state as sent: presence, and its note and reason only while the event carries them (a reason
    // alone updates it; an event without one clears it — never a stale reason). M-4849 W2-10: deduplicate unchanged
    // presence events and notify presenceSubs only (never rebuild the message projection or re-render the thread).
    "presence.changed": (d) => {
      if (!st.live || !d || d.roomId !== roomId) return;
      livePresence.set(d.memberId, { at: ++presenceTick, presence: d.presence, presenceNote: d.presenceNote, presenceReason: d.presenceReason });
      const members = st.detail?.members;
      if (!Array.isArray(members)) return;
      const idx = members.findIndex((x) => x && x.id === d.memberId);
      if (idx < 0) return;
      const m = members[idx];
      const same = m.presence === d.presence
        && (d.presenceNote ? m.presenceNote === d.presenceNote : !("presenceNote" in m))
        && (d.presenceReason ? m.presenceReason === d.presenceReason : !("presenceReason" in m));
      if (same) return;
      const next = { ...m, presence: d.presence };
      for (const k of PRESENCE_KEYS.slice(1)) { if (d[k]) next[k] = d[k]; else delete next[k]; }
      const nextMembers = members.slice();
      nextMembers[idx] = next;
      st.detail = { ...st.detail, members: nextMembers };
      for (const fn of [...presenceSubs]) { try { fn(); } catch { /* a subscriber's own failure */ } }
    },
    "member.changed": (d) => {
      if (!st.live || !d || d.roomId !== roomId) return;
      if (st.parked) { dirtyWhileParked = true; return; }
      void readDetail().then(changed);
    },
    "pins.changed": (d) => {
      if (!st.live || !d || d.roomId !== roomId) return;
      if (st.parked) { pinsDirty = true; return; }
      void readPins();
    },
    // M-4237: a group room's event carries its list row, not its settings (who may add agents, @all, history): the room is
    // read again, after the event, so that read is the newest and a change saved here (or by another manager) is drawn.
    "room.changed": (d) => {
      if (!st.live || !d || d.roomId !== roomId) return;
      detailEvent++;
      if (d.removed) { st.removed = true; wipe(); onEvict?.(); changed(); return; }
      if (d.room && st.detail) st.detail = { ...st.detail, room: { ...st.detail.room, ...d.room } };
      if (st.parked) { dirtyWhileParked = true; return; }
      changed();
      if ((st.detail?.room?.kind ?? d.room?.kind) === "group") void readDetail().then(changed);
    },
    // M-4023 / W2-13: the stream dropped and is back; when server proves continuity (`complete === true`), skip catch-up
    // (including for parked rooms, which already received replayed events). Otherwise mark parked rooms dirty or catch up.
    reconnected: (info) => { if (info?.complete === true) return; if (st.parked) { dirtyWhileParked = true; return; } void catchUp(); },
  }) : () => {};
  /** One page older than what is held (the server's `before=`). False when there was nothing to fetch. */
  async function older() {
    if (!st.live || loadingOlder || !st.more) return false;
    const first = st.messages[0]; if (!first) return false;
    loadingOlder = true;
    let did = false;
    try {
      const page = await client.roomMessages(roomId, { before: first.id, limit: 50 });
      if (!st.live || !page.ok) return false;
      const heldIds = new Set(st.messages.map((x) => x.id));
      const incoming = (page.messages || []).filter((m) => !heldIds.has(m.id));
      if (!incoming.length) st.more = false;
      else { st.readingUp = true; st.messages = [...incoming, ...st.messages]; st.more = page.more === true; did = true; }
    } finally { loadingOlder = false; }
    changed();
    return did;
  }
  /** The thread's quote key (`room-N`) or a stored message id: load pages until that row is held, then true. */
  async function findQuoted(key) {
    if (typeof key !== "string" || !key) return false;
    const wanted = st.messages.some((m) => m.id === key) ? key : (() => {
      const n = Number(key.startsWith(`${BOOT}-`) ? key.slice(BOOT.length + 1) : key);
      if (!Number.isSafeInteger(n)) return null;
      for (const [id, v] of ids) if (v === n) return id;
      return null;
    })();
    if (!wanted) return false;
    findingQuoted = true;
    try {
      while (st.live && !st.messages.some((m) => m.id === wanted) && st.more) {
        const n = st.messages.length;
        await older();
        if (st.messages.length === n) break;
      }
      return st.messages.some((m) => m.id === wanted);
    } finally { findingQuoted = false; }
  }
  const notify = () => { for (const fn of [...subs]) { try { fn(); } catch { /* a subscriber's own failure */ } } };
  function park() {
    if (!st.live) return;
    revalidateSeq++;
    everParked = true;
    st.parked = true; st.readingUp = false; st.revalidating = false; st.verified = false; st.coldFallback = false;
    trimLive();
  }
  function resume() {
    if (!st.live || st.removed || REFUSALS.has(st.error)) return false;
    const seq = ++revalidateSeq;
    everParked = true;
    st.parked = false; st.revalidating = true; st.verified = false; st.coldFallback = false;
    notify();
    void askDetail().then((a) => {
      if (!st.live || st.removed || REFUSALS.has(st.error)) return;
      const d = a.d;
      if (REFUSALS.has(d?.code) || d?.status === 401) {
        a.take();
        if (seq === revalidateSeq) { st.revalidating = false; changed(); }
        return;
      }
      if (seq !== revalidateSeq || st.parked) return;
      if (d?.ok) {
        const prevKey = detailRenderKey(st.detail);
        a.take();
        if (st.removed || REFUSALS.has(st.error)) return;
        st.verified = true; st.coldFallback = false; st.revalidating = false; st.error = null;
        if (!viewDirty && st.view.length > 0 && !outbox.list().length && detailRenderKey(st.detail) === prevKey) notify();
        else changed();
        if (!st.loaded) { dirtyWhileParked = false; pinsDirty = false; void refresh(); return; }
        if (dirtyWhileParked || outbox.list().length > 0) { dirtyWhileParked = false; void catchUp({ skipDetail: true }); }
        if (pinsDirty || (pinsOn && st.pins === null)) { pinsDirty = false; void readPins(); }
        return;
      }
      st.verified = false; st.coldFallback = false; st.revalidating = false;
      if (!REFUSALS.has(st.error)) st.error = d?.code || "failed";
      changed();
    });
    return true;
  }
  const isShedSection = (sec) => !!sec && !sec.ok && ((sec.status === 413 && sec.code === "size-limit") || (sec.status === 429 && sec.code === "backpressure"));
  function hydrateFromSeed(seed) {
    const d = seed.detail;
    if (!d.ok) {
      detailAsked = 1; detailApplied = 1; st.error = d.code || "failed";
      if (REFUSALS.has(d.code) || d.status === 401) { wipe(); onEvict?.(); }
      changed();
      return;
    }
    detailAsked = 1; detailApplied = 1; st.verified = true; st.coldFallback = false; st.detail = withLivePresence(d, 0); st.error = null;
    const messages = seed.messages;
    const closedDirectRevoked = d.room?.kind === "direct" && d.room.state === "closed" && d.room.archived && messages?.status === 403 && messages?.code === "revoked";
    if (messages?.ok) {
      applyPageRows(messages.messages || [], 0); st.more = messages.more === true; st.loaded = true; st.pageError = null;
    } else if (closedDirectRevoked) {
      st.messages = []; st.more = false; st.loaded = true; st.pageError = null;
    } else if (!messages || isShedSection(messages)) {
      const since = liveTick;
      void (async () => {
        let page;
        try { page = await client.roomMessages(roomId, { limit: 50 }); } catch { page = { ok: false, code: "failed" }; }
        if (!st.live) return;
        if (page.ok) { applyPageRows(page.messages || [], since); st.more = page.more === true; st.loaded = true; st.pageError = null; }
        else if (d.room?.kind === "direct" && d.room.state === "closed" && d.room.archived && page.status === 403 && page.code === "revoked") {
          st.messages = []; st.more = false; st.loaded = true; st.pageError = null;
        } else st.pageError = page.code || "failed";
        changed();
        if (st.loaded && catchAfterLoad) { catchAfterLoad = false; void catchUp(); }
      })();
    } else {
      st.pageError = messages.code || "failed";
    }
    const kind = d.room?.kind;
    if (pinsOn && !closedDirectRevoked && (kind === "group" || kind === "direct")) {
      const pins = seed.pins;
      if (pins?.ok && Array.isArray(pins.pins)) st.pins = pins.pins.filter((p) => p && typeof p.messageId === "string");
      else if (!pins || isShedSection(pins)) void readPins();
    }
    changed();
  }
  if (initialSeed && initialSeed.roomId === roomId && initialSeed.detail && !isShedSection(initialSeed.detail)) hydrateFromSeed(initialSeed);
  else void refresh();
  const offOutbox = outbox.subscribe((added) => { if (st.live) changed(undefined, added); });
  return {
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    subscribePresence(fn) { presenceSubs.add(fn); return () => presenceSubs.delete(fn); },
    detail: () => st.detail, raw: () => st.messages, messages: () => st.view, loaded: () => st.loaded, error: () => st.error || st.pageError, readError: () => st.error,
    readyForDisplay: () => st.live && !st.removed && !REFUSALS.has(st.error) && !st.revalidating && (st.verified || st.coldFallback),
    isParked: () => st.parked,
    setReadingUp(on) {
      const next = !!on;
      if (st.readingUp === next) return;
      st.readingUp = next;
      if (!next) { trimLive(); if (!st.parked) changed(); }
    },
    park, resume,
    closed: closedNow, removed: () => st.removed, more: () => st.more,
    room: () => ({ ...(st.detail?.room || {}), ownerName: "" }),
    // M-3125: this store carries files (pageCarriesFiles reads the mark), sent as the post's `files`.
    filesV1: true,
    // M-4396: my messages being sent, drawn as the shared thread's sending bubble (the room's outbox holds them).
    outgoing: () => outbox.list(),
    addOutgoing(e) { outbox.add(e); },
    patchOutgoing(clientId, fn) { return outbox.patch(clientId, fn); },
    dropOutgoing(clientId) { outbox.retire(clientId); },
    async send(text, { mentions = [], replyTo, files, idempotencyKey: retryKey, draw = true } = {}) {
      // M-4027: a retry of the same draft passes the key its first try used — the Hub stores one post per key, so a post
      // that was committed but whose answer was lost is not stored twice. Anything else is a new post with a new key.
      const idempotencyKey = typeof retryKey === "string" && /^[A-Za-z0-9-]{8,128}$/.test(retryKey) ? retryKey
        : (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`).replace(/[^A-Za-z0-9-]/g, "");
      // M-3951: my message shows at once, as the Fleet chat's does: in a 1:1 with its ◷ until the Hub's copy replaces it.
      // Files keep today's path (their chips stay in the composer until the Hub has them).
      // Prism #4676 (3): a retry whose first try the stream already delivered (only its answer was lost) draws nothing new.
      const confirmed = st.messages.some((m) => mineWithKey(m, idempotencyKey, st.detail?.me?.id || meId));
      // M-4396: `draw: false` — the room page already shows this message as its sending bubble.
      const me = st.detail?.me?.id || meId, local = `local:${idempotencyKey}`, draws = draw && !files?.length && !!text && !!me && !confirmed;
      if (draws) { st.messages.push({ id: local, roomId, at: Date.now(), author: { kind: "person", id: me, name: "" }, text, mentions, idempotencyKey,
        ...(replyTo ? { replyTo } : {}), ...(st.detail?.room?.kind === "direct" ? { receiptStage: "queued" } : {}) }); changed(undefined, local); }
      let r;
      try { r = await client.sendRoomMessage(roomId, { text, mentions, replyTo, idempotencyKey, ...(files?.length ? { files } : {}) }); }
      finally { if (draws) st.messages = st.messages.filter((m) => m.id !== local); }
      // The stored message, as the Hub answers it: `{ message }`, or the message itself (Ridge's server) — drawn at once,
      // whether or not the stream is up yet (a first send after opening the room must not vanish).
      const { ok, ...bare } = r || {};
      const sent = r && r.message ? r.message : ok && typeof bare.id === "string" && typeof bare.roomId === "string" ? bare : null;
      // The stream's copy, when it came first, is at least as new as the send's answer (its stage may already be ✓).
      if (ok && sent && !st.messages.some((m) => m.id === sent.id)) upsert(sent);
      if (draws || (ok && sent)) changed();
      // M-4127: a 1:1 question still waiting has an answer row with its place in the agent's queue, which only a page read
      // carries (the stream sends the question alone): read the newest page, so the thread knows whether it is next.
      if (ok && sent && st.detail?.room?.kind === "direct" && sent.receiptStage === "queued") void catchUp();
      // M-4027: the key this send carried (a retry must repeat the key of exactly what it sends).
      return r && typeof r === "object" ? { ...r, sentKey: idempotencyKey } : r;
    },
    /**
     * M-4396 (Prism on #5159): a send's answer, applied to the room's store open when it comes (not the one open when the
     * send started): the stored message drawn at once, as send() does, even with no stream event for it.
     */
    acceptSent(r) {
      if (!st.live || !r || !r.ok) return;
      const { ok, ...bare } = r;
      const sent = r.message ? r.message : typeof bare.id === "string" && typeof bare.roomId === "string" ? bare : null;
      if (!sent || st.messages.some((m) => m.id === sent.id)) return;
      upsert(sent); changed();
      if (st.detail?.room?.kind === "direct" && sent.receiptStage === "queued") void catchUp();
    },
    older, findQuoted,
    /**
     * M-3127 C: the thread key of message `messageId`, loading older pages (at most 40) until it is here, and opening its
     * question's folded answers when it is one of them; null when this room no longer has it (or I may not see it).
     */
    async find(messageId) {
      for (let i = 0; i <= 40 && st.live; i++) {
        const m = st.messages.find((x) => x.id === messageId);
        if (m) {
          if (m.answerTo && !expanded.has(m.answerTo)) { expanded.add(m.answerTo); changed(); }
          const x = st.view.find((v) => v.roomMessage === messageId);
          return x ? `${x.boot}-${x.id}` : null;
        }
        if (!st.more) return null;
        const before = st.messages.length; await older();
        if (st.messages.length === before) return null;   // a page that failed or brought nothing new
      }
      return null;
    },
    /** 「展開其餘 N 則」: show every answer of that question. */
    expand(messageId) { if (typeof messageId === "string" && !expanded.has(messageId)) { expanded.add(messageId); changed(); } },
    /** Who is working on an answer in this room now (its answer row has no text yet): their names, in arrival order. */
    working() { return cachedWorkers.map((w) => w.name); },
    /** M-3596: the answer rows still without text (a 1:1 room's open question: working or queued), for its status line. */
    pendingAnswers() { return cachedPendingAnswers; },
    /** The same, as members ({ kind, name }) — what workingLine() words (the room assistant by its own name). */
    workers() { return cachedWorkers; },
    /**
     * M-3127: add or take back my reaction on a message of this group room. The answer's reactions are drawn at once (the
     * stream's message.updated brings the same); a refusal leaves the message as it was → the client's answer.
     */
    async react(messageId, emoji, on) {
      if (closedNow() || st.detail?.room?.kind !== "group" || typeof client.reactRoomMessage !== "function") return { ok: false, code: "closed" };
      const r = await client.reactRoomMessage(roomId, messageId, emoji, on);
      const m = st.messages.find((x) => x.id === messageId);
      if (st.live && r?.ok && m && Array.isArray(r.reactions)) { if (r.reactions.length) m.reactions = r.reactions; else delete m.reactions; changed(); }
      return r;
    },
    /**
     * M-4399: my newest question that still has an open answer (queued or being worked on), as the composer's Withdraw
     * offers it; null when none. Mine: a person's own words (not an app's on my behalf), not one still being sent.
     */
    /** M-4522: every question of mine that can still be withdrawn, newest first (myOpenQuestion is the first). */
    openQuestions() { return cachedOpenQuestions; },
    myOpenQuestion() { return cachedOpenQuestions[0] ?? null; },
    /** M-5127: open questions someone else typed that I may still withdraw (relayed for me, my agent's, or as a manager). */
    othersWithdrawable() { return cachedOthersWithdrawable; },
    /** M-5127: the Hub's own message (not its drawn rows), by id. */
    rawMessage(id) { return st.messages.find((m) => m.id === id) ?? null; },
    /** M-4399: withdraw my open question; its open answers end as withdrawn here at once (the stream brings the same). */
    async withdraw(messageId) {
      if (typeof client.withdrawRoomQuestion !== "function") return { ok: false, code: "closed" };
      const result = await client.withdrawRoomQuestion(roomId, messageId);
      if (st.live && result?.ok) {
        // A 1:1 with an agent: the question itself ends (and its mark settles as the Hub's cancelled; its waiting row goes,
        // in live()). A group room, and the Hub assistant's 1:1: its open answer rows end as withdrawn.
        const question = st.messages.find((m) => m.id === messageId);
        if (agentDirect()) { if (question) live({ ...question, stage: "not-answered", reasonCode: "asker-withdrawn", receiptStage: "cancelled" }); }
        else {
          for (const m of [...st.messages])
            if (m.answerTo === messageId && !m.text && (m.stage === "working" || m.stage === "queued")) live({ ...m, stage: "not-answered", reasonCode: "asker-withdrawn" });
          // M-5127 (Prism): withdrawn by someone other than its asker (my agent's question, or as a manager), the line is
          // neutral before the Hub's own update brings ask.withdrawnBy. A question I asked, relayed for me included, keeps mine.
          const me = st.detail?.me?.id || meId;
          if (question) {
            const byOther = !(question.author?.kind === "person" && question.author.id === me);
            const openAsk = question.ask && (count(question.ask.working) > 0 || count(question.ask.later) > 0);
            if (openAsk) {
              const nextWithdrawn = count(question.ask.withdrawn) + count(question.ask.working) + count(question.ask.later);
              live({ ...question, ...(byOther ? { withdrawnByOther: true } : {}),
                ask: { ...question.ask, working: 0, later: 0, withdrawn: nextWithdrawn,
                  ...(byOther ? { withdrawnBy: "other" } : {}),
                  ...(question.ask.total === 1 && nextWithdrawn === 1 ? { reason: "withdrawn" } : {}) } });
            } else if (byOther) live({ ...question, withdrawnByOther: true });
          }
          if (st.detail?.room) {
            const prevIds = Array.isArray(st.detail.room.waitingQuestionIds) ? st.detail.room.waitingQuestionIds.filter((id) => id !== messageId) : undefined;
            const prevCount = Number.isSafeInteger(st.detail.room.waitingQuestions) ? st.detail.room.waitingQuestions : undefined;
            if (prevIds !== undefined || (prevCount !== undefined && prevCount > 0)) {
              st.detail = { ...st.detail, room: { ...st.detail.room,
                ...(prevIds !== undefined ? { waitingQuestionIds: prevIds, waitingQuestions: prevIds.length } : { waitingQuestions: Math.max(0, prevCount - 1) }) } };
            }
          }
        }
        changed();
      }
      return result;
    },
    /** M-5858: room manager withdraws only the confirmed `questionIds` in this group room (newer questions stay waiting). */
    async withdrawAll(questionIds) {
      if (typeof client.withdrawAllRoomQuestions !== "function") return { ok: false, code: "closed" };
      const ids = [...new Set((Array.isArray(questionIds) ? questionIds : []).filter((id) => typeof id === "string" && id && !id.startsWith("local:")))];
      if (!ids.length) return { ok: false, code: "not-open", status: 409 };
      const idSet = new Set(ids);
      const result = await client.withdrawAllRoomQuestions(roomId, ids);
      if (st.live && result?.ok) {
        const me = st.detail?.me?.id || meId;
        for (const m of [...st.messages]) {
          if (m.answerTo && idSet.has(m.answerTo) && !m.text && (m.stage === "working" || m.stage === "queued")) {
            live({ ...m, stage: "not-answered", reasonCode: "asker-withdrawn" });
          } else if (idSet.has(m.id) && m.ask && (count(m.ask.working) > 0 || count(m.ask.later) > 0)) {
            const byOther = !(m.author?.kind === "person" && m.author.id === me);
            const nextWithdrawn = count(m.ask.withdrawn) + count(m.ask.working) + count(m.ask.later);
            live({ ...m, ...(byOther ? { withdrawnByOther: true } : {}),
              ask: { ...m.ask, working: 0, later: 0, withdrawn: nextWithdrawn,
                ...(byOther ? { withdrawnBy: "other" } : {}),
                ...(m.ask.total === 1 && nextWithdrawn === 1 ? { reason: "withdrawn" } : {}) } });
          }
        }
        if (st.detail?.room) {
          const rest = Array.isArray(st.detail.room.waitingQuestionIds) ? st.detail.room.waitingQuestionIds.filter((id) => !idSet.has(id)) : [];
          st.detail = { ...st.detail, room: { ...st.detail.room, waitingQuestionIds: rest, waitingQuestions: rest.length } };
        }
        changed();
        void readDetail().then(changed);
      } else if (st.live && (result?.code === "not-open" || result?.status === 409)) {
        if (st.detail?.room) {
          const rest = Array.isArray(st.detail.room.waitingQuestionIds) ? st.detail.room.waitingQuestionIds.filter((id) => !idSet.has(id)) : [];
          st.detail = { ...st.detail, room: { ...st.detail.room, waitingQuestionIds: rest, waitingQuestions: rest.length } };
        }
        changed();
        void readDetail().then(changed);
      }
      return result;
    },
    async deleteMessage(messageId) {
      const result = await client.deleteRoomMessage(roomId, messageId);
      if (st.live && result?.ok) {
        const original = st.messages.find(message => message.id === messageId);
        if (original) live({ id: original.id, roomId, at: original.at, author: original.author, sequence: original.sequence, text: "", mentions: [], answerTo: original.answerTo, removed: result.removed || "author",
          ...(result.clearedAnswer ? { deletedQuestionAndAnswer: true } : {}) });
        if (st.detail?.room?.kind === "direct") {
          const suppressed = [];
          const answer = st.messages.find(row => row.id === `${messageId}:answer`);
          // A running agent can reply before the delete response reaches this tab.
          if (result.clearedAnswer || answer?.stage === "queued" || answer?.stage === "working") suppressed.push(`${messageId}:answer`);
          if (result.related) suppressed.push(result.related, `${result.related}:answer`);
          for (const id of suppressed) {
            const message = st.messages.find(row => row.id === id);
            if (message) live({ id, roomId, at: message.at, author: message.author, sequence: message.sequence, text: "", mentions: [], removed: "with-question" });
          }
        }
        if (st.pins) st.pins = st.pins.filter(pin => pin.messageId !== messageId);
        changed();
      }
      return result;
    },
    /** M-3340: my pins (newest first: { messageId, pinnedAt, message }); offered when this Hub keeps them for me. */
    pins: () => st.pins || [],
    pinsOffered: () => Array.isArray(st.pins),
    isPinned: (messageId) => (st.pins || []).some((p) => p.messageId === messageId),
    /** Pin (on) or unpin a message for me only; the Hub answers with my pins → the client's answer (pins-full past 50). */
    async setPin(messageId, on) {
      if (!Array.isArray(st.pins) || typeof client.pinRoomMessage !== "function") return { ok: false, code: "unavailable" };
      const r = await client.pinRoomMessage(roomId, messageId, on);
      if (st.live && r?.ok && Array.isArray(r.pins)) { st.pins = r.pins.filter((p) => p && typeof p.messageId === "string"); changed(); }
      return r;
    },
    // M-4116: my own message still being sent (`local:`, no Hub id yet) is not a place to read to: the row before it is.
    markRead() { let last = null; for (let i = st.messages.length - 1; i >= 0 && !last; i--) if (!st.messages[i].id.startsWith("local:")) last = st.messages[i]; return last ? client.markRoomRead(roomId, last.id) : Promise.resolve({ ok: true }); },
    refresh, catchUp, clickButton: actions.clickButton, vote: actions.vote, busy: actions.busy, mine: actions.mine,
    stop() { st.live = false; st.parked = false; if (rateTimer) { clearTimeout(rateTimer); rateTimer = null; } if (silentTimer) { clearTimeout(silentTimer); silentTimer = null; } revalidateSeq++; subs.clear(); presenceSubs.clear(); unsubscribe(); actions.stop(); offOutbox(); wipe(); },
  };
}

/**
 * Wide enough for the side rail: the shared stylesheet hides `.u-rail` below 1200 px (app.css), so a narrower page shows
 * the members panel in a sheet instead (spec §2: on a phone, a bottom drawer) — the Fleet's rail rule itself unchanged.
 */
const RAIL_QUERY = "(min-width: 1200px)";
function useRailWide() {
  const q = typeof matchMedia === "function" ? matchMedia(RAIL_QUERY) : null;
  const [wide, setWide] = useState(() => !!q?.matches);
  useEffect(() => { if (!q) return undefined; const on = () => setWide(!!q.matches); q.addEventListener?.("change", on); return () => q.removeEventListener?.("change", on); }, []);
  return wide;
}
/**
 * dev-claude2's members panel (hub-room-members.js), when this Hub serves it; otherwise the rail stays closed. M-4169: kept
 * once loaded, so the next room draws it in its first frame: null while it loads, false when this Hub serves none (a failed
 * load is tried again by the next room).
 */
/**
 * Show an actionable Reload toast when a lazy Hub module import fails with SyntaxError on an older tab.
 */
export function notifyStaleTab(err, reload = () => void reloadPage()) {
  if (!isStaleModuleError(err)) return false;
  toast(t("staleTab.title"), false, { action: { label: t("staleTab.reload"), onClick: reload }, duration: 12000 });
  return true;
}

const STALE_MEMBERS_PANEL = () => html`<${StaleTabPrompt} />`;
let membersPanel = null, membersLoading = null;
const loadMembersPanel = () => (membersLoading ??= import("./hub-room-members.js").then(
  (m) => (membersPanel = typeof m.RoomMembersPanel === "function" ? m.RoomMembersPanel : false),
  (err) => {
    if (isStaleModuleError(err)) return (membersPanel = STALE_MEMBERS_PANEL);
    membersLoading = null;
    return false;
  }));
function useMembersPanel() {
  const [Panel, setPanel] = useState(() => membersPanel);
  useEffect(() => { if (membersPanel !== null) return undefined; let live = true; loadMembersPanel().then((C) => { if (live) setPanel(() => C); }); return () => { live = false; }; }, []);
  return Panel;
}
/**
 * M-4169: a room switch draws the room's final frame at once, as the Fleet chat keeps its frame when another agent's chat
 * opens: the members rail's place (shown or hidden as this device last chose — the one-to-one chat's context rail's
 * choice: one right-hand panel), the header's members button and ⋯, and the box in its full shape are there from the
 * first render, held until this visit's read answers. Nothing of an earlier visit is shown: the members, the box's words
 * and files come from this visit's read, as do the room purpose and its editing controls.
 */
const RAIL_KEY = "agend_hub_context";
const roomRailOpen = () => { try { return localStorage.getItem(RAIL_KEY) !== "0"; } catch { return true; } };
const setRoomRailPref = (open) => { try { localStorage.setItem(RAIL_KEY, open ? "1" : "0"); } catch { /* not remembered */ } };

/**
 * A room of a Hub with rooms (spec §3–§5): its header (a square avatar, its name, "3 人 · 12 個 Agent · 房間助理"), the
 * Fleet chat's thread (panel-hub.js's HubThread, given as `Thread`: the thread wiring is one), the room's composer, and
 * the members panel on the right. `client`: the Hub client; `me`: { id } from the session.
 */
/** #5146 review: each post key's files as sent (ids, joined), for the page's life; bounded, the oldest first out. */
const keyFilesSent = new Map();
/** Tests only: the bounded map's oldest entries gone (as after 500 later sends). */
export function forgetHubPostKeys() { keyFilesSent.clear(); }
function noteKeyFiles(key, files) {
  keyFilesSent.delete(key); keyFilesSent.set(key, files);
  while (keyFilesSent.size > 500) keyFilesSent.delete(keyFilesSent.keys().next().value);
}
/**
 * M-4396 (Prism on #5159): my sends still going, or failed, kept per signed-in room (the composer's draft key) for the
 * page's life — not in the mounted room store: a bubble and its files outlive leaving the room, a send that fails after
 * leaving is there (with its files and key) when the room is opened again, and one whose answer was lost is reconciled
 * against the room's stored rows by its key when the room is read again. Posts go out in the order they were sent, per
 * room (uploads run side by side). A session boundary (forgetHubOutbox, from panel-hub.js) drops them all and fences any
 * still in flight; each one leaving the outbox releases its local picture previews.
 */
const outboxes = new Map();
let outboxEpoch = 0;
const freeOutFiles = (e) => { for (const f of e?.files || []) if (f.preview) { try { globalThis.URL?.revokeObjectURL?.(f.preview); } catch { /* gone */ } } };
export function forgetHubOutbox() {
  outboxEpoch++;
  for (const o of outboxes.values()) {
    for (const f of o.fileDraft.current) abortFileUploads(f.key);
    for (const e of o.list()) for (const f of e.files || []) abortFileUploads(f.key);
    o.drop();
  }
}
/**
 * M-4396 (the leader on #5159, after #5160): what an outbox holds keeps the page from reloading quietly, and makes Reload
 * wait or ask — a send still out (holdSend: Reload waits, then says it is still sending), a failed one's files (holdFiles:
 * Reload asks about the files) and its words (holdMessages: Reload asks about unsent messages).
 */
function outboxHolds(holds, list) {
  try {
    pageReload.holdSend?.(holds.send, list.some((e) => e.outgoing?.state === "sending" || e.outgoing?.state === "queued"));
    const failed = list.filter((e) => e.outgoing?.state === "failed");
    pageReload.holdFiles?.(holds.files, failed.flatMap((e) => (e.files || []).map((f) => ({ key: `out:${e.clientId}:${f.key}` }))));
    pageReload.holdMessages?.(holds.words, failed.filter((e) => String(e.text || "").trim())
      .map((e) => ({ id: e.clientId, files: (e.files || []).map((f) => `out:${e.clientId}:${f.key}`) })));
  } catch { /* the page's reload check is never a reason a send fails */ }
}
function makeOutbox(key = "") {
  // Keep a room's unsent files in memory under the same room and session key as its outbox, for the page's life — with
  // its draft's words (M-4523, M-4431 item 5: before, leaving the room dropped them). Late upload patches follow the
  // draft across mounts. The draft store hears how many there are (the list's 「草稿」, and a reload's note).
  const fileDraft = { current: [], listener: null };
  const setFiles = (next) => {
    fileDraft.current = next;
    holdFiles(fileDraft, next);
    roomComposer.noteHubDraftFiles?.(key, next.length);
    fileDraft.listener?.(next);
  };
  const subs = new Set(), holds = { send: {}, files: {}, words: {} };
  // `gen`: the session generation this outbox serves now. A session boundary empties it and moves it on (a mounted room
  // keeps its outbox: what is sent after the boundary is admitted in the new generation); a send in flight from before
  // carries its own generation and stops at the next step.
  let list = [], turn = Promise.resolve(), gen = outboxEpoch, store = null;
  const notify = (added) => { outboxHolds(holds, list); for (const fn of [...subs]) { try { fn(added); } catch { /* a subscriber's own failure */ } } };
  return {
    fileDraft, setFiles,
    list: () => list,
    take: (clientId) => list.find((e) => e.clientId === clientId) || null,
    /** Admitted into the session's generation now: false only when it could not be (the caller keeps the words). */
    add(e) { if (gen !== outboxEpoch) { for (const x of list) freeOutFiles(x); list = []; turn = Promise.resolve(); gen = outboxEpoch; } list = [...list, { ...e, gen }]; notify(e); return true; },
    patch(clientId, fn) { let hit = false; list = list.map((e) => (e.clientId === clientId ? (hit = true, fn(e)) : e)); if (hit) notify(); return hit; },
    /** Out of the outbox (sent, stored, deleted, put back): its local previews go with it (`keep`: the caller frees them). */
    retire(clientId, { quiet = false, keep = false } = {}) {
      const e = list.find((x) => x.clientId === clientId);
      if (!e) return null;
      if (!keep) freeOutFiles(e);
      list = list.filter((x) => x !== e);
      if (!quiet) notify(); else outboxHolds(holds, list);
      return e;
    },
    /** M-4523: a deleted bubble back at `at` (Undo) — only in the session generation it was deleted in. */
    restore(e, at) {
      if (!e || e.gen !== gen || gen !== outboxEpoch || list.some((x) => x.clientId === e.clientId)) return false;
      const i = Math.max(0, Math.min(at, list.length));
      list = [...list.slice(0, i), e, ...list.slice(i)]; notify(); return true;
    },
    drop() { setFiles([]); for (const e of list) freeOutFiles(e); list = []; turn = Promise.resolve(); gen = outboxEpoch; notify(); },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    /**
     * A send's place in the room's post order, taken when it is sent: `before` settles when every earlier send has.
     * Prism on #5159: the tail stands for every earlier attempt — a send that ends early (its upload refused, deleted)
     * settles its place only after those before it, so a later send never passes one still waiting.
     */
    queue() { const before = turn; let mine = () => {}; const own = new Promise((r) => { mine = r; }); turn = Promise.all([before, own]).then(() => {}); return { before, done: mine, gen }; },
    /** Still this send's session generation (a boundary since: it stops). */
    current: (g) => g === gen && gen === outboxEpoch,
    /** The room's store while its page is open (its send draws the Hub's copy at once; its rows tell a lost answer). */
    get store() { return store; }, set store(s) { store = s; },
  };
}
/**
 * Prism on #5159: how long a send waits on its transport (the client sets no write deadline). An upload with no progress
 * for `stallMs` fails (Retry uploads it again); a post with no answer for `postMs` fails as unanswered, keeping its exact
 * payload and key (it may have been stored: Retry is the same post). Either way the room's later sends go on.
 */
export const hubOutboxTiming = { postMs: 60_000, stallMs: 90_000 };
/** Tests only: the outboxes kept now, by their room key. */
export function hubOutboxesForTests() { return outboxes; }
/** Carbon on #5287: a chat removed from the list (panel-hub.js removeChat) — its unsent files go (never a held reload). */
export function forgetHubRoomFiles(key) { outboxes.get(key)?.setFiles([]); }
function hubOutbox(key) { let o = outboxes.get(key); if (!o) { o = makeOutbox(key); outboxes.set(key, o); } return o; }
// #5845: only what the Hub shows as a picture once it is stored (hubFileAttachment); any other image type is a download there.
const HUB_PICTURE = /^image\/(?:png|jpeg|gif|webp)$/;
const outImage = (f) => (HUB_PICTURE.test(String(f.mime || f.file?.type || "")) ? (f.preview || f.url) : undefined);
/**
 * One file of a bubble moved on — only by the upload attempt that owns it now (Prism on #5159): an attempt the bubble
 * gave up on (stalled, replaced by Retry's) can no longer write its late progress, file or refusal over the current one.
 * `attempt` 0 is the composer's own upload, handed to the bubble with its chip.
 */
function outPatchFileIn(box, key, fields, attempt) {
  const e = box.list().find((x) => x.files.some((f) => f.key === key && (f.attempt || 0) === attempt));
  if (!e) return false;
  const next = { ...fields, ...(fields.state === "ready" ? { state: "done" } : {}), ...(fields.url ? { hubUrl: fields.url } : {}) };
  box.patch(e.clientId, (x) => ({ ...x, files: x.files.map((f) => (f.key === key && (f.attempt || 0) === attempt ? (() => { const y = { ...f, ...next }; return { ...y, url: outImage(y) }; })() : f)) }));
  return true;
}
const reuploadControllers = new Map();
function abortFileUploads(key) {
  hubAttachments.abortUpload?.(key);
  const set = reuploadControllers.get(key);
  if (!set) return;
  reuploadControllers.delete(key);
  for (const ac of set) { try { ac.abort(); } catch { /* already aborted */ } }
}
async function reuploadOut(box, client, roomId, f) {
  const was = f.attempt || 0, n = was + 1;
  abortFileUploads(f.key);
  if (!f.file) { outPatchFileIn(box, f.key, { state: "failed", error: hf("failed", f.name, ""), attempt: n }, was); return; }
  if (!outPatchFileIn(box, f.key, { state: "uploading", loaded: 0, id: null, attempt: n }, was)) return;
  const ac = typeof AbortController === "function" ? new AbortController() : null;
  if (ac) {
    let set = reuploadControllers.get(f.key);
    if (!set) { set = new Set(); reuploadControllers.set(f.key, set); }
    set.add(ac);
  }
  let r, last = 0;
  try {
    r = await client.upload(roomId, f.file, { onProgress: (loaded, total) => { const at = Date.now(); if (at - last < 80 && loaded < total) return; last = at; outPatchFileIn(box, f.key, { loaded, total }, n); }, ...(ac ? { signal: ac.signal } : {}) });
  } catch { r = { ok: false, status: 0, code: ac?.signal.aborted ? "aborted" : "unreachable" }; }
  finally {
    if (ac) {
      const set = reuploadControllers.get(f.key);
      if (set) { set.delete(ac); if (!set.size) reuploadControllers.delete(f.key); }
    }
  }
  if (ac?.signal.aborted) return;
  if (r && r.ok && r.file) outPatchFileIn(box, f.key, { state: "ready", id: r.file.id, name: r.file.name, size: r.file.size, mime: r.file.mime, url: r.file.url, loaded: r.file.size || f.size, total: r.file.size || f.size }, n);
  else outPatchFileIn(box, f.key, { state: "failed", error: hf("failed", f.name, "") }, n);
}
/**
 * One sending bubble out: its files up (each with its bar), then — after every earlier send of the room — the post, with
 * its key, as a retry of it must. Not tied to the page: the room may be left meanwhile (the post goes straight to the
 * Hub, and its outcome stays in the outbox for when the room is opened again).
 */
async function deliverOut(box, client, roomId, clientId, ticket) {
  const g = ticket.gen;
  try {
    let e = box.take(clientId);
    if (!e || !box.current(g)) return;
    box.patch(clientId, (x) => ({ ...x, outgoing: { state: "sending" } }));
    // A bound send (posted once already) is its snapshot: the same post again, whatever its files show since.
    if (!e.bound) for (const f of e.files) if (f.state === "failed" || f.state === "waiting") void reuploadOut(box, client, roomId, f);
    let seen = "", movedAt = Date.now();
    for (;;) {
      if (e.bound) break;
      e = box.take(clientId);
      if (!e || !box.current(g)) return;
      const now = e.files.map((f) => `${f.key}:${f.state}:${f.loaded || 0}`).join("|");
      if (now !== seen) { seen = now; movedAt = Date.now(); }
      else if (Date.now() - movedAt > hubOutboxTiming.stallMs) {
        // An upload with no progress: abort its in-flight request(s) before marking failed so superseded attempts stop.
        for (const f of e.files) if (f.state !== "done") abortFileUploads(f.key);
        const why = t("chat.uploadNoConnection");                // the Fleet chat's own words for a cut-off upload
        box.patch(clientId, (x) => ({ ...x, files: x.files.map((f) => (f.state === "done" ? f : { ...f, state: "failed", error: hf("failed", f.name, why), attempt: (f.attempt || 0) + 1 })) }));
        continue;
      }
      const bad = e.files.find((f) => f.state === "failed");
      if (bad) {
        for (const f of e.files) if (f.state !== "done") abortFileUploads(f.key);
        box.patch(clientId, (x) => ({ ...x, files: x.files.map((f) => (f.state === "uploading" ? { ...f, state: "waiting", loaded: 0 } : f)), outgoing: { state: "failed", error: bad.error || hf("failed", bad.name, "") } }));
        return;
      }
      if (!e.files.some((f) => f.state !== "done")) break;
      await new Promise((res) => setTimeout(res, 150));
    }
    await ticket.before;                                    // the room's earlier sends post first
    e = box.take(clientId);
    if (!e || !box.current(g)) return;
    // #5146 review: a key carries exactly the files it was first sent with; other files are another post, with a new key.
    // Prism on #5159: decided here, once, and bound to the bubble with the exact post (its snapshot) — Retry keeps both.
    // The composer's key is reused only where its payload is known to be this one (the key's files as sent, or my stored
    // row with it); unknown (the bounded map let it go, and the room holds no row of it) is a new key: the Hub refuses a
    // known key with another payload, which would leave nothing to recover.
    let key = e.key, post = e.post;
    if (!e.bound) {
      const ids = e.files.map((f) => f.id), sig = fileSig(ids), me = box.store?.detail()?.me?.id || "";
      const row = me ? box.store?.raw().find((m) => mineWithKey(m, key, me)) : null;
      // Prism on #5159: a Put back carries its key's own files (`keyFiles`), so an unchanged resend keeps the key even
      // when the bounded map let it go and the room shows no row of it yet.
      const proven = key === clientId || (keyFilesSent.has(key) ? fileSig(keyFilesSent.get(key).split(",").filter(Boolean)) === sig
        : typeof e.keyFiles === "string" ? e.keyFiles === sig : row ? fileSig(row.files) === sig : false);
      if (!proven) key = freshPostKey();
      noteKeyFiles(key, ids.join(","));
      post = { text: e.text, mentions: e.ask.mentions, ...(e.ask.replyTo ? { replyTo: e.ask.replyTo } : {}), ...(ids.length ? { files: ids } : {}) };
      box.patch(clientId, (x) => ({ ...x, key, post, bound: true }));
    }
    const body = { ...post, idempotencyKey: key };
    // Prism on #5159: the last word before the wire — this session's generation and this bound bubble, checked here and
    // the post dispatched at once (nothing between them can hand it another session's credentials).
    if (!box.current(g) || box.take(clientId)?.bound !== true) return;
    let r, timer = null, sending;
    try { sending = Promise.resolve(client.sendRoomMessage(roomId, body)).catch(() => ({ ok: false, status: 0, code: "unreachable" })); }
    catch { sending = Promise.resolve({ ok: false, status: 0, code: "unreachable" }); }
    try {
      r = await Promise.race([sending, new Promise((res) => { timer = setTimeout(() => res({ ok: false, status: 0, code: "unreachable", timedOut: true }), hubOutboxTiming.postMs); })]);
    } finally { if (timer) clearTimeout(timer); }
    // Prism on #5159: past its deadline the post is still out — its answer, when it comes, still settles this send (the
    // same bound post, in this session): a success is drawn in the room open then and the bubble gives way.
    if (r?.timedOut) void sending.then((late) => {
      if (!late?.ok || !box.current(g)) return;
      const x = box.take(clientId);
      if (!x || !x.bound || x.key !== key) return;
      box.store?.acceptSent(late);
      box.retire(clientId);
    });
    if (!box.current(g)) return;
    // Prism on #5159: the answer goes to the room's store open now — the room may have been left and opened again while
    // the post was out, and its new store may have read the room before the Hub stored it (no stream event comes after).
    if (r?.ok) box.store?.acceptSent(r);
    // Stored after all (my own row with its key came back on the stream though the answer was lost): sent. With the room
    // left, the room read when it is opened again settles it the same way (createRoomStore's changed).
    const st0 = box.store, me = st0?.detail()?.me?.id || "";
    const stored = !r?.ok && !!st0?.raw().some((m) => mineWithKey(m, key, me) && rowIsPost(m, post));
    if (!box.take(clientId)) return;                        // deleted meanwhile
    if (r?.ok || stored) { box.retire(clientId); return; }
    box.patch(clientId, (x) => ({ ...x, key, outgoing: { state: "failed", refusal: { ok: false, status: r?.status, code: r?.code, error: r?.error } } }));
  } finally { void ticket.before.then(ticket.done); }
}
export function HubRoomPage({ pane = null, openWindow = null, roomId, draftKey = "", listed = null, Thread, client, meId = "", scope = "", rooms = [], openRoom = () => {}, openDirect = null, goList = () => {}, onLeft = () => {}, onMe = () => {}, pinsOn = false, onRead = () => {},
  view = "chat", onView = () => {}, officeHref = (v) => v, takeInitialSeed = null }) {
  // M-4169 (Prism on #4841): another sign-in on this page is another store — a read in flight for the last one lands nowhere.
  // M-4396: the composer's words for a refusal and its put-back, through a ref it fills (an older composer a tab kept has
  // neither: the code itself, and the words straight into the box).
  const bubbleRef = useRef(null);
  const refusalOf = (r) => bubbleRef.current?.refusal?.(r) || (r && (r.error || r.code)) || "failed";
  // M-4396 (Prism on #5159): this signed-in room's sends, kept beyond this page (hubOutbox above).
  const storeKey = scope ? `room\n${scope}\n${roomId}` : "";
  const outbox = useMemo(() => hubOutbox(draftKey || `${scope}\u0000${roomId}`), [roomId, scope, draftKey]);
  const acquired = useMemo(() => acquireHubRoomStore(storeKey, roomId, { client, meId, pinsOn, outbox, scope, describeOut: (r) => refusalOf(r),
    initialSeed: typeof takeInitialSeed === "function" ? takeInitialSeed() : null }), [roomId, scope, client]);
  const store = acquired.store;
  useEffect(() => { outbox.store = store; return () => { if (outbox.store === store) outbox.store = null; }; }, [outbox, store]);
  const [pinsOpen, setPinsOpen] = useState(false);
  useEffect(() => () => releaseHubRoomStore(acquired.key, store), [acquired.key, store]);
  const [, tick] = useState(0);
  // The first read may land before this subscribes: read once more on subscribing.
  useEffect(() => {
    const bump = () => tick((n) => n + 1);
    const off = store.subscribe(bump);
    const offP = store.subscribePresence?.(bump) ?? (() => {});
    bump();
    return () => { off(); offP(); };
  }, [store]);
  const [reply, setReplyState] = useState(() => keptRoomReply(storeKey)), [rail, setRailState] = useState(roomRailOpen), [sheet, setSheet] = useState(false), [aboutOpen, setAboutOpen] = useState(false);
  const setReply = (next) => { setKeptRoomReply(storeKey, next); setReplyState(next); };
  useEffect(() => { setReplyState(keptRoomReply(storeKey)); }, [storeKey]);
  const setRail = (open) => { setRailState(open); setRoomRailPref(open); };
  // M-3125: the room's pending files, as in a 1:1 chat (hub-attachments.js): Attach left of the box, chips inside it.
  // The ref moves with every set, not on the next render: uploadChosen reads it between its own sets (as panel-hub.js does).
  const { fileDraft: filesRef, setFiles } = outbox;
  const [files, setFilesState] = useState(filesRef.current), alive = useRef(true), [fileMsg, setFileMsg] = useState("");
  const collapse = pane?.collapse;
  useLayoutEffect(() => {
    alive.current = true;
    filesRef.listener = setFilesState;
    setFilesState(filesRef.current);
    setFileMsg("");
    return () => {
      alive.current = false;
      if (filesRef.listener !== setFilesState) return;
      filesRef.listener = null;
      // M-4523 (M-4431 item 5): the files stay with the room's draft when it is left (a session boundary drops them).
    };
  }, [filesRef, collapse, roomId]);
  const wide = useRailWide() && !pane?.split;
  const input = useRef(null), threadRef = useRef(null), insert = useRef(null), editDraft = useRef(null), imeRef = useRef(null);
  const Panel = useMembersPanel();
  // M-3591: the room's side panel for its HTML pages — the one-to-one chat's (panel-hub.js HubRoomView): the previews set
  // up for this page, the panel's "Reply about this page" / Point at it lines into this room's box. Leaving the room
  // closes it (PreviewPanel closes on unmount; the page is keyed by the room).
  const split = useRef(null), panelKey = roomPanelKey(roomId);
  const [panelOpen, setPanelOpen] = useState(() => panelOpenFor(panelKey));
  useEffect(() => { bootHubPreview(); }, []);
  useEffect(() => {
    setPanelOpen(panelOpenFor(panelKey));
    const off = panelStore.subscribe(() => setPanelOpen(panelOpenFor(panelKey)));
    const release = bindRoomFeedback({
      panelKey,
      sharePage: roomPreviewSharing(client, roomId, listed?.kind === "direct" ? "direct" : "group", client.previewSharesOffered?.()),
      findMsg: (key) => store.messages().find((x) => msgKey(x) === key) || null,
      addLine: (line) => editDraft.current?.((d) => draftWithLine(d, line)),
      focus: () => {
        const el = input.current; if (!el) return;
        el.focus();
        setTimeout(() => { try { const n = el.value.length; el.setSelectionRange(n, n); } catch { /* not a text field */ } }, 0);
      },
    });
    return () => { off(); release(); };
  }, [store]);
  // M-4399: Withdraw my open question (the composer's Send turns into it; Esc too). One at a time; a refusal or a failure
  // says which (refused: answered meanwhile, or not mine; failed: the Hub did not answer — try again).
  const [withdrawing, setWithdrawing] = useState(false);
  // M-4522: `which` — the question the press was about (the status line's, a message's menu); none: my newest open one.
  // Neon Review #5297: the message menu keeps the handler it was installed with (first render), so the in-flight guard is a
  // ref (a second press, from any control, while one withdraw is out does nothing) and the menu calls the latest handler.
  const withdrawInFlight = useRef(false), withdrawRef = useRef(null);
  const withdrawQuestion = async (which) => {
    const id = which || store.myOpenQuestion?.();
    if (!id || withdrawInFlight.current) return;
    // M-5127 (Lumen): withdrawing a question someone else asked asks first, as Delete does; my own stays one press.
    // A question relayed for me is mine (the Hub counts me its author): no confirm, as for any question I asked.
    const q = store.rawMessage?.(id), relayedForMe = q?.author?.kind === "person" && !!q.author.via && q.author.id === (store.detail()?.me?.id || meId);
    if ((store.othersWithdrawable?.() || []).includes(id) && !relayedForMe
      && !await confirmDialog({ title: hroom("withdrawConfirmTitle"), message: hroom("withdrawConfirmBody"),
        confirmLabel: hroom("withdrawConfirmButton"), cancelLabel: hroom("cancel"), danger: true })) return;
    withdrawInFlight.current = true; setWithdrawing(true);
    const r = await store.withdraw(id).catch(() => null);
    withdrawInFlight.current = false;
    if (alive.current) setWithdrawing(false);
    if (r?.ok || r?.code === "closed") return;
    const refused = [403, 404, 409].includes(Number(r?.status)) || ["not-open", "denied", "not-found"].includes(r?.code);
    toast(t(refused ? "hubWithdraw.refused" : "hubWithdraw.failed"), false);
  };
  withdrawRef.current = withdrawQuestion;
  // dev-claude2's room settings (hub-room-settings.js), opened from the header or the members panel.
  const [settings, setSettings] = useState(null);
  const [ownAgents, setOwnAgents] = useState(null);
  useEffect(() => setOwnAgents(null), [roomId]);
  const openOwnAgents = () => { import("./hub-room-settings.js").then(m => setOwnAgents(() => m.OwnRoomAgents), notifyStaleTab); };
  const openSettings = () => { import("./hub-room-settings.js").then((m) => { if (typeof m.RoomSettings === "function") setSettings(() => m.RoomSettings); }, notifyStaleTab); };
  // Lumen (spec §3, §7): 「離開房間」 for everyone in a group room, through U2's leaveRoom (the last manager is told why not).
  const [leaveError, setLeaveError] = useState("");
  const leave = async () => {
    setLeaveError("");
    const m = await import("./hub-room-settings.js").catch((err) => { notifyStaleTab(err); return null; });
    if (typeof m?.leaveRoom !== "function") return;
    const id = store.detail()?.me?.id || meId;
    if (!id) return;                      // M-4169: not before this visit's own read names me (the menu holds it disabled)
    const r = await m.leaveRoom(client, roomId, id);
    // Carbon on #5287: left — the room's draft, files, and parked store/DOM go with it (nothing can send them now).
    if (r.ok) { setFiles([]); roomComposer.clearHubDraft?.(draftKey); evictHubRoomStore(storeKey || roomId, scope || null); onLeft(); } else setLeaveError(r.text);
  };
  // M-4169 / W2-11: this visit's verified authority, and nothing else; until it answers the list's row names the room and
  // the page holds its frame (`waiting`). Removed from the room, or refused it: none of the read is shown and the box is closed.
  const read = store.detail();
  const ready = typeof store.readyForDisplay === "function" ? store.readyForDisplay() : true;
  const gone = store.removed() || REFUSALS.has(store.error());
  const detail = gone || !ready ? null : read;
  // A read that failed (not a refusal) keeps the frame held, with the retry (Prism on #4841): never an open box unread.
  const waiting = (!read || !ready) && !gone && !store.closed();
  const readFailed = waiting && !!store.readError();
  const closed = gone || store.closed();
  // Carbon on #5287: a room closed to me (archived, removed) can't send its files, and its box hides their chips: they go.
  useEffect(() => { if (closed && filesRef.current.length) setFiles([]); }, [closed]);
  useEffect(() => { if (gone) setReply(null); }, [gone]);
  const room = detail?.room || listed || {}, group = room.kind === "group";
  // M-4052 (Sentinel's M-4048 #6): the owner paused (or froze) this shared agent. The chat stays readable; it says so
  // where a question would go — never "ask your first question" — and the box is back once sharing resumes.
  const sharePaused = !closed && room.kind === "direct" && (room.exposureState === "paused" || room.exposureState === "frozen");
  const pausedNote = room.exposureState === "frozen" ? hc("frozen", String(room.name || "")) : t("hubSharing.pausedChat", String(room.name || ""));
  // M-3533 R1 (design §2.1): the room's office, a tab beside Chat while a manager has it on (and this Hub serves it).
  const officeOn = group && client.roomOfficeV1 === true && detail?.settings?.office?.enabled === true;
  const inOffice = officeOn && view === "office";
  // M-3533 R1: the office card's "@ it" goes back to Chat with the mention in the box, once the box is there again.
  const mentionNext = useRef(null), [officeMore, setOfficeMore] = useState(false);
  // A member as the box mentions it: the room assistant by the composer's own word for it; an agent or a person by name,
  // bound to that member (two agents of one name: this one).
  const insertMention = (m) => {
    if (!m) return;
    if (m.kind === "assistant") insert.current?.(hroom("mentionAssistant"));
    else insert.current?.(`@${m.name}`, m.kind === "agent" ? { name: String(m.name), id: m.id } : null);
  };
  useEffect(() => {
    if (inOffice || !mentionNext.current) return undefined;
    const m = mentionNext.current, h = setTimeout(() => { mentionNext.current = null; insertMention(m); }, 0);
    return () => clearTimeout(h);
  });
  // The page-level rooms notifier learns this person's id for this room from its detail (§12; member
  // ids are per room, so the id is kept under this room's id).
  useEffect(() => { const id = detail && detail.me && detail.me.id; if (id) onMe(roomId, id); }, [detail && detail.me && detail.me.id]);
  // M-3125: Attach only where this page and this room carry files and the room is open; chosen files ride the next send.
  // M-4169: the room's files from this visit's read; while it is out, Attach's place is held (disabled) where the Hub takes files.
  const pageFiles = pageCarriesFiles(client, store), takesFiles = pageFiles && roomTakesFiles(detail?.room) && !closed;
  // M-4396: my message is drawn at once as the Fleet chat's sending bubble (chat-thread.js outgoingHtml), its files with
  // their upload bars; a failed one offers Retry (the same post key: never stored twice), Put back and Delete.
  const outTake = (clientId) => outbox.take(clientId);
  const outFile = (f) => {
    const preview = !f.url && f.file && HUB_PICTURE.test(String(f.file.type || "")) && globalThis.URL?.createObjectURL ? globalThis.URL.createObjectURL(f.file) : undefined;
    const x = { key: f.key, name: f.name, size: f.size || 0, mime: f.mime, file: f.file, id: f.id || null, hubUrl: f.url, preview, loaded: f.loaded || 0,
      total: f.total || f.size || 0, state: f.state === "ready" ? "done" : f.state === "failed" ? "failed" : "uploading", ...(f.text ? { text: f.text } : {}) };
    return { ...x, url: outImage(x) };
  };
  const outPatchFile = (key, fields) => outPatchFileIn(outbox, key, fields, 0);   // the composer's own upload (attempt 0)
  const inBox = (key) => filesRef.current.some((f) => f.key === key);
  // A chip sent while it uploads goes on in its bubble: uploadChosen asks where it is now.
  const epoch = outboxEpoch;
  const follow = {
    alive: () => epoch === outboxEpoch && (alive.current || filesRef.current.length > 0),
    live: (key) => inBox(key) || outbox.list().some((e) => e.files.some((f) => f.key === key)),
    patch: (key, fields) => { if (inBox(key)) setFiles(filesRef.current.map((f) => (f.key === key ? { ...f, ...fields } : f))); else outPatchFile(key, fields); },
    failed: (key, text) => {
      const failure = { state: "failed", error: text };
      if (!inBox(key)) return outPatchFile(key, failure);
      if (alive.current) return false;
      // The original pane cannot display a refusal after collapse. Keep it on
      // the chip with the File and any pasted text, even across another mount.
      follow.patch(key, failure);
      return true;
    },
  };
  const deliver = (clientId) => void deliverOut(outbox, client, roomId, clientId, outbox.queue());
  const retryOut = (clientId) => { const e = outTake(clientId); if (e?.outgoing.state === "failed") deliver(clientId); };
  // M-4523 (M-4431 item 7): Delete is said — 「已刪除」 with 「復原」, which puts the bubble back where it was (its files and
  // key with it) while the toast stands; its local picture previews are freed only after that.
  const deleteOut = (clientId) => {
    const e = outTake(clientId); if (e?.outgoing.state !== "failed") return;
    const at = outbox.list().indexOf(e);
    outbox.retire(clientId, { keep: true });
    let back = false;
    setTimeout(() => { if (!back) freeOutFiles(e); }, UNDO_MS + 1000);
    toast(t("hubBubbleDelete.deleted"), true, { duration: UNDO_MS, action: { label: t("hubBubbleDelete.undo"), onClick: () => { back = outbox.restore(e, at); if (!back) freeOutFiles(e); } } });
  };
  /** A failed send back in the box: its words before what is typed there now, its mentions, its reply (if none is started), its files. */
  const putBackOut = (clientId) => {
    const e = outTake(clientId);
    if (!e || e.outgoing.state !== "failed") return;
    // Prism on #5159: its files must all fit beside what the box holds now — else the bubble stays, and the box says why.
    if (e.files.length > Math.max(0, MAX_FILES - filesRef.current.length)) { setFileMsg(hf("tooMany", MAX_FILES)); return; }
    outbox.retire(clientId);
    const put = { text: e.ask.source, bindings: e.ask.bindings, reply: e.ask.reply,
      retry: { draft: JSON.stringify([e.text, e.ask.mentions, e.ask.replyTo ?? null]), key: e.key, ...(e.bound ? { files: fileSig(e.post?.files) } : {}) } };
    if (!bubbleRef.current?.putBack?.(put) && e.ask.source) putBackText(input.current, e.ask.source);
    if (e.ask.reply && !reply) setReply(e.ask.reply);
    const back = e.files;
    const ready = back.filter((f) => f.state === "done").map((f) => ({ key: f.key, name: f.name, size: f.size, state: "ready", id: f.id, mime: f.mime, url: f.hubUrl, file: f.file, ...(f.text ? { text: f.text } : {}) }));
    if (ready.length) setFiles([...filesRef.current, ...ready]);
    const again = back.filter((f) => f.state !== "done" && f.file).map((f) => f.file);
    if (again.length) void uploadChosen(client, room.id || roomId, again, { current: () => filesRef.current, set: setFiles, ...follow });
    setTimeout(() => input.current?.focus(), 0);
  };
  /** M-4524: cancel an uploading bubble — abort its in-flight upload(s) and drop the bubble before posting. */
  const cancelOut = (clientId) => {
    const e = outTake(clientId);
    if (!e || e.bound || (e.outgoing.state !== "queued" && e.outgoing.state !== "sending")) return;
    if (!e.files.some((f) => f.state !== "done")) return;
    for (const f of e.files) abortFileUploads(f.key);
    outbox.retire(clientId);
  };
  // The thread keeps its options from its first render: its buttons reach this render's handlers through here.
  const retryRef = useRef(null);
  retryRef.current = { retry: retryOut, putBack: putBackOut, remove: deleteOut, cancel: cancelOut };
  // M-3311: `left` (what still fits) and `notice` serve a paste and a drop as the Fleet chat's (hub-attachments.js pasteToAttach).
  const attach = takesFiles ? { title: hf("attach"), left: () => MAX_FILES - filesRef.current.length, notice: (text) => { if (alive.current) toast(text); },
    onFiles: async (list) => {
      setFileMsg("");
      const refused = await uploadChosen(client, room.id || roomId, list, { current: () => filesRef.current, set: setFiles, ...follow });
      if (alive.current && refused.length) setFileMsg(refused.join(" "));
      return refused;
    } } : waiting && pageFiles ? { title: hf("attach"), disabled: true, onFiles: () => [] } : null;
  // M-3311 (1): a file dragged onto the conversation is attached, as in the Fleet chat.
  const mainRef = useRef(null);
  useFileDrop(mainRef, inOffice || !takesFiles ? null : attach);
  // M-3311 (3): a long paste's chip — 「改為文字」 puts its text back into the box (the Fleet chat's), and the chip goes.
  const asText = (key) => { const f = filesRef.current.find((x) => x.key === key); if (!f) return; setFiles(filesRef.current.filter((x) => x.key !== key)); putBackText(input.current, f.text); input.current?.focus(); };
  const fileNotice = [fileMsg, ...files.map(f => f.error)].filter(Boolean).join(" ");
  const pending = files.length || fileNotice ? html`<${PendingFiles} files=${files} onAsText=${asText} onRemove=${(key) => { hubAttachments.abortUpload?.(key); setFiles(filesRef.current.filter((f) => f.key !== key)); }}
    formatSize=${(n) => (globalThis.AgendChatRender?.formatSize ? globalThis.AgendChatRender.formatSize(n) : `${n} B`)} />${fileNotice ? html`<p class="note" role="alert">${fileNotice}</p>` : null}` : null;
  // The composer sends through the store; this one adds the ready files, waits for uploads, and clears only what was sent.
  const annotateRef = useRef(null);
  annotateRef.current = (img) => {
    if (!takesFiles || typeof File !== "function") return null;
    const key = img?.closest?.(".msg[data-key]")?.getAttribute("data-key") || "";
    const message = store.messages().find((x) => `${x.boot}-${x.id}` === key) || null;
    // M-5830: a toast, above the viewer. The composer's own line is behind it: a 「標註」 that couldn't load looked dead.
    return { notice: (text) => { if (alive.current) toast(text, false); }, targets: [{ key: "self", label: t("hubRoomAnnotate.quote"), quote: (file, live = () => true) => {
      if (!live() || !alive.current || store.closed()) return false;
      void uploadChosen(client, room.id || roomId, [file], { current: () => filesRef.current, set: setFiles, ...follow })
        .then((refused) => { if (alive.current && refused.length) setFileMsg(refused.join(" ")); });
      if (message) setReply(message);
      setTimeout(() => input.current?.focus(), 0);
      return true;
    } }] };
  };
  // M-4027: the files a key was sent with. A retry's key comes from the composer, which sees only the words: when the files
  // differ from that key's try, it is a different post and takes a new key. #5146 review: kept by key for the page's life
  // (keyFilesSent), so a draft brought back to a room opened again — with its key — still knows what that key carried.
  const sendStore = useMemo(() => ({ ...store, send: async (text, opts = {}) => {
    // M-4396: drawn at once as my sending bubble, with the box's files (still uploading or ready) — the box empties now and
    // the bubble owns the send from here: its bars, its post when the files are up, and Retry / Put back / Delete.
    const chips = filesRef.current;
    // Prism on #5159: the bubble's own identity, apart from its post key — the composer's key (a retry's) is only a
    // candidate until deliverOut binds the post (its files may have changed since that key was used).
    const clientId = freshPostKey(), key = typeof opts.idempotencyKey === "string" && opts.idempotencyKey ? opts.idempotencyKey : clientId;
    const r0 = opts.reply || null;
    const e = { boot: "out", id: clientId, role: "user", mine: true, pending: true, sender: hc("you"), text, clientId, key, bound: false,
      ...(typeof opts.retryFiles === "string" && key === opts.idempotencyKey ? { keyFiles: opts.retryFiles } : {}),
      ts: new Date().toISOString(), ...(r0 ? { replyTo: { boot: r0.boot, id: r0.id, sender: r0.sender, text: r0.text } } : {}),
      files: chips.map(outFile), outgoing: { state: "sending" },
      ask: { mentions: opts.mentions || [], replyTo: opts.replyTo, bindings: (opts.bindings || []).map((b) => ({ ...b })), reply: r0, source: typeof opts.source === "string" ? opts.source : text,
        draftKey: typeof opts.draftKey === "string" ? opts.draftKey : draftKey, since: opts.since, epoch: opts.epoch } };
    // Prism on #5159: acknowledged (the composer clears) only once the outbox has taken it.
    if (!outbox.add(e)) return { ok: false, status: 0, code: "unavailable", sentKey: key };
    if (chips.length) setFiles([]);
    setFileMsg("");
    deliver(clientId);
    return { ok: true, sentKey: key };
  } }), [store]);
  // The Hub assistant's one-to-one is named by its flag, in this viewer's words (its stored name is a fallback).
  const title = room.assistant ? hroom("hubAssistant") : String(room.name || "");
  const hasAssistant = (detail?.members || []).some((m) => m.kind === "assistant");
  // M-3127 C: a search hit opens the room at its message — loaded back to it, scrolled to and flashed (the thread's reveal),
  // then the address loses `m` (a reload does not jump again). Read each render: a hit in the room already open jumps too.
  const jump = pane?.secondary ? null : jumpParam();
  useEffect(() => {
    if (!jump) return undefined;
    let live = true;
    void (async () => {
      if (!store.loaded()) await new Promise((done) => { const off = store.subscribe(() => { if (store.loaded() || store.error()) { off(); done(); } }); });
      const key = live ? await store.find(jump) : null;
      if (!live) return;
      if (key) setTimeout(() => threadRef.current?.reveal(key), 60); else toast(hroom("jumpMissing"), false);
      try { const u = new URL(location.href); u.searchParams.delete("m"); history.replaceState(history.state, "", `${u.pathname}${u.search}${u.hash}`); } catch { /* the address stays */ }
    })();
    return () => { live = false; };
  }, [store, jump]);
  // Read when shown: the latest message once loaded, again whenever the room's newest row changes while the page is visible,
  // and when a hidden page is shown again. M-3260: not only when the count changes — an agent's answer is its waiting row,
  // answered in place and moved to the room's newest sequence (a message.updated, the same count), so with the count alone
  // the room stayed unread (its list badge 1) while the answer was on screen. A hidden tab marks nothing: it stays unread.
  const last = store.raw().at(-1);
  // S-679: a question of mine that ended with no answer is unread too, and stays where it was asked: seen here, it is read.
  const meHere = detail?.me?.id, missed = meHere ? store.raw().filter((m) => m.stage === "not-answered" && m.askedBy === meHere).length : 0;
  const newest = `${last ? `${last.id}|${last.sequence ?? ""}|${last.stage ?? ""}` : ""}|${missed}`;
  // A floating conversation may cover the newest message behind it. Catch-up
  // completions must consult the current placement too.
  const behindFloat = useRef(false);
  behindFloat.current = !!pane?.behindFloat;
  const shown = () => !behindFloat.current && (typeof document === "undefined" || !document.hidden);
  // M-4116: once the Hub has it, the list's badge goes at once, not when the stream or the list's next read says so.
  // `onRead(roomId)` is called as the read is sent and answers what to call when the Hub confirms it (panel-hub.js beginRoomRead).
  const markRead = () => { const done = onRead(roomId); return store.markRead().then((r) => { if (r?.ok && typeof done === "function") done(); }, () => {}); };
  useEffect(() => { if (store.loaded() && ready && shown()) void markRead(); }, [store.loaded(), ready, newest, pane?.behindFloat]);
  useEffect(() => {
    if (typeof document === "undefined") return undefined;
    // M-4023 / W2-13: back in the foreground, settle for WAKE_SETTLE_MS (250 ms) with any concurrent focus / EventSource
    // reconnect. If the server proves continuity (`complete === true`), skip catch-up and mark read; if a reconnect already
    // triggered catch-up in this same settle flush, join it (`coalesce: true`) instead of issuing a second read.
    let cancelWake = null;
    const onVisible = () => {
      if (!store.loaded() || document.hidden) return;
      cancelWake?.(); cancelWake = null;
      const run = (info) => {
        cancelWake = null;
        if (!alive.current || document.hidden || !store.loaded()) return;
        if (info?.complete === true) { if (shown()) void markRead(); return; }
        void store.catchUp({ coalesce: info?.reconnected === true }).then(() => { if (alive.current && shown()) void markRead(); });
      };
      if (typeof client?.scheduleWake === "function") cancelWake = client.scheduleWake(run);
      else run({ complete: false, reconnected: false });
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => { cancelWake?.(); cancelWake = null; document.removeEventListener("visibilitychange", onVisible); };
  }, [store, client]);
  // The room's own mention labels, accented in every bubble as 「@Notes」 is (Lumen): @所有 Agent, the assistant, each member —
  // memoized per (members, lang) in deterministic order so chat-thread.js gets a stable array reference (M-4849 W2-10).
  const labelsCacheRef = useRef({ members: null, lang: null, value: [] });
  const labels = () => {
    const members = store.detail()?.members || null, curLang = lang(), c = labelsCacheRef.current;
    if (c.members === members && c.lang === curLang) return c.value;
    const seen = new Set(), out = [];
    for (const raw of [hroom("mentionAll"), hroom("mentionAssistant"), ...(members || []).filter((m) => m && m.kind !== "assistant").map((m) => `@${m.name}`)]) {
      if (typeof raw === "string" && raw.length > 1 && !seen.has(raw)) { seen.add(raw); out.push(raw); }
    }
    out.sort((a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0));
    c.members = members; c.lang = curLang; c.value = out;
    return out;
  };
  const deleteLabel = (x) => {
    const room = store.detail()?.room;
    if (room?.kind === "direct" && !room.assistant) return hroom("deleteQuestion");
    if (x.canDeleteAsOwner && x.isAnswer) return hroom("deleteAnswer");
    if (!x.mine && !x.canDeleteAsOwner) return hroom("removeMessage");
    return hroom("deleteMessage");
  };
  const extra = {
    // M-3951: a message still being sent (no Hub id yet) cannot be replied to, reacted to or pinned.
    isUser: (x) => x.mine === true, canReply: (x) => !store.closed() && !x?.pending,
    // M-3565: an agent's name opens its member card (its "@ it here", "Chat with it one-to-one"); its source in the card.
    senderBadge: (el, msg) => mountSourceAuthor(el, msg, (id) => focusMember(id)),
    mentionLabels: labels,
    statusCard: membershipCard,
    // A line's one action: 「展開其餘 N 則」, or 「請房間助理整理」 (spec §10: the same as sending 「@房間助理 整理上面的回答」).
    statusAction: (arg) => {
      if (String(arg).startsWith("together:")) {
        void store.find(arg.slice("together:".length)).then(key => {
          if (key) setTimeout(() => threadRef.current?.reveal(key), 60);
          else toast(hroom("jumpMissing"), false);
        });
      } else if (String(arg).startsWith("summarise:")) { if (!store.closed()) void store.send(hroom("summarisePrompt"), { mentions: ["assistant"] }); } else store.expand(arg); },
    startReply: (x) => { if (x?.pending) return; setReply(x); setTimeout(() => input.current?.focus(), 0); },
    // M-4396: a failed send's own buttons (the shared bubble's Retry, Put back and Delete).
    retryOutgoing: (clientId) => retryRef.current.retry(clientId), putBackOutgoing: (clientId) => retryRef.current.putBack(clientId),
    deleteOutgoing: (clientId) => retryRef.current.remove(clientId), cancelOutgoing: (clientId) => retryRef.current.cancel(clientId),
    findQuoted: (key) => store.findQuoted(key),
    // M-4522: 「撤回這個問題」 in a waiting question's own menu — that question, not the newest (read when the menu opens).
    withdraw: (x) => { void withdrawRef.current?.(x.roomMessage); },
    canWithdraw: (x) => !!x?.roomMessage && !x.pending && ((!!x.mine && (store.openQuestions?.() || []).includes(x.roomMessage))
      || (store.othersWithdrawable?.() || []).includes(x.roomMessage)),
    withdrawLabel: () => t("hubWithdraw.menu"),   // in the language of the moment the menu opens
    // M-3127: people's reactions — a group room's messages (not a room line), while the room is open to me. Read when the
    // thread draws: these options are kept from the first render, before the room's kind is known.
    react: (x, emoji, on) => { void store.react(x.roomMessage, emoji, on).then((r) => { if (!r?.ok && r?.code !== "closed") toast(hroom("reactFailed"), false); }); },
    canReact: (x) => store.detail()?.room?.kind === "group" && !store.closed() && !x?.pending,
    reactText: (k) => (k === "add" ? hroom("reactAdd") : k === "pick" ? hroom("reactPick") : ""),
    reactLabel: hroom("reactAdd"),   // the message menu's React (web-claude's HubThread, M-3117 PR 2: phones)
    // M-3125 PR3: a room picture opens full size in the page; 「標註」 then quotes the marked-up copy here — it joins this
    // composer's files (uploaded like any chosen file) and the reply quotes the message it came from. Read at click time
    // (the thread keeps its options from its first render).
    openImage: (links, img) => openLightbox(links, img, annotateRef.current(img)),
    // M-3311 (2): 「引用」 on a selected passage goes into this room's box (read at selection time).
    quote: { field: () => input.current, can: () => !store.closed() },
    // M-3311 (3): the Fleet chat's Copy link — a room message's address (opening it shows that message).
    linkOf: roomLinkOf(roomId),
    // M-3340: the Fleet chat's Pin / Unpin — mine only (read when the menu opens: the pins arrive after the first render).
    pin: (x) => { void togglePin(x.roomMessage); },
    pinned: (x) => store.isPinned(x.roomMessage),
    canPin: (x) => store.pinsOffered() && !!x.roomMessage && !x.pending && x.role !== "status",
    canDelete: (x) => {
      const detail = store.detail();
      return detail?.room?.canDeleteOwn === true && typeof client.deleteRoomMessage === "function" && !!x.roomMessage && !x.pending
        && (x.mine && x.role === "user" || !!x.deleteQuestionId || x.canDeleteAsOwner === true
          || (detail.room.kind === "group" && detail.me?.role === "manager" && x.canModerate === true));
    },
    deleteLabel,
    deleteMessage: async (x) => {
      const label = deleteLabel(x);
      if (!await confirmDialog({ title: label, message: hroom("deleteConfirm"), confirmLabel: label, danger: true })) return;
      const result = await store.deleteMessage(x.deleteQuestionId || x.roomMessage);
      if (!result?.ok) toast(hroom("deleteFailed"), false);
    },
  };
  // M-3340: pin or unpin a message for me; said in a toast either way (as the Fleet chat says it).
  async function togglePin(messageId) {
    const on = !store.isPinned(messageId), r = await store.setPin(messageId, on);
    if (r?.ok) toast(t(on ? "chat.pinned" : "chat.unpinned"));
    else toast(r?.code === "pins-full" ? hroom("pinsFull", String(ROOM_PINS_MAX)) : t("chat.pinFailed"), false);
  }
  const pinCount = store.pinsOffered() ? store.pins().length : 0;
  // M-3340: a pin's message in the room — loaded back to it, scrolled to and flashed (the search hit's way); gone: said.
  async function showPin(pin) {
    setPinsOpen(false);
    const key = await store.find(pin.messageId);
    if (key) setTimeout(() => threadRef.current?.reveal(key), 60); else toast(hroom("jumpMissing"), false);
  }
  // M-3311 (3): the header's menu — a group room's Room settings and Leave, and on a desk the Fleet chat's 「全寬」 for any room.
  const [fullWidth, setFullWidth] = useState(hubChatWide);
  const textSize = useStore(textSizeStore), notify = useStore(notifyStore), install = useStore(installStore), narrow = useNarrowScreen();
  const [muteBusy,setMuteBusy]=useState(false);
  const [withdrawAllBusy, setWithdrawAllBusy] = useState(false);
  async function toggleDirectMute(){
    if(muteBusy)return;setMuteBusy(true);
    try{const muted=!room.directMessagesMuted,r=await client.updateRoom(roomId,{directMessagesMuted:muted});
      if(r.ok){await store.refresh();toast(t(`hubDirectPosts.${muted?"muted":"unmuted"}`,title));}else toast(t("hubDirectPosts.failed"),false);
    }finally{setMuteBusy(false);}
  }
  const waitingIds = useMemo(() => {
    const localSet = new Set([...(store.openQuestions?.() || []), ...(store.othersWithdrawable?.() || [])].filter((id) => typeof id === "string" && id && !id.startsWith("local:")));
    const ids = new Set();
    if (Array.isArray(detail?.room?.waitingQuestionIds)) {
      for (const id of detail.room.waitingQuestionIds) {
        if (typeof id !== "string" || !id || id.startsWith("local:")) continue;
        // If this question is already loaded locally and settled, drop it immediately instead of waiting for readDetail().
        if (store.rawMessage?.(id) && !localSet.has(id)) continue;
        ids.add(id);
      }
    }
    for (const id of localSet) ids.add(id);
    return [...ids];
  }, [detail?.room?.waitingQuestionIds, store.openQuestions?.(), store.othersWithdrawable?.()]);
  const waitingCount = waitingIds.length;
  const withdrawAllWaiting = async () => {
    const snapshotIds = [...waitingIds];
    if (withdrawAllBusy || !snapshotIds.length || typeof store.withdrawAll !== "function") return;
    const message = snapshotIds.length === 1 ? t("hubWithdrawAll.confirmOne") : t("hubWithdrawAll.confirmMany", String(snapshotIds.length));
    if (!await confirmDialog({ title: t("hubWithdrawAll.confirmTitle"), message,
      confirmLabel: t("hubWithdrawAll.confirmBtn"), cancelLabel: hroom("cancel"), danger: true })) return;
    setWithdrawAllBusy(true);
    const r = await store.withdrawAll(snapshotIds).catch(() => null);
    if (alive.current) setWithdrawAllBusy(false);
    if (r?.ok) {
      const n = Number(r.questions);
      if (n > 0) toast(n === 1 ? t("hubWithdrawAll.doneOne") : t("hubWithdrawAll.doneMany", String(n)));
      else toast(t("hubWithdrawAll.none"), false);
      return;
    }
    if (r?.code === "not-open" || r?.status === 409) { toast(t("hubWithdrawAll.none"), false); return; }
    toast(t("hubWithdrawAll.failed"), false);
  };
  const menuItems = [
    !group&&room.kind==="direct"&&room.state==="active"&&typeof room.directMessagesMuted==="boolean"?{key:"directMute",checkbox:true,checked:room.directMessagesMuted,disabled:muteBusy,label:t("hubDirectPosts.mute"),onSelect:()=>{void toggleDirectMute();}}:null,
    // M-3533 R1: a phone has no tab row — Office is the first item of ⋯ (in the office, its back returns to the chat).
    narrow && officeOn && !inOffice ? { key: "office", label: hroom("tabOffice"), icon: "org", onSelect: () => onView("office") } : null,
    // In the office a phone's options (hide paused, bedtime, dialogue, key, fit, fill) are one sheet, not rows over the scene.
    narrow && inOffice ? { key: "officeMore", label: hroom("officeOptions"), icon: "settings", onSelect: () => setOfficeMore(true) } : null,
    group && detail?.me?.role === "member" && detail?.settings?.membersCanAddOwnAgents === true && room.archived !== true && typeof client.roomOwnAgentCandidates === "function" ? { key: "ownAgents", label: roomSettingsText("addOwnAgents"), icon: "plus", onSelect: openOwnAgents } : null,
    group && detail?.me?.role === "manager" ? { key: "settings", label: hroom("roomSettings"), icon: "settings", onSelect: openSettings } : null,
    group && detail?.me ? { key: "leave", label: hroom("leaveRoom"), icon: "close", disabled: !read?.me?.id, onSelect: () => { void leave(); } } : null,
    // M-4523 (M-4431 item 13): always where pins are offered — the header's 📌 shows only with a pin, so with none the list
    // (and its 「只有你看得到你的釘選。」) is still reached here.
    store.pinsOffered() ? { key: "pins", label: pinCount ? `${t("chat.pinsTitle")} · ${pinCount}` : t("chat.pinsTitle"), icon: "pin", onSelect: () => setPinsOpen(true) } : null,
    // M-4169: while the room's read is out too, so ⋯ is in the header from the first frame (held until the read).
    !narrow && (detail?.me || waiting) ? { key: "fullWidth", checkbox: true, checked: fullWidth, label: t("chat.fullWidth"), onSelect: () => { setHubChatWide(!fullWidth); setFullWidth(!fullWidth); } } : null,
    // M-4398: this room (or one-to-one chat) in its own window, its draft with it — on a desktop (the window itself is given
    // no openWindow, so it offers no further window).
    ...(!narrow && pane ? pane.menu : []),
    !narrow && openWindow && detail?.me ? { key: "window", label: hpo("open"), icon: "external", onSelect: () => openWindow() } : null,
    // M-3311 (4): a phone's header is one row (back, the room, members, ⋯) as the Fleet chat's — its text size and Notify
    // move into ⋯ there (hub-chat.css hides the two buttons at the same width).
    ...(narrow || pane?.compact ? [
      { key: "textSize", label: t("app.textSize", t(`app.textSize_${textSize.size}`)), icon: "type", onSelect: () => setTextSize(TEXT_SIZES[(TEXT_SIZES.indexOf(textSize.size) + 1) % TEXT_SIZES.length]) },
      ...(notifySupport() === "ok" ? [{ key: "notify", checkbox: true, checked: notify.state === "on", disabled: notify.asking, label: hroom("notifyTitle"), onSelect: () => { void setHubNotify(notify.state !== "on"); } }] : []),
      // S-255: Install as an app sits by the bell, so on a phone it moves into ⋯ with it.
      ...(installOffered(install.state) ? [{ key: "install", label: installLabel(), icon: "install", onSelect: () => runInstall(install.state) }] : []),
    ] : []),
    // M-5858 (style guide rule 15): destructive bulk action sits last in ⋯, red, separated by a divider above it.
    group && detail?.me?.role === "manager" && room.archived !== true && typeof client.withdrawAllRoomQuestions === "function" && waitingCount > 0
      ? { key: "withdrawAll", label: t("hubWithdrawAll.menu"), icon: "stop", danger: true, divider: true, disabled: withdrawAllBusy, onSelect: () => { void withdrawAllWaiting(); } } : null,
  ].filter(Boolean);
  // Keep policies and introductions readable. On phones the room counts are available in Members.
  const singleLine = !room.agent?.answerOnly && !room.agent?.intro && !room.assistant;
  const line2 = narrow && inOffice ? hroom("tabOffice") : group ? `${countsLine(room.people, room.agents)}${hasAssistant ? ` · ${hroom("roomAssistant")}` : ""}`
    : room.assistant ? hroom("providedByHub") : room.agent?.answerOnly ? hp("answerOnlyAsker") : String(room.agent?.owner?.name || "");
  // M-5892 (Lumen's audit): a phone's one-to-one header is the name and one line. What the agent is for joins that line,
  // cut where it runs out of room, and the whole title opens the agent's card with the full text.
  const aboutText = !group && !inOffice ? String((room.assistant ? hi("assistant") : room.agent?.intro) || "") : "", about = narrow && !!aboutText;
  const aboutLine = room.agent?.answerOnly ? line2 : [line2, aboutText].filter(Boolean).join(" · ");
  // M-3591: the panel takes the members rail's place while it shows a page (the members button brings the rail back).
  // M-4169: its place is kept while the panel or the room's read is on the way (no frame without it, then with it).
  const showRail = wide && rail && Panel !== false && group && !gone && !(panelOpen && !inOffice);
  // M-4170 (Lumen): a failed read's rail keeps its column, empty — its skeleton would say the members are coming; the retry
  // under the thread says what is wrong.
  // The Fleet chat's working bar (Lumen): 「Notes 正在處理」, or 「2 個 Agent 正在處理」 — the answer row only when it arrives.
  // Who: this room's answers being worked on; the words: workingLine() (#3857), the one place that says it.
  // M-5370: and by each agent's own reported state (activeWorkers): one that stopped is not said to be working.
  const workingOfRoom = (now) => workingLine({ members: activeWorkers(store.workers(), store.detail()?.members, now).map((w) => ({ ...w, presence: "working" })) });
  // M-5370: and, after half an hour, that no answer came. M-5466: for everyone, with why; Withdraw for those who may use it.
  // One whose Fleet says it is working on (Lumen on #5826): the bar still says so, with the time since it was asked.
  const unansweredOfRoom = (now) => {
    const members = store.detail()?.members, late = unansweredQuestion(store.pendingAnswers(), store.pendingAnswers().map((m) => m.answerTo), (id) => store.rawMessage(id),
      activeWorkers(store.workers(), members, now), now);
    return late && { ...late, text: lateText(late, members), mayWithdraw: store.openQuestions().includes(late.question) || store.othersWithdrawable().includes(late.question), working: workingLine({ members: reportedWorking(late.ids, members) })?.text ?? null };
  };
  // M-5893: the question the row offers to withdraw, and whether it is mine; and the agents my draft names. While the row is
  // about someone else's (a manager's view), the box offers none and Esc does nothing: they would mean another question.
  const [rowQuestion, setRowQuestion] = useState(null), [named, setNamed] = useState([]);
  const inRow = !!rowQuestion && (store.openQuestions?.() || []).includes(rowQuestion), rowOfOther = !!rowQuestion && !inRow;
  // The note on @ is for someone who hasn't written here yet: not beside my own messages. An empty room says it in its middle.
  // M-3596: a 1:1 room says what its own question is doing — the Fleet chat's bar: working (with the time since the agent got
  // it), or waiting and why (behind another question, busy, paused, offline, or just sent). The asker's own questions only.
  const statusOf = (now) => room.kind === "direct" && typeof store.pendingAnswers === "function"
    ? directStatus(store.pendingAnswers(), { name: room.agent?.name || room.name, presence: room.agent?.presence, reported: room.agent?.reported === true }, now) : null;
  const status = statusOf(Date.now());
  // M-3565: a message's agent name → its card in the members panel: the panel opened (a phone's sheet), the card open.
  const [focus, setFocus] = useState(null), wideNow = useRef(wide);
  wideNow.current = wide;   // read when pressed: the thread keeps the sender hook from its first render
  const focusMember = (id) => {
    const m = (store.detail()?.members || []).find((x) => x && x.kind === "agent" && x.id === id);
    if (!m) return false;
    // M-3591 (#4407 review): on a desk the rail is where a shown page's panel is — close the page first, as the members
    // button does (read when pressed: the thread keeps this hook from its first render).
    if (wideNow.current) { if (panelOpenFor(panelKey)) closePanel(); setRail(true); } else setSheet(true);
    setFocus({ id, n: Date.now() });
    return true;
  };
  // M-3565: 「和它一對一對話」 (the member card, the office card) — the viewer's own chat with the agent: the one they have,
  // else a new one (openDirect, the page's: as 新對話 starts it). Before, with no chat yet it did nothing.
  const chatWith = (m) => {
    if (typeof openDirect === "function") { setSheet(false); return openDirect(m); }
    const direct = rooms.find((r) => r.kind === "direct" && r.agent?.exposureId === m.id);
    if (direct) openRoom(direct.id);
  };
  const panel = Panel === STALE_MEMBERS_PANEL ? html`<${StaleTabPrompt} />` : Panel && detail ? html`<${Panel} client=${client} roomId=${roomId} detail=${detail} livePresence=${true}
        onMention=${(m) => { setSheet(false); insertMention(m); }}
        onOpenChat=${chatWith} focus=${focus}
        onSettings=${() => { setSheet(false); openSettings(); }} onAddAgents=${() => { setSheet(false); openOwnAgents(); }} />` : null;
  return html`<div class=${`hub-chat hub-room-page${showRail ? " with-rail" : ""}`} data-room=${roomId} data-room-kind=${room.kind} data-width=${fullWidth ? "full" : undefined} ref=${split}>
    <${LightboxHost} owner=${split} />
    ${pinsOpen ? html`<${RoomPinsDialog} pins=${store.pins()} nameOf=${(a) => (isMine(a, detail?.me?.id || meId) ? String(a?.name || "") : authorLine(a, false, !group))} onClose=${() => setPinsOpen(false)} onJump=${(p) => void showPin(p)} onUnpin=${(p) => void togglePin(p.messageId)} />` : null}
    <section class="hub-chat-main" ref=${mainRef}>
      ${takesFiles && !inOffice ? html`<${DropOverlay} />` : null}
      <header ...${pane?.header || {}} class=${`hub-chat-head${room.agent?.answerOnly?" hub-answer-only-head":""}`} data-trust="panel-content">
        ${/* Lumen (spec §2): on a phone the header starts with the Fleet chat's back to the list. */ ""}
        <a class="icon-btn hub-back only-narrow" href=${inOffice ? officeHref("chat") : "/ui/hub"} aria-label=${t("hub.back")} title=${t("hub.back")}
          onClick=${(e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); if (inOffice) onView("chat"); else goList(); }}><${Icon} name="back" /></a>
        ${about ? html`<button type="button" class="hub-chat-title hub-chat-about" aria-haspopup="dialog" onClick=${() => setAboutOpen(true)}><span class="hub-about-name"><strong>${title}</strong><${Icon} name="chevron" size=${14} cls="hub-about-chev" /></span><span class=${`s${room.agent?.answerOnly?" hub-answer-only-note":""}`} title=${aboutLine}>${aboutLine}</span></button>`
        : html`<span class=${`hub-chat-title${singleLine ? " one-line" : ""}`}><strong>${title}</strong><span class=${`s${room.agent?.answerOnly?" hub-answer-only-note":""}`}>${group && narrow && !inOffice ? "" : line2}</span>${room.assistant||room.agent?.intro?html`<span class="s hub-agent-intro-line">${room.assistant?hi("assistant"):room.agent.intro}</span>`:null}</span>`}
        ${officeOn && !narrow ? html`<nav class="inst-switch seg hub-room-tabs" aria-label=${hroom("roomViews", title)}>${["chat", "office"].map((v) => {
          const label = hroom(v === "chat" ? "tabChat" : "tabOffice"), on = (v === "office") === inOffice;
          return html`<a key=${v} class=${`seg-item${on ? " active" : ""}`} href=${officeHref(v)} aria-current=${on ? "page" : undefined} data-label=${label}
            onClick=${(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button > 0) return; e.preventDefault(); onView(v); }}>${label}</a>`; })}</nav>` : null}
        <span class="hub-head-tools"><${RoomPinsButton} count=${pinCount} onOpen=${() => setPinsOpen(true)} /><${TextSizeButton} /><${InstallAppButton} /><${HubNotifyToggle} /></span>
        ${group && Panel !== false ? html`<button type="button" class="icon-btn hub-room-rail-toggle" disabled=${waiting} aria-pressed=${(wide ? showRail : sheet) ? "true" : "false"} title=${hroom("members")} aria-label=${hroom("members")}
          onClick=${() => { if (!wide) { setSheet(true); return; } if (panelOpen && !inOffice) { closePanel(); setRail(true); return; } setRail(!rail); }}><${Icon} name="team" size=${18} /></button>` : null}
        ${menuItems.length ? html`<${Menu} cls="hub-room-menu" label=${hroom("menu")} fit=${true} ownerKey=${roomId} items=${menuItems} disabled=${waiting} />` : null}
      </header>
      ${inOffice ? html`<${LazyRoomOffice} key=${roomId} client=${client} roomId=${roomId} members=${detail?.members || []}
        onMention=${(m) => { mentionNext.current = m; onView("chat"); }} onOpenChat=${chatWith} more=${officeMore} onMore=${setOfficeMore} />` : null}
      ${leaveError ? html`<p class="err hub-room-leave-err" role="alert">${leaveError}</p>` : null}
      ${room.closureReason === "owner-stopped-sharing" ? html`<p class="note" role="status">${hroom("noAnswerStopped", room.ownerName || room.agent?.owner?.name || "")}</p>` : null}
      ${inOffice ? null : html`<${Thread} store=${store} parkKey=${storeKey} name=${title} panelKey=${panelKey} threadRef=${threadRef} extra=${extra}
        emptyView=${room.assistant ? html`<div class="hub-assistant-empty"><${Empty} icon="bot" title=${hroom("hubAssistant")} hint=${hroom("hubAssistantEmpty")} /></div>`
          : group ? []   /* nothing: the box says how to ask; null would be a 1:1's "Ask … your first question" */
          : sharePaused ? html`<${Empty} icon="chat" title=${t("hubSharing.paused")} />` : null} />`}   ${/* the why is at the composer, once */ ""}
      ${/* M-3117: under the thread, the Fleet chat's dock — its column, its padding, the working line and the box in it.
         M-3533 R1: the office shows none (design §2.1: no message box under it; to ask, back to Chat). It stays mounted, hidden,
         so a draft and the mentions picked into it are still there when Chat comes back. */ ""}
      ${html`<div class="dock hub-dock" data-trust="composer" hidden=${inOffice}><div class="dock-col">
        ${room.kind === "direct" ? (status ? html`<${DirectStatusBar} imeRef=${imeRef} statusOf=${statusOf}
            withdraw=${(q) => (store.openQuestions?.() || []).includes(q) || (store.othersWithdrawable?.() || []).includes(q) ? { busy: withdrawing, onClick: () => { void withdrawQuestion(q); } } : null} />` : null)
          : group ? html`<${RoomWorkingBar} imeRef=${imeRef} store=${store} lineOf=${(now) => (store.pendingAnswers().length ? workingOfRoom(now) : null)} restingOf=${(now) => waitingLine(store.pendingAnswers(), store.detail()?.members, now)} unansweredOf=${unansweredOfRoom}
            silentOf=${() => (closed || sharePaused ? null : silentInfo(store.detail()?.members, named))} onOffer=${setRowQuestion} withdraw=${(q) => ({ busy: withdrawing, onClick: () => { void withdrawQuestion(q); } })} />` : null}
        ${room.kind==="direct"&&room.directMessagesMuted?html`<p class="note" role="status">${t("hubDirectPosts.mutedNotice",title)}</p>`:null}
        ${/* The room's read failed while the thread is in (the thread says it itself when it is not): the shared retry. */ ""}
        ${readFailed && store.loaded() ? html`<${ErrorState} onRetry=${() => { void store.refresh(); }} />` : null}
        <${RoomComposer} imeRef=${imeRef} hidden=${inOffice} pane=${pane} bubbleRef=${bubbleRef} draftKey=${draftKey} store=${sendStore} detail=${detail || (waiting && room.kind ? { room: { id: roomId, kind: room.kind } } : null)} waiting=${waiting} readFailed=${readFailed} reply=${ready && !gone ? reply : null} onReply=${setReply} closed=${closed} blockedNote=${sharePaused ? pausedNote : null} inputRef=${input} insertRef=${insert} editRef=${editDraft}
          attach=${attach} pending=${pending} canSendEmpty=${files.some((f) => f.state === "ready" || f.state === "failed")}
          onNamed=${setNamed}
          withdraw=${!files.length && !rowOfOther && store.myOpenQuestion?.() ? { busy: withdrawing, inRow, onClick: () => { void withdrawQuestion(inRow ? rowQuestion : undefined); } } : null} />
      </div></div>`}
    </section>
    ${/* M-3591: the office has no thread, so no page panel beside it (leaving for the office closes it). */ ""}
    ${inOffice ? null : html`<${PreviewPanel} name=${panelKey} split=${split} msgs=${() => (ready ? store.messages() : [])} subscribe=${(fn) => store.subscribe(() => fn(panelKey, "msgs"))}
      keyOf=${msgKey} reveal=${(k) => threadRef.current && threadRef.current.reveal(k)} download=${downloadHtml} allow=${(commit) => setHubPreviewOptIn(true, commit)} />`}
    ${showRail ? html`<${RailFrame} trust="hub-context" label=${hroom("members")} title=${hroom("members")} closeLabel=${hroom("cancel")} onClose=${() => setRail(false)}>${panel || (readFailed ? null : html`<${Skeleton} variant="rows" lines=${4} />`)}</${RailFrame}>` : null}
    ${!wide && sheet && panel && group ? html`<${Dialog} title=${hroom("members")} label=${hroom("members")} onClose=${() => setSheet(false)}><div class="hub-rail-sheet">${panel}</div></${Dialog}>` : null}
    ${about && aboutOpen ? html`<${Dialog} title=${title} label=${title} onClose=${() => setAboutOpen(false)}><div class="hub-about">
      <p>${aboutText}</p><p class="note">${room.assistant ? hroom("providedByHub") : room.agent?.owner?.name ? hc("answersFor", room.agent.owner.name) : ""}</p></div></${Dialog}>` : null}
    ${ownAgents && detail ? html`<${ownAgents} key=${roomId} client=${client} roomId=${roomId} detail=${detail} onClose=${() => setOwnAgents(null)} onChanged=${() => { void store.refresh(); }} />` : null}
    ${settings && detail ? html`<${settings} client=${client} roomId=${roomId} detail=${detail} assistant=${hasAssistant}
      onClose=${() => setSettings(null)} onChanged=${() => { void store.refresh(); }} />` : null}
  </div>`;
}

/**
 * M-5370: a group room's bar, worked out again as an agent's state changes and as time passes: who is working (or that the
 * agent asked is paused, offline, busy or hasn't started), or — once a question has had no answer for NO_ANSWER_MS — for
 * how long, with Withdraw for that question when the viewer may. M-5893: and an agent's silence, all in one row (statusRow).
 * `onOffer`: told the question that Withdraw is offered for, or null.
 */
export function RoomWorkingBar({ imeRef = null, store, lineOf, restingOf = () => null, unansweredOf = () => null, silentOf = () => null, withdraw = () => null, onOffer = null }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const bump = () => tick((n) => n + 1), off = store.subscribePresence?.(bump) ?? (() => {}), stop = everyShown(() => { if (!imeRef?.current?.()) bump(); }, 10_000);   // S-1616: see DirectStatusBar
    return () => { off(); stop(); };
  }, [store]);
  const now = Date.now(), late = unansweredOf(now), line = late ? null : lineOf(now);
  const row = statusRow({ late, line, resting: late || line ? null : restingOf(now), silent: silentOf(now) });   // nobody at it: why (M-5466)
  const w = row?.question && late.mayWithdraw !== false ? withdraw(row.question) : null, offered = w ? row.question : null;
  // M-5893: the box then keeps its Send: one way to take a question back, not two side by side.
  useEffect(() => { onOffer?.(offered); return () => onOffer?.(null); }, [offered]);
  if (!row) return null;
  const elapsed = typeof row.at === "number" ? globalThis.AgendChatRender?.formatElapsed(Math.max(0, now - row.at)) ?? "" : "";
  return html`<${RoomStatusRow} key=${row.question || "row"} row=${row} names=${(store.detail?.()?.members || []).map((m) => String(m?.name || ""))} elapsed=${elapsed} elapsedTitle=${t("hubRoomCurrent.sinceAsked")}
    stop=${w ? { label: t("hubWithdrawButton.label"), title: [t("hubWithdraw.menu"), late.quote].filter(Boolean).join(" "), disabled: !!w.busy, onClick: w.onClick } : null} />`;
}

/** M-3596: a 1:1 room's status line — the Fleet chat's work bar (working, its elapsed time ticking; or waiting, and why). */
export function DirectStatusBar({ statusOf, withdraw = () => null, imeRef = null }) {
  // Worked out again on every tick (its elapsed time; a hand-off the agent never took turns back to waiting after the grace).
  const [, tick] = useState(0);
  const status = statusOf(Date.now());
  const kind = status ? status.kind : null;
  useEffect(() => {
    if (kind !== "working") return undefined;
    // S-1616: not while an IME composes in the box under it (M-5944, as the Fleet chat's bar): iOS drops its candidates when
    // the dock is redrawn. The next second after it shows the time as it is then.
    return everyShown(() => { if (!imeRef?.current?.()) tick((n) => n + 1); }, 1000);
  }, [kind]);
  if (!status) return null;
  // M-4522: 「撤回」 at the end of the line, in words — it takes back the question this line is about.
  const w = status.question ? withdraw(status.question) : null;
  const stop = w ? { label: t("hubWithdrawButton.label"), title: t("hubWithdraw.menu"), disabled: !!w.busy, onClick: w.onClick } : null;
  if (status.kind !== "working") return html`<${WorkBarView} kind="awaiting" label=${status.text} note="" noteTitle="" stop=${stop} ids=${{ stopBtn: "hubWithdrawBtn" }} />`;
  const R = globalThis.AgendChatRender;
  const elapsed = R && typeof status.since === "number" ? R.formatElapsed(Math.max(0, Date.now() - status.since)) : "";
  return html`<${WorkBarView} kind="working" label=${status.text} elapsed=${elapsed} elapsedTitle=${hroom("elapsedTitle")} stop=${stop} ids=${{ stopBtn: "hubWithdrawBtn" }} />`;
}
