// #1408 §0/§4: the conversation thread — the keyed DOM renderer #1307 and #1306 reviewed, now owned by the chat panel
// through a ref. Preact never manages these children: a node here may hold a live preview iframe, and an iframe that
// is moved or re-parented reloads. So:
// - a new message is appended; a changed one (its ticks) is replaced; the rest are left alone — an opened code block
//   stays open, a selection survives, where the reader scrolled stays theirs;
// - before ONE node is replaced, moved or removed: AgendPreview.stopIn(that node) — frames elsewhere keep running;
// - when the whole thread goes (the chat left, another instance opened): AgendPreview.stopAll("leave").
// Unrelated updates (a new message, another message's tick) stop nothing (#1306 §6.2, #1408 §4).
import "./chat-render.js";
import "./preview.js";
import { HTML_PREVIEW_MAX, loadHtmlAttachment, sizeLabel } from "./html-attachment.js";
import { chatTime, chatTimeFull, dayKey, onDayChange } from "./chat-time.js";
import * as composerFocus from "./composer-focus.js";
import * as kbMove from "./keyboard-move.js";
const installBlankThreadTap = (sc) => composerFocus.installBlankThreadTap?.(sc) ?? null;
const isKbSliding = () => !!kbMove.isKbSliding?.();
const onKbSlideEnd = (fn) => (kbMove.onKbSlideEnd ? kbMove.onKbSlideEnd(fn) : (fn(), () => {}));
import { register, t as i18nT } from "./app-i18n.js";
import { textLinkSegments } from "/assets/app-route.js";

register("chatUploadCancel", {
  en: { label: "Cancel upload" },
  "zh-TW": { label: "取消上傳" },
});

const R = () => globalThis.AgendChatRender;
/** #1589: the public link plays no media in the page (its page says so: <body data-public-link="1">); #2547: its text cards show. */
const PUBLIC_LINK = () => globalThis.document?.body?.dataset?.publicLink === "1" && globalThis.document?.body?.dataset?.linkMedia !== "1";   // M-3278: an admin's link page plays them
/** #1589: how much of a text attachment is shown before "Show all". */
export const TEXT_PREVIEW_LINES = 200;
/** #1589: the most elements one formatted text card may build (table cells, highlight spans, Markdown elements), Show all
 *  included. Lines and the 1 MiB read do not bound it (one 200 KB line can be 100,000 cells): past it the card is plain
 *  text, one text node. */
export const TEXT_PREVIEW_NODES = 4000;
/** A csv/tsv wider than this is shown as text, as Markdown tables are capped at 20 columns. */
export const TEXT_PREVIEW_COLUMNS = 50;
/**
 * #2863: the most a text card reads (bytes). It stays 1 MiB while an HTML preview goes to 8 MiB (and 50 MiB on
 * "Preview anyway"): a text card reads, parses and formats the file on this page's own thread (Markdown, highlighting,
 * a CSV table; Show all draws every line), where an HTML preview runs in its own frame. A bigger file is a download.
 */
export const TEXT_CARD_MAX = 1024 * 1024;
const P = () => globalThis.AgendPreview;
/** #1672: a status line longer than this (lines, or characters) is folded until it is opened. */
/**
 * #1672 / the user (hmsg-d6ac6dfb): a status line shows two lines — its header ("A → B:") and the first line of the
 * message, each one row (clipped with an ellipsis). Its "open" control shows when that hides something: more lines than
 * two, or a row clipped at the width it is drawn at (measured after each draw and resize: fitStatus). Where nothing is
 * measured (no layout), a line longer than STATUS_LINE_CHARS stands for "clipped".
 */
export const STATUS_FOLD_LINES = 2;
export const STATUS_LINE_CHARS = 100;
const REPLY = '<svg class="icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>';
// M-3127 (Hub rooms): add a reaction — a smiley with a plus.
const REACT = '<svg class="icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.2-8.56"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><path d="M9 9h.01M15 9h.01"/><path d="M19 2v6M16 5h6"/></svg>';
/** M-3127: the quick reactions a person picks from (a room checks each one again). */
export const QUICK_REACTIONS = Object.freeze(["👍", "❤️", "😂", "🎉", "🙏", "👀", "✅", "🔥"]);
const COPY = '<svg class="icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';

/** Escapes & " ' < >: safe for text and inside a quoted attribute. */
export function escAttr(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#39;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
export const msgKey = (x) => `${x.boot}-${x.id}`;
/** How many elements an HTML string would build: its opening tags (escaped text has none). */
function tagsIn(html) {
  let n = 0;
  for (let i = html.indexOf("<"); i !== -1; i = html.indexOf("<", i + 1)) { const c = html.charCodeAt(i + 1); if ((c | 32) >= 97 && (c | 32) <= 122) n++; }
  return n;
}
/**
 * M-2448: a Markdown file drawn into `el` for the side panel — renderMarkdown, which escapes first (no raw HTML, no
 * script: the same renderer and the same output as the chat's Markdown card), or the text as plain text when its
 * formatting would build more than TEXT_PREVIEW_NODES elements. This module is the one that writes rendered Markdown
 * (web-csp-1268); the panel asks it. Returns "md" or "plain".
 */
export function drawMarkdown(el, src) {
  const doc = el.ownerDocument;
  el.textContent = "";
  const html = globalThis.AgendChatRender.renderMarkdown(String(src));
  // Each code block gains three elements below (its frame, head and label): counted before anything is built.
  const pres = (html.match(/<pre[\s>]/g) || []).length;
  if (tagsIn(html) + 3 * pres > TEXT_PREVIEW_NODES) {
    const pre = doc.createElement("pre"), code = doc.createElement("code");
    pre.className = "tc-pre"; code.textContent = String(src); pre.append(code); el.append(pre);
    return "plain";
  }
  // Inside the chat's own message container, so the chat's Markdown look applies as it is (lists, links, tables, code)
  // — also with a stylesheet from before this panel existed.
  const msg = doc.createElement("div"), md = doc.createElement("div");
  msg.className = "msg pv-md-msg";
  md.className = "md";
  md.innerHTML = html;
  // Code blocks in the chat's frame, with their language (the thread's Wrap/Copy controls belong to the thread).
  for (const pre of md.querySelectorAll("pre")) {
    const box = doc.createElement("div"), head = doc.createElement("div"), lang = doc.createElement("span");
    box.className = "codeblock"; head.className = "cb-head"; lang.className = "cb-lang";
    lang.textContent = pre.dataset.lang || "text";
    head.append(lang);
    pre.replaceWith(box); box.append(head, pre);
  }
  msg.append(md);
  el.append(msg);
  return "md";
}
/**
 * Board 00ef2430: a thread opens with only its newest messages drawn — enough for a screen — so switching chats paints
 * at once; the older ones are drawn after that, a chunk at a time between frames, the reader's place kept.
 */
export const THREAD_TAIL = 24;
export const THREAD_CHUNK = 40;
/** #2158: a reader's scroll (smooth, momentum) is theirs until it has been this quiet since their last input or scroll. */
export const READER_QUIET_MS = 250;
const SCROLL_KEYS = new Set(["PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", "End", " "]);

/**
 * #2053: a message's rendered Markdown, kept across renders and chat switches. A draw compares each message's html with
 * its node's, so every render of a thread rendered every drawn message's Markdown again (~320 calls per 200-message
 * switch). renderMarkdown's output depends only on the text, whether its HTML cards are on (an agent's message), and —
 * for a text that has them — whether the page knows each server-emoji id and the name it has for each mention: the key
 * holds exactly those, so a cached html is always what renderMarkdown would return now. Bounded: least recently used out.
 */
export const MD_CACHE_MAX = 4000;
const mdCache = new Map();
const EMOJI_IDS = /<a?:[A-Za-z0-9_]{2,32}:(\d{15,25})>/g;
const MENTION_IDS = /<(@!?|@&|#)(\d{15,25})>/g;
const MENTION_KINDS = { "@": "u", "@!": "u", "@&": "r", "#": "c" };
/** A text that may name a task card (#M-3, #s3): the quick test before the exact one. */
const TASK_REF_HINT = /#[MmSs]-?\d/;
const labelMetaCache = new WeakMap();
function getLabelMeta(labels) {
  let meta = labelMetaCache.get(labels);
  if (meta) return meta;
  const dedup = [], seen = new Set();
  let allAt = true;
  for (let i = 0; i < labels.length; i++) {
    const l = labels[i];
    if (typeof l !== "string" || l.length <= 1 || seen.has(l)) continue;
    seen.add(l);
    dedup.push(l);
    if (l.charCodeAt(0) !== 64) allAt = false;
  }
  if (dedup.length > 1) dedup.sort((a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0));
  meta = { canonical: dedup, allAt };
  labelMetaCache.set(labels, meta);
  return meta;
}
export function renderedMarkdown(text, cards, emojis, mentions, labels, taskRefs) {
  const src = typeof text === "string" ? text : String(text == null ? "" : text);
  let sig = cards ? "c" : "-";
  const hasNul = src.includes("\u0000");
  const seen = hasNul ? src.replace(/\u0000/g, "") : src;
  // M-3092 / M-4849 W2-10: only mention labels actually present in `seen` affect the rendered HTML.
  // Canonicalizing (dedupe + deterministic sort) and scoping the key to matched labels prevents member order
  // or unrelated joins/leaves from busting mdCache across unaffected messages.
  let activeLabels = null;
  if (Array.isArray(labels) && labels.length) {
    const { canonical, allAt } = getLabelMeta(labels);
    if (canonical.length && (!allAt || seen.includes("@"))) {
      for (let i = 0; i < canonical.length; i++) {
        const l = canonical[i];
        if (seen.includes(l)) {
          if (!activeLabels) activeLabels = [l];
          else activeLabels.push(l);
        }
      }
      if (activeLabels) sig += `|L${activeLabels.join("\u0001")}`;
    }
  }
  // A person's or an agent's task numbers are chips while the page knows the card (what it knows, its words included, is in the key).
  if (typeof taskRefs === "function" && typeof R().taskRefCodes === "function" && TASK_REF_HINT.test(src)) for (const code of R().taskRefCodes(src)) { const info = taskRefs(code); sig += `|t${code}=${info && typeof info === "object" ? JSON.stringify(info) : "-"}`; }
  if (src.includes("<")) {
    // Read as renderMarkdown reads it: it drops NUL first (its placeholder mark), so "<@\0id>" is a mention there too.
    for (const m of seen.matchAll(EMOJI_IDS)) sig += `|e${m[1]}${emojis && emojis(m[1]) ? 1 : 0}`;
    for (const m of seen.matchAll(MENTION_IDS)) { const name = mentions ? mentions(MENTION_KINDS[m[1]], m[2]) : null; sig += `|m${m[1]}${m[2]}=${typeof name === "string" ? name.length + ":" + name : "-"}`; }
  }
  const key = `${sig}\u0000${src}`;
  let html = mdCache.get(key);
  // The fleet's call is unchanged; only a Hub room passes its matched mention labels (M-3092).
  if (html === undefined) html = activeLabels ? R().renderMarkdown(src, { htmlCards: cards, emojis, mentions, mentionLabels: activeLabels })
    : typeof taskRefs === "function" ? R().renderMarkdown(src, { htmlCards: cards, emojis, mentions, taskRefs })
    : R().renderMarkdown(src, { htmlCards: cards, emojis, mentions });
  else mdCache.delete(key);
  mdCache.set(key, html);
  while (mdCache.size > MD_CACHE_MAX) mdCache.delete(mdCache.keys().next().value);
  return html;
}
/** Tests only: forget every rendered Markdown. */
export function clearRenderedMarkdown() { mdCache.clear(); }

/**
 * Bind a renderer to `list` (the thread element) inside `scroller`. opts: { t, tf, isUser(x), onJump({show, unseen}),
 * setPreviewOptIn(on), copyText(text) → Promise<boolean>, download(code), panel? }. panel (#1481): { shown() → the card
 * key the side panel shows, or null; open(spec, { run }); version(); claim(); claims() } — without it a card has no "Open in panel".
 */
export function createThread(list, scroller, opts) {
  // M-4521 (the rig at 008e91f1): the name a row's author shows by. The page may pass `senderLabel` (a sub-topic's chat:
  // its own replies by its title); without it, or when it gives nothing, the row's sender as recorded.
  const senderOf = (x) => { try { const v = opts.senderLabel ? opts.senderLabel(x) : null; return typeof v === "string" && v ? v : x.sender; } catch { return x.sender; } };
  const nodes = new Map();          // key → { html, node }
  // The store emits one sent event per local id and one live receipt per boot/id.
  // Keep only in-flight animations. A fast ack can replace the pending bubble
  // before its first paint: move the effect, never restart its clock.
  const entering = new Map();
  function entryTarget(node, sent) {
    if (sent) return node.querySelector(".body");
    const md = node.querySelector(".body .md");
    // An attachment-only answer has no Markdown block to fade.
    return md?.firstElementChild || (md?.textContent ? md : node.querySelector(".body"));
  }
  /** #5500: a motion token as the page has it (`--t-med` → ms, `--ease-out` → an easing); the fallback on a tab whose
   *  tokens.css predates it. */
  function motionToken(name, fallback) {
    try {
      const doc = list.ownerDocument, v = doc.defaultView.getComputedStyle(doc.documentElement).getPropertyValue(name).trim();
      return v || fallback;
    } catch { return fallback; }
  }
  const msOf = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? (/\ds$/.test(v) && !/ms$/.test(v) ? n * 1000 : n) : 150; };
  /** #5501: sending → sent (opts.settleSent: the Fleet chat's). A sent bubble that leaves its sending look (its own row going to "sent", or the server's copy
   *  taking its place) fades its text up from the sending look's .72 over --t-med. Live only: history holds no sending row. */
  const GOING = ".msg.out.out-queued, .msg.out.out-sending";
  const wentOut = new Set(), settling = new Map();   // key → its running fade, moved onto the row's next node if redrawn
  const settleTarget = (node) => node.querySelector(".body .md") || node.querySelector(".body");
  function clearMotion() {
    for (const anim of entering.values()) anim.cancel();
    entering.clear();
    for (const anim of settling.values()) anim.cancel();
    settling.clear();
    wentOut.clear();
  }
  function settle(node, key) {
    if (!opts.settleSent || parked || globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const target = settleTarget(node);
    const duration = msOf(motionToken("--t-med", "200ms"));
    // Never bind Web Animations to <template>.content's inert document timeline (its currentTime stays null, freezing opacity at 0.72).
    if (!target?.animate || !target.isConnected || target.ownerDocument !== list.ownerDocument || !(duration > 0)) return;
    const anim = target.animate([{ opacity: 0.72 }, { opacity: 1 }], { duration, easing: motionToken("--ease-out", "cubic-bezier(0.16, 1, 0.3, 1)") });
    settling.set(key, anim); anim.onfinish = anim.oncancel = () => { if (settling.get(key) === anim) settling.delete(key); };
  }
  function enter(message) {
    const row = nodes.get(msgKey(message));
    if (!row || parked || globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const sent = !!row.x.outgoing || opts.isUser(row.x);
    const target = entryTarget(row.node, sent);
    if (!target?.animate) return;
    const key = sent && row.x.clientId ? "out:" + row.x.clientId : msgKey(message);
    // #5500: on the motion tokens (an entry, out-eased), and an offset of at most 4px. Once per id, live arrivals only.
    const frames = sent
      ? [{ transform: "translateY(4px)", opacity: 0 }, { transform: "translateY(0)", opacity: 1 }]
      : [{ opacity: 0 }, { opacity: 1 }];
    const duration = msOf(motionToken("--t-med", "200ms"));
    if (!(duration > 0)) return;
    const anim = target.animate(frames, { duration, easing: motionToken("--ease-out", "cubic-bezier(0.16, 1, 0.3, 1)") });
    entering.set(key, anim);
    anim.onfinish = anim.oncancel = () => entering.delete(key);
  }

  // A server emoji's picture that does not load reads `:name:` (its alt) instead of an empty box (error does not bubble:
  // caught on the way down).
  list.addEventListener("error", (e) => {
    const img = e.target;
    if (img && img.tagName === "IMG" && retryHubPhoto(img)) return;
    if (!img || img.tagName !== "IMG" || !img.classList || !img.classList.contains("emoji")) return;
    const span = list.ownerDocument.createElement("span");
    span.className = "emoji-text";
    span.textContent = img.getAttribute("alt") || "";
    span.title = img.getAttribute("title") || span.textContent;
    img.replaceWith(span);
  }, true);
  /**
   * M-4143: a Hub room's photo whose first load failed (the Hub was busy for a moment: a 429 while the post's own burst
   * was being answered) loads once more, a moment later; a second failure stays as it is (its name, as before).
   */
  function retryHubPhoto(img) {
    const src = img.getAttribute("src") || "";
    if (img.dataset.retried === "1" || !img.closest(".att-img") || !/^\/hub\/v1\/rooms\/[^/]+\/files\/[^/]+\/inline$/.test(src)) return false;
    img.dataset.retried = "1";
    setTimeout(() => { if (!img.isConnected) return; img.removeAttribute("src"); img.setAttribute("src", src); }, 1500);
    return true;
  }
  let msgs = [];
  let unseen = 0;
  // The reader is at the newest message. While pinned, content that grows after it was drawn — an image loading, a
  // preview card, the composer growing — keeps the view at the bottom (#1269); a reader who scrolled up is never moved.
  // Only a move UP unpins: the browser's own scroll anchoring also fires scroll events when content grows (the view
  // moves down or stays), and those must not count as the reader leaving the bottom. Reaching the bottom pins again.
  let pinned = true;
  // Where the view was (and how tall it was) at the last scroll the page saw or made: a move up from there unpins.
  let lastTop = 0, lastView = 0;
  const mark = () => { lastTop = scroller.scrollTop; lastView = scroller.clientHeight; };
  // Start of the contiguous drawn range (by key). New messages never push the window. Null: none
  // drawn yet — the next render draws the newest THREAD_TAIL and the rest follows (grow).
  let firstKey = null;
  // During pinned Show all, replies kept by Focus can precede the contiguous tail being filled in.
  let fillingGaps = false;
  let growTimer = null, growFrame = null, disposed = false, parked = false;
  const cardRefresh = new WeakMap(); // card node → re-read availability (weak: a card that left takes its source with it)
  const cardDrop = new WeakMap();    // card node → drop the HTML read it is waiting on (the chat left: park)
  const tr = opts.t, trf = opts.tf;
  // M-4302 P2: an ask's strings are its consumer's (panel-chat.js registers "secretAsk"); a Hub thread never shows one.
  const sa = (key, ...args) => trf(`secretAsk.${key}`, ...args);
  const stopIn = (node) => (P() ? P().stopIn(node) : []);
  /** #1770: write a message node's time label for now; unchanged text is not touched. */
  function timeLabel(node) {
    const el = node.querySelector(".meta .time[data-ts]");
    if (!el) return;
    const v = chatTime(el.dataset.ts, { yesterday: (hm) => trf("chat.yesterdayAt", hm) });
    if (el.textContent !== v) el.textContent = v;
  }
  // #1770: "today" ends at the fleet's midnight; the labels are rewritten then, while there are any. M-4381: no longer on
  // every render — a chat left open holds up to 500 messages, and relabelling each (a lookup and three date formats) on
  // every message, tick or steps read was most of what a keystroke waited behind after a long stay.
  let offDay = null, labelled = null;   // labelled: the fleet's day the kept nodes' labels were written for
  /** Every kept node's label again — at the fleet's midnight, or at a draw that finds the day moved (a late timer). */
  function relabel(day = dayKey()) { labelled = day; for (const v of nodes.values()) if (v.html !== "activity") timeLabel(v.node); }
  function armDay() {
    if (nodes.size && !offDay) offDay = onDayChange(() => relabel());
    else if (!nodes.size && offDay) { offDay(); offDay = null; }
  }

  const TICKS = () => ({ queued: tr("chat.tick_queued"), processing: tr("chat.tick_processing"), handed: tr("chat.handedMark"), consumed: tr("chat.consumedMark"), delivered: tr("chat.tick_delivered"), failed: tr("chat.tick_failed"), cancelled: tr("chat.tick_cancelled") });

  function reviewHtml(x) {
    if (x.role !== "user" || !opts.reviewCard) return "";
    const content = opts.reviewCard(x.text, escAttr);
    if (!content) return "";
    return `<div class="ws-review-card">${content}<button type="button" data-trust="thread-control" class="btn btn-sm" data-act="openReview">${escAttr(tr("review.open"))}</button></div>`;
  }

  function msgHtml(x, mentionLabels) {
    // #1770: the label ("17:38", "Yesterday 17:38", "10/11 17:38") depends on today, so it is not part of the html a node
    // is kept by: it is written into the node (timeLabels) — crossing midnight relabels in place and reloads no preview.
    const time = x.ts ? `<span class="time" data-ts="${escAttr(x.ts)}" title="${escAttr(chatTimeFull(x.ts))}"></span>` : `<span class="time"></span>`;
    if (x.outgoing) return outgoingHtml(x, mentionLabels);
    // M-4428 PR3: a compaction line, in the page's words (the Fleet chat's opts.compactionLine); a page without them draws
    // the row's own text as any status line.
    const compaction = x.role === "status" && typeof opts.compactionLine === "function" ? opts.compactionLine(x) : null;
    if (compaction) return compactionHtml(compaction, x);
    if (x.role === "status") return statusHtml(x, time);
    const u = opts.isUser(x);
    // renderMarkdown escapes the whole text before it adds any tag of its own (chat-render.js).
    const resend = opts.canResend?.(x) ? `<div data-trust="thread-control" class="msg-resend"><span class="muted">${escAttr(tr("chat.tick_failed"))} ·</span><button type="button" class="btn btn-sm" data-act="resend" data-arg="${escAttr(msgKey(x))}" ${x.resending ? "disabled" : ""}>${escAttr(tr(x.resending ? "chat.resending" : "chat.resend"))}</button></div>` : "";
    const ticks = u && x.delivery ? R().deliveryHtml(x.delivery, TICKS()) : "";
    // #3731: a message that asked to interject says so, and how it went; one waiting for the running turn says when it will go — and, while the
    // agent works and can let that message leave its queue, offers "Send now" right after it (always shown: no hover, a target a thumb can hit).
    // Waiting for the running turn: queued, and not an interjection that was taken (which is part of the turn it went into).
    const waiting = u && x.delivery === "queued" && !["added", "interrupted", "sent"].includes(x.steer);
    const sendNow = u && x.delivery === "queued" && !x.steer && typeof x.messageId === "string" && opts.canSendNow?.(x) === true;
    const sendNowBtn = sendNow ? `<button type="button" data-trust="thread-control" class="send-now" data-act="sendNow" data-arg="${escAttr(x.messageId)}" title="${escAttr(tr("chat.sendNowTitle"))}" aria-label="${escAttr(tr("chat.sendNowTitle"))}"${opts.sendNowBusy?.(x.messageId) ? " disabled" : ""}>${escAttr(tr("chat.sendNow"))}</button>`
      : x.kept && waiting && !x.steer && opts.roomForSendNow?.() === true ? `<span class="send-now to-come" aria-hidden="true">${escAttr(tr("chat.sendNow"))}</span>` : "";   // M-5573: its room, so the line is as high as it will be
    const mark = waiting && opts.showWaiting?.(x) !== false ? "chat.queuedMark" : x.delivery === "handed" ? "chat.handedMark" : null;
    const marks = u ? steerMarkHtml(x.steer, false) + (mark ? `<span class="queue-mark" role="status">${escAttr(tr(mark))}</span>` : "") + sendNowBtn : "";
    // M-4127: a short note about my own message, right under it where the resend line goes (a Hub 1:1's "why it waits").
    const ownNote = u && typeof x.statusNote === "string" && x.statusNote ? `<div class="msg-note" role="status">${escAttr(x.statusNote)}</div>` : "";
    const tools = u ? "" : x.kept ? `<div class="msg-tools" aria-hidden="true"><span class="chip-btn icon-only">${COPY}</span></div>`   // M-5491: nothing to press yet, but its room: the messages stay where they are when the button comes
      : `<div data-trust="thread-control" class="msg-tools"><button type="button" class="chip-btn icon-only" data-act="copyMsg" data-arg="${escAttr(msgKey(x))}" title="${escAttr(tr("chat.copyMessage"))}" aria-label="${escAttr(tr("chat.copyMessage"))}">${COPY}</button></div>`;
    const buttons = x.role === "agent" ? replyButtonsHtml(x.buttons) + secretAskHtml(x.secretRequest) : "";
    // A person's click on a reply button shows as the button's label, never the line the agent was given (its value).
    const clicked = x.role === "user" && x.click && typeof x.click.label === "string";
    const fwd = u ? forwardIn(x) : null, words = fwd ? x.text.slice(fwd.words) : "";
    if (fwd) x = { ...x, text: x.text.slice(0, fwd.at).trimEnd() };   // M-5992: from here their own words alone; the rest is the card's
    // #2272: reply to it — a hover strip at its top right (phones: swipe left or long-press; R on a focused message).
    const key = msgKey(x);
    // M-3127: a Hub room (opts.react, a message of the room) also offers Add reaction in the same strip; the Fleet passes none.
    const reactable = typeof opts.react === "function" && x.roomMessage && opts.canReact?.(x) !== false;
    const addReact = reactable ? `<button type="button" class="chip-btn icon-only" data-act="reactPick" data-arg="${escAttr(key)}" aria-haspopup="true" aria-expanded="false" title="${escAttr(reactText("add"))}" aria-label="${escAttr(reactText("add"))}">${REACT}</button>` : "";
    // A message that still waits has no hover strip: nothing was sent yet to reply to, and the strip floats over the meta line's right end, where "Send now" is.
    const act = waiting || x.kept ? "" : opts.canReply?.(x) === false ? (addReact ? `<div data-trust="thread-control" class="msg-actions">${addReact}</div>` : "") : `<div data-trust="thread-control" class="msg-actions">${addReact}<button type="button" class="chip-btn icon-only" data-act="reply" data-arg="${escAttr(key)}" title="${escAttr(tr("chat.reply"))}" aria-label="${escAttr(tr("chat.reply"))}">${REPLY}</button></div>`;
    // A Hub sender's stateless badge is mounted as DOM below. Its escaped descriptor participates in keyed updates;
    // Fleet callers supply no senderBadge hook and retain their existing sender markup.
    const badge = opts.senderBadge && x.sourceBadge ? ` data-source-badge="${escAttr(JSON.stringify(x.sourceBadge))}"` : "";
    // M-3339: a contact request's badge (聯絡申請 #R… / 已准轉交 #R…) — escaped HTML from the Fleet chat's hook; a Hub passes none.
    const contact = typeof opts.contactBadge === "function" && x.contactTicket ? String(opts.contactBadge(x) || "") : "";
    const files = R().attachmentsHtml(x.attachments, { htmlCards: x.role === "agent" || x.htmlFileCards === true, goneTitle: tr(x.archived ? "chat.attNotKeptTitle" : "chat.attGone"), goneLabel: tr(x.archived ? "chat.attNotKept" : "chat.attUnavailable"), inlinePreviews: !PUBLIC_LINK(), textPreviews: true });   // a forwarded message's are in its card
    // M-3092 (Hub rooms): another person's message, a bubble on the left (`msg-person`); the fleet never sets x.person.
    return `<div class="msg ${u ? "user" : "agent"}${x.person ? " msg-person" : ""}" data-key="${escAttr(key)}" tabindex="-1">${act}<div class="meta"><span class="sender"${badge}>${escAttr(senderOf(x))}</span>${time}${ticks}${contact}${marks}</div>${quoteHtml(x.replyTo, x.kept === true)}<div class="body">${clicked ? clickHtml(x.click) : fwd && !x.text ? "" : reviewHtml(x) || `<div class="md">${x.externalAnswer ? escAttr(String(x.text || "")).replace(/\n/g,"<br>") : renderedMarkdown(x.text, x.role === "agent", opts.emojis, opts.mentions, mentionLabels, x.role === "user" || x.role === "agent" ? opts.taskRefs : undefined)}</div>`}${fwd ? forwardHtml(fwd, words, files, mentionLabels) : files}${buttons}${x.kept && x.keptNote ? `<div class="kept-note">${escAttr(x.keptNote)}</div>` : ""}</div>${Array.isArray(x.reactionBar) ? reactBarHtml(x, key, reactable) : R().reactionsHtml(x.reactions, tr("chat.reactedBy", x.instance || ""))}${tools}${resend}${ownNote}</div>`;
  }
  /** M-3127: a room's words for its reaction controls (opts.reactText(key)), English when the page gives none. */
  function reactText(k, ...a) {
    const own = opts.reactText?.(k, ...a);
    if (typeof own === "string" && own) return own;
    return k === "add" ? "Add reaction" : k === "pick" ? "Reactions" : k === "chip" ? `${a[0]} ${a[1]}` : "";
  }
  /**
   * M-3127: a room message's reactions as chips anyone in the room can press: `x.reactionBar` [{ emoji, count, mine, label }]
   * (label: who reacted, in the page's words). Mine is pressed; pressing toggles mine. Read-only when the room is closed.
   */
  function reactBarHtml(x, key, live) {
    const items = x.reactionBar.filter((r) => r && typeof r.emoji === "string" && r.count > 0).map((r) => {
      const label = escAttr(r.label || reactText("chip", r.emoji, r.count));
      return live ? `<button type="button" data-trust="thread-control" class="reaction react-chip${r.mine ? " mine" : ""}" data-act="reactToggle" data-arg="${escAttr(key)}" data-emoji="${escAttr(r.emoji)}" aria-pressed="${r.mine ? "true" : "false"}" title="${label}" aria-label="${label}"><span class="e">${escAttr(r.emoji)}</span><span class="n">${Number(r.count)}</span></button>`
        : `<span class="reaction react-chip${r.mine ? " mine" : ""}" role="img" title="${label}" aria-label="${label}"><span class="e">${escAttr(r.emoji)}</span><span class="n">${Number(r.count)}</span></span>`;
    }).join("");
    return items ? `<div class="msg-reactions react-bar" role="group" aria-label="${escAttr(reactText("pick"))}">${items}</div>` : "";
  }
  /** M-3127: a reaction control `el` (its message key and emoji) → the page's react(message, emoji, on). */
  function reactFrom(el, on) {
    const key = el.dataset.arg;
    const x = nodes.get(key)?.x ?? msgs.find(y => msgKey(y) === key);
    if (x && typeof el.dataset.emoji === "string") opts.react?.(x, el.dataset.emoji, on);
  }
  /** M-3127: the quick picker under a message's Add reaction (one open at a time; Escape or a pick closes it). */
  let picker = null;
  function closePicker(focusBack = false) {
    if (!picker) return;
    const { node, button } = picker; picker = null; node.remove(); button.setAttribute("aria-expanded", "false");
    if (focusBack && button.isConnected) button.focus();
  }
  function openPicker(button) {
    const was = picker && picker.button === button; closePicker();
    if (was) return;
    const doc = button.ownerDocument, node = doc.createElement("div");
    node.className = "react-pick"; node.setAttribute("role", "group"); node.setAttribute("data-trust", "thread-control"); node.setAttribute("aria-label", reactText("pick"));
    for (const e of QUICK_REACTIONS) {
      const b = doc.createElement("button");
      b.type = "button"; b.className = "chip-btn react-opt"; b.dataset.act = "reactAdd"; b.dataset.arg = button.dataset.arg; b.dataset.emoji = e;
      b.setAttribute("aria-label", e); b.textContent = e; node.append(b);
    }
    node.addEventListener("keydown", (ev) => { if (ev.key === "Escape") { ev.stopPropagation(); closePicker(true); } });
    button.closest(".msg")?.append(node); button.setAttribute("aria-expanded", "true");
    picker = { node, button };
    node.querySelector("button")?.focus();
  }
  /**
   * A message this page is sending (chat-store.js): its own bubble at once, dimmed with "Sending…" until the server
   * takes it, then as sent until the server's copy replaces it; failed: marked, with Retry and Delete. Each file shows
   * its upload — a picture as itself (a local preview), anything else by name — with its own bar, moved in place by
   * progress() (the html does not hold the numbers, so a moving bar never redraws the bubble). No data-key: it is no
   * message yet (nothing replies to it, links to it or copies it).
   */
  /** #3731: the "Interjection" tag of a message that asked to interject, with how it went (`steer`) once that is known. */
  function steerMarkHtml(steer, asked) {
    if (!steer && !asked) return "";
    const how = steer ? tr(`chat.steer_${steer}`) : "";
    const label = how && how !== `chat.steer_${steer}` ? `${tr("chat.steerMark")} · ${how}` : tr("chat.steerMark");
    return `<span class="steer-mark${steer ? ` steer-${escAttr(steer)}` : ""}" role="status">${escAttr(label)}</span>`;
  }
  function outgoingHtml(x, mentionLabels) {
    const st = x.outgoing.state, going = st === "queued" || st === "sending";
    const files = (x.files || []).map((f, i) => {
      const pic = f.url ? `<img class="out-pic" src="${escAttr(f.url)}" alt="${escAttr(f.name)}">` : `<span class="out-doc" aria-hidden="true"></span>`;
      return `<div class="out-file" data-i="${escAttr(i)}">${pic}<div class="out-file-info"><span class="out-name">${escAttr(f.name)}</span>`
        + `<span class="out-pct"></span>`
        + `<span class="out-bar" role="progressbar" aria-label="${escAttr(trf("chat.uploadingFile", f.name))}" aria-valuemin="0" aria-valuemax="100"><span class="out-fill"></span></span>`
        + `</div></div>`;
    }).join("");
    const uploading = going && Array.isArray(x.files) && x.files.some((f) => f.state !== "done");
    const cancelLabel = i18nT("chatUploadCancel.label");
    const cancel = uploading && typeof opts.cancelOutgoing === "function"
      ? `<div data-trust="thread-control" class="out-cancel"><button type="button" class="btn btn-sm" data-act="cancelOut" data-arg="${escAttr(x.clientId)}" aria-label="${escAttr(cancelLabel)}" title="${escAttr(cancelLabel)}">${escAttr(tr("chat.cancel"))}</button></div>` : "";
    const failed = st === "failed" ? `<div data-trust="thread-control" class="out-note lbar" role="alert"><span class="out-error">${escAttr(trf("chat.notSentBecause", x.outgoing.error || ""))}</span>`
      + `<span class="out-actions"><button type="button" class="btn btn-sm btn-primary" data-act="retryOut" data-arg="${escAttr(x.clientId)}">${escAttr(tr("chat.retrySend"))}</button>`
      + `<button type="button" class="btn btn-sm" data-act="putBackOut" data-arg="${escAttr(x.clientId)}">${escAttr(tr("chat.putBack"))}</button>`
      + `<button type="button" class="btn btn-sm" data-act="deleteOut" data-arg="${escAttr(x.clientId)}">${escAttr(tr("chat.deleteUnsent"))}</button></span></div>` : "";
    const outFailedLabel = () => { const v = i18nT("chat.tick_failed"); return v && v !== "chat.tick_failed" ? v : tr("chat.tick_failed"); };
    const failedMeta = st === "failed"
      ? `${x.ts ? `<span class="time" data-ts="${escAttr(x.ts)}" title="${escAttr(chatTimeFull(x.ts))}"></span>` : ""}${R().deliveryHtml("failed", { failed: outFailedLabel() })}` : "";
    const state = going ? `<span class="out-state" role="status"><span class="out-spin" aria-hidden="true"></span>${escAttr(tr("chat.sending"))}</span>` : failedMeta;
    return `<div class="msg user out out-${st}" data-out="${escAttr(x.clientId)}"${going ? ' aria-busy="true"' : ""} tabindex="-1"><div class="meta"><span class="sender">${escAttr(x.sender)}</span>${steerMarkHtml(x.steer, x.steerAsked)}${state}</div>`
      + `${quoteHtml(x.replyTo)}<div class="body">${x.text ? reviewHtml(x) || `<div class="md">${renderedMarkdown(x.text, false, opts.emojis, opts.mentions, mentionLabels, opts.taskRefs)}</div>` : ""}`
      + `${files ? `<div class="out-files">${files}</div>` : ""}</div>${cancel}${failed}</div>`;
  }
  const outgoingKeys = new Set();
  /** The pending bubbles' upload bars and percentages, as their files stand now (in place: CSSOM, no redraw). */
  function progress() {
    for (const k of outgoingKeys) {
      const v = nodes.get(k);
      const x = v?.x;
      if (!x || !x.outgoing || !x.files || !x.files.length) continue;
      for (const el of v.node.querySelectorAll(".out-file[data-i]")) {
        const f = x.files[Number(el.dataset.i)];
        if (!f) continue;
        const pct = f.state === "done" ? 100 : f.total > 0 ? Math.min(100, Math.floor((f.loaded / f.total) * 100)) : 0;
        const indet = f.state === "uploading" && pct === 0;
        el.dataset.state = f.state;
        if (indet) el.dataset.indeterminate = "1"; else delete el.dataset.indeterminate;
        const bar = el.querySelector(".out-bar"), fill = el.querySelector(".out-fill"), label = el.querySelector(".out-pct");
        if (bar) bar.setAttribute("aria-valuenow", String(pct));
        if (fill) fill.style.transform = indet ? "" : `scaleX(${pct / 100})`;
        if (label) { const text = f.state === "failed" ? tr("chat.uploadFailed") : f.state === "waiting" ? tr("chat.uploadWaiting") : `${pct}%`; if (label.textContent !== text) label.textContent = text; }
      }
      const cancel = v.node.querySelector(".out-cancel");
      if (cancel) cancel.hidden = !x.files.some((f) => f.state !== "done");
    }
  }

  /**
   * #2272: what a reply quotes, above its body — the quoted sender and first words (or that it had files), as the server
   * read them when it was sent; a button that shows that message. A guest that may not see it gets only "an earlier
   * message". Text only: everything is escaped.
   */
  function quoteHtml(q, kept = false) {
    if (!q || typeof q !== "object" || typeof q.boot !== "string" || typeof q.id !== "number") return "";
    const words = q.hidden ? tr("chat.replyHidden")
      : (typeof q.text === "string" && q.text) || (q.media === "photo" ? tr("chat.replyPhoto") : q.media === "document" ? tr("chat.replyFile") : "");
    const who = !q.hidden && typeof q.sender === "string" && q.sender ? `<span class="quote-sender">${escAttr(senderOf({ role: "agent", sender: q.sender }))}</span> ` : "";
    // M-5444: in the device's own copy it only shows what was answered: what it quotes may not be there, and the server isn't asked for it.
    if (kept) return `<div class="msg-quote is-kept"><span class="quote-mark">${REPLY}</span> ${who}<span class="quote-text">${escAttr(words)}</span></div>`;
    return `<button type="button" data-trust="thread-control" class="msg-quote" data-act="jumpQuote" data-arg="${escAttr(`${q.boot}-${q.id}`)}" title="${escAttr(tr("chat.replyJump"))}"><span class="quote-mark">${REPLY}</span> ${who}<span class="quote-text">${escAttr(words)}</span></button>`;
  }
  /**
   * M-5992: a forwarded message inside a person's (`x.forward`: where in the text it begins, whose it is). A card under their
   * own words: who wrote it and when, the words, what didn't go along, and the way to the message itself. Its words are the page's
   * (register "chatForward", with the Fleet chat); a Hub thread never has one.
   */
  function forwardHtml(f, words, files, mentionLabels) {
    const say = (key, ...args) => trf(`chatForward.${key}`, ...args);
    const who = [f.from, f.chat && f.chat !== f.from ? f.chat : ""].filter(Boolean), when = f.ts ? chatTimeFull(f.ts) : "";
    const head = [say("card"), ...who, when].filter(Boolean).join(" · ");
    const left = f.textOnly ? say("textOnly") : Array.isArray(f.gone) && f.gone.length ? say("left", f.gone.join(", ")) : "";
    const ref = f.ref && typeof f.ref.instance === "string" ? `/ui/chat/${encodeURIComponent(f.ref.instance)}#m=${encodeURIComponent(`${f.ref.boot}-${f.ref.id}`)}` : "";
    return `<div class="fwd-card"><div class="fwd-head">${escAttr(head)}</div>${words ? `<div class="md">${renderedMarkdown(words, false, opts.emojis, opts.mentions, mentionLabels)}</div>` : ""}${files}`
      + `${left ? `<div class="fwd-left">${escAttr(left)}</div>` : ""}${ref ? `<a class="fwd-open" data-trust="navigation" href="${escAttr(ref)}">${escAttr(say("open"))}</a>` : ""}</div>`;
  }
  /** Where the forwarded part begins, or null: positions that don't fit the text show it as the plain text it is. */
  const forwardIn = (x) => { const f = x.forward, end = typeof x.text === "string" ? x.text.length : 0; return f && Number.isInteger(f.at) && Number.isInteger(f.words) && f.at >= 0 && f.at < f.words && f.words <= end ? f : null; };
  /**
   * A button click as a chip: 🔘 and the label (escaped: the label is the agent's text). With `of` (live, while its
   * reply is in this thread) it is a button that shows that reply; restored from disk, plain.
   */
  function clickHtml(click) {
    const inner = `<span class="click-mark" aria-hidden="true">🔘</span><span class="sr-only">${escAttr(tr("chat.clicked"))} </span>${escAttr(click.label)}`;
    const of = typeof click.of === "string" && /^[0-9a-f]{32}$/.test(click.of) ? click.of : null;
    return `<div class="click-chip" data-trust="thread-control">${of
      ? `<button type="button" class="click-link" data-act="showButtons" data-arg="${escAttr(of)}" title="${escAttr(tr("chat.clickShow"))}">${inner}</button>`
      : `<span class="click-text">${inner}</span>`}</div>`;
  }

  /**
   * M-4428 PR3: where the conversation was compacted — one centred line between dashed rules, the time in it (relabelled
   * at midnight as every row's: .meta .time). Read-only: no tools, no menu (no data-key).
   */
  function compactionHtml(line, x) {
    const time = x.ts ? `<span class="meta"><span class="time" data-ts="${escAttr(x.ts)}" title="${escAttr(chatTimeFull(x.ts))}"></span></span>` : "";
    // " · " between the parts; tight after a full-width bracket (「對話已壓縮（/compact）· 14:02」, as the copy was passed).
    const head = `<span class="cl-head">${escAttr(line.head)}</span>${time || line.sizes ? (/[）」]$/.test(line.head) ? "· " : " · ") : ""}`;
    const rest = [time, line.sizes ? `<span class="cl-sizes">${escAttr(line.sizes)}</span>` : ""].filter(Boolean).join(" · ");
    return `<div class="msg compact-line"><span class="cl-text"><span class="cl-icon" aria-hidden="true">🗜</span> ${head}${rest}</span></div>`;
  }
  /**
   * #1672: a status line (another instance's message, a daemon notice) is muted, read-only plain text — never Markdown,
   * a preview card, a button or a person's bubble. Checked before isUser, which reads the sender: a fleet name need not
   * start with "agend". A long one is folded until it is opened.
   */
  function statusHtml(x, time) {
    // M-4350 PR 2: a sub-topic line is the Fleet chat's card (opts.statusCard: its HTML, every value escaped); a Hub passes none.
    const card = typeof opts.statusCard === "function" ? String(opts.statusCard(x) || "") : "";
    if (card) return `<div class="msg status-line sub-topic-line" data-sub-topic="${escAttr(x.subTopic?.kind || "")}"><div class="meta">${time}</div>${card}</div>`;
    const text = String(x.text == null ? "" : x.text);
    // Rows split on any line break (a CRLF is one break, never a row and a stray CR); the text itself is not changed.
    const lines = R().lineCount(text.replace(/\r\n?/g, "\n"));
    const manyLines = lines > STATUS_FOLD_LINES;
    const overflows = manyLines || text.split(/\r\n?|\n/).some(l => l.length > STATUS_LINE_CHARS);
    // Its control: a short label at the end of line 2; its full name (and whether it is open) for a screen reader. Shown
    // only while the line overflows (class `overflows`, kept by fitStatus at the width it is drawn at).
    const more = `<button data-trust="thread-control" type="button" class="st-more" data-act="toggleFold" aria-expanded="false"${manyLines ? ` data-lines="${escAttr(lines)}"` : ""} aria-label="${escAttr(manyLines ? trf("chat.showAll", lines) : tr("chat.showMore"))}">${escAttr(manyLines ? trf("chat.showAllShort", lines) : tr("chat.showMoreShort"))}</button>`;
    const tools = `<div data-trust="thread-control" class="msg-tools"><button type="button" class="chip-btn icon-only" data-act="copyMsg" data-arg="${escAttr(msgKey(x))}" title="${escAttr(tr("chat.copyMessage"))}" aria-label="${escAttr(tr("chat.copyMessage"))}">${COPY}</button></div>`;
    // #1990: the other instance's name opens its chat (an in-app link the router takes: no target).
    // Each line its own row (folded: the first two, each clipped to one row); the line breaks stay in the text.
    const body = textLinkSegments(text, x.links).map(sg => sg.href ? `<a data-trust="link" class="st-link" href="${escAttr(sg.href)}">${escAttr(sg.text)}</a>` : escAttr(sg.text)).join("")
      .split(/\r\n?|\n/).map(l => `<span class="st-ln">${l}</span>`).join("\n");
    // `bare` (a Hub room's own lines: created, joined, its progress): no message tools, Copy included. The fleet never sets it.
    // M-3092: a Hub room's line may carry one action (「展開其餘 N 則」): a button the page answers through opts.statusAction.
    const action = x.action && typeof x.action.label === "string" && typeof x.action.arg === "string"
      ? `<button type="button" data-trust="thread-control" class="chip-btn st-action" data-act="statusAction" data-arg="${escAttr(x.action.arg)}">${escAttr(x.action.label)}</button>` : "";
    // A Hub mention-stop sentence must stay readable at phone width. Ordinary Fleet status rows still fold.
    const folded = x.wrap === true ? "" : ` folded${overflows ? " overflows" : ""}`;
    // M-3339: a ClassicBot room's held-request line carries its contact badge too (the Fleet chat's hook; a Hub passes none).
    const contact = typeof opts.contactBadge === "function" && x.contactTicket ? String(opts.contactBadge(x) || "") : "";
    const p=x.requestProvenance;
    // This inert field is emitted only from the validated outbox projection. Label-looking body text stays plain text.
    const provenance=p&&p.version===1&&p.kind==="hub-requester"&&p.authority==="none"&&["person","agent","assistant"].includes(p.actorKind)
      ? `<div class="request-provenance"><strong>${escAttr(p.displayName?trf("chat.hubOnBehalf",p.displayName):tr("chat.hubRequester"))}</strong><p>${escAttr(p.refused===true?text:tr(p.audience==="room"?"chat.hubRoomAudience":"chat.hubDirectAudience"))}</p><details class="n-raw"><summary>${escAttr(tr("chat.hubRequestDetails"))}</summary><div class="n-raw-text">${escAttr(trf("chat.hubRequestIdentifiers",p.hubId,p.actorId,p.rootContextId))}</div>${x.bare===true?"":tools}</details></div>` : "";
    return `<div class="msg status-line${folded}"><div class="meta">${time}${contact}</div>${provenance}${provenance&&p.refused===true?"":`<div class="body"><div class="st-text">${body}</div>${x.wrap === true ? "" : more}${action}</div>`}${x.bare === true || provenance ? "" : tools}</div>`;
  }
  /**
   * #1266: an agent reply's buttons. Labels are text (escaped, never Markdown); the click names the set and the index,
   * nothing else. Ended (chosen / expired) or a click in flight: every button off; the chosen one marked, and who.
   */
  function replyButtonsHtml(b) {
    if (!b || typeof b.id !== "string" || !Array.isArray(b.labels) || !b.labels.length) return "";
    if (b.poll && typeof b.poll === "object") return pollHtml(b);
    const busy = !!(opts.replyButtonBusy && opts.replyButtonBusy(b.id));
    const off = b.state !== "open" || busy;
    const items = b.labels.map((label, i) => {
      const chosen = b.state === "chosen" && b.chosen === i;
      return `<button type="button" class="btn btn-sm rb-btn${chosen ? " chosen" : ""}" data-act="replyButton" data-arg="${escAttr(`${b.id}:${i}`)}"${off ? " disabled" : ""}>${escAttr(chosen ? `✓ ${label}` : label)}</button>`;
    }).join("");
    // M-3127: a Hub room's buttons say whose they are (`b.note`, "Only Alex can answer"); the Fleet sets none.
    const note = b.state === "chosen" ? trf("chat.rbChosen", b.by || "") : b.state === "expired" ? tr("chat.rbExpired") : typeof b.note === "string" ? b.note : "";
    return `<div data-trust="reply" class="rb-row" role="group" aria-label="${escAttr(tr("chat.rbGroup"))}">${items}${note ? `<span class="rb-note">${escAttr(note)}</span>` : ""}</div>`;
  }
  // Chat only opens the web dialog. The paste never enters a message node.
  function secretAskHtml(r) {
    if (!r || typeof r.id !== "string" || !/^[0-9a-f]{32}$/.test(r.id) || typeof r.name !== "string") return "";
    const who = typeof r.for === "string" ? r.for : "";
    let inner;
    if (r.state === "saved") inner = `<span class="rb-note">${escAttr(sa("saved", who, r.name) + (r.level === "top_secret" || r.level === "secret" ? " · " + trf("agentSecrets." + r.level) : ""))}</span>`;
    else if (r.state === "expired") inner = `<span class="rb-note">${escAttr(sa("ended"))}</span>`;
    else if (!opts.openSecretRequest) inner = `<span class="rb-note">${escAttr(sa("forWho", who))}</span>`;
    else inner = `<button type="button" class="btn btn-sm" data-act="secretAnswer" data-arg="${escAttr(r.id)}">${escAttr(trf("agentSecrets.send"))}</button>`
      + `<span class="rb-note sr-status" role="status">${escAttr(sa("forWho", who))}</span>`;
    return `<div data-trust="reply" class="rb-row secret-ask" role="group" aria-label="${escAttr(sa("group"))}">${inner}</div>`;
  }
  /**
   * #1823: a poll. Anyone here may click while it is open; the page marks its own vote (opts.pollMine), which no one else
   * sees. Counts only when the server sends them (revealed: live, or closed); names only at close with show_voters. The
   * time left is not in the html (a node is kept by its html): pollLeft writes it, every second.
   */
  function pollHtml(b) {
    const p = b.poll, closed = b.state === "closed";
    const busy = !!(opts.replyButtonBusy && opts.replyButtonBusy(b.id));
    const mine = (opts.pollMine && opts.pollMine(b.id)) || [];
    const counts = Array.isArray(p.counts) && p.counts.length === b.labels.length ? p.counts : null;
    const items = b.labels.map((label, i) => {
      const me = !closed && mine.includes(i);
      const tally = counts ? ` · ${counts[i]}${closed && p.answered ? ` (${Math.round((counts[i] / p.answered) * 100)}%)` : ""}` : "";
      return `<button type="button" class="btn btn-sm rb-btn${me ? " chosen" : ""}" data-act="replyButton" data-arg="${escAttr(`${b.id}:${i}`)}" aria-pressed="${me ? "true" : "false"}"${closed || busy ? " disabled" : ""}>${escAttr(`${me ? "✓ " : ""}${label}${tally}`)}</button>`;
    }).join("");
    const status = closed
      ? escAttr(trf("chat.pollClosed", p.answered))
      : `${escAttr(trf("chat.pollAnswered", p.answered))} · ⏳ <span class="poll-left" data-deadline="${escAttr(p.deadline)}" title="${escAttr(tr("chat.pollLeft"))}"></span>`;
    const voters = closed && Array.isArray(p.voters)
      ? `<ul data-trust="reply" class="poll-voters" aria-label="${escAttr(tr("chat.pollVoters"))}">${b.labels.map((label, i) => `<li>${escAttr(`${label}: ${(p.voters[i] || []).join(", ") || "—"}`)}</li>`).join("")}</ul>`
      : "";
    return `<div data-trust="reply" class="rb-row poll" role="group" aria-label="${escAttr(tr("chat.pollGroup"))}">${items}<span class="rb-note">${status}</span></div>${voters}`;
  }
  /** #1823: the time left on this node's open polls, now. */
  function pollLeft(node) {
    for (const el of node.querySelectorAll(".poll-left[data-deadline]")) {
      const v = R().pollRemaining(Number(el.dataset.deadline) - (opts.serverNow ? opts.serverNow() : Date.now()));
      if (el.textContent !== v) el.textContent = v;
    }
  }
  // #1823: while an open poll is on screen, its time left is rewritten every second.
  const pollNodes = new Set();
  let pollTick = null;
  function armPolls() {
    const open = pollNodes.size > 0;
    if (open && !pollTick) pollTick = setInterval(() => { for (const n of pollNodes) pollLeft(n); }, 1000);
    else if (!open && pollTick) { clearInterval(pollTick); pollTick = null; }
  }

  function msgNode(html, x, stoppedKeys) {
    const tpl = list.ownerDocument.createElement("template");
    tpl.innerHTML = html;
    const node = tpl.content.firstElementChild;
    decorateCode(node);
    timeLabel(node);
    pollLeft(node);
    if (x) decorateHtmlCards(node, x, stoppedKeys || []);
    if (x) decorateTextCards(node, x);
    if (x?.sourceBadge) opts.senderBadge?.(node.querySelector(".meta .sender"), x);
    if (x?.role === "agent" && typeof opts.previewFile === "function" && Array.isArray(x.previews)) {
      const row = list.ownerDocument.createElement("div"); row.className = "rb-row reply-previews"; row.dataset.trust = "thread-control";
      x.previews.slice(0, 10).forEach((spec, i) => {
        if (!spec || typeof spec.path !== "string") return;
        const button = list.ownerDocument.createElement("button"); button.type = "button"; button.className = "chip-btn"; button.dataset.replyPreview = String(i);
        button.textContent = opts.previewFileLabel?.(spec) || spec.path;
        button.addEventListener("click", () => opts.previewFile(spec, button, msgKey(x))); row.append(button);
      });
      node.querySelector(".body")?.append(row);
    }
    return node;
  }

  let lastCodeWrap = null, htmlCardCount = 0;
  const isWrapped = () => (typeof opts.codeWrap === "function" ? !!opts.codeWrap() : !!(list.classList.contains("wrap-code") || list.closest?.(".wrap-code")));
  /** M-4524: keep every code block's Wrap button aria-pressed in sync with the thread's wrap state. */
  function syncWrap(on = isWrapped(), force = false) {
    const next = !!on;
    if (!force && lastCodeWrap === next) return;
    lastCodeWrap = next;
    const pressed = next ? "true" : "false";
    for (const b of list.querySelectorAll('.codeblock .cb-head [data-act="toggleWrap"]')) b.setAttribute("aria-pressed", pressed);
  }
  // Code blocks: a header (language, Wrap, Copy); a long one is folded until opened. Built from nodes.
  function decorateCode(root) {
    const doc = list.ownerDocument, pressed = isWrapped() ? "true" : "false";
    for (const pre of root.querySelectorAll(".md pre")) {
      const box = doc.createElement("div"); box.className = "codeblock";
      const head = doc.createElement("div"); head.className = "cb-head"; head.setAttribute("data-trust", "thread-control");
      const lang = doc.createElement("span"); lang.className = "cb-lang"; lang.textContent = pre.dataset.lang || "text";
      const wrap = doc.createElement("button"); wrap.type = "button"; wrap.className = "chip-btn"; wrap.dataset.act = "toggleWrap"; wrap.setAttribute("aria-pressed", pressed); wrap.textContent = tr("chat.wrap");
      const copy = doc.createElement("button"); copy.type = "button"; copy.className = "chip-btn"; copy.dataset.act = "copyCode"; copy.textContent = tr("chat.copy");
      head.append(lang, wrap, copy);
      pre.replaceWith(box); box.append(head, pre);
      const lines = R().lineCount(pre.textContent);
      if (lines > R().CODE_FOLD_LINES) {
        box.classList.add("folded");
        const more = doc.createElement("button"); more.type = "button"; more.className = "cb-more"; more.setAttribute("data-trust", "thread-control"); more.dataset.act = "toggleFold";
        more.dataset.lines = String(lines); more.textContent = trf("chat.showAll", lines);
        box.append(more);
      }
    }
  }

  // HTML cards (#1306): each ```html fence of a server-marked agent message gets a card under its code block, and each
  // .html/.htm file it attached gets one under its files (§6.1, Q4). Building a card makes no frame and fetches
  // nothing; Preview does (AgendPreview.start → mountPreview), after reading an attachment's HTML on that click.
  function decorateHtmlCards(node, x, stoppedKeys) {
    const doc = list.ownerDocument;
    const fences = R().htmlFences(x.text);
    for (const ph of node.querySelectorAll(".html-card[data-card]")) {
      const n = Number(ph.dataset.card), fence = fences[n];
      if (!fence) continue;
      ph.textContent = "";
      if (ph.classList.contains("truncated") || !fence.terminated) {
        const note = doc.createElement("div"); note.className = "pv-note"; note.setAttribute("data-trust", "thread-control"); note.textContent = tr("chat.pvTruncated"); ph.append(note);
        continue;
      }
      buildCard(ph, x, `${msgKey(x)}:f${n}`, { n, code: fence.code }, stoppedKeys);
    }
    const atts = Array.isArray(x.attachments) ? x.attachments : [];
    for (const ph of node.querySelectorAll(".html-card[data-att]")) {
      const att = atts.find(a => a && a.id === ph.dataset.att);
      if (!att || !R().isHtmlAttachment(att)) continue;
      ph.textContent = "";
      buildCard(ph, x, `${msgKey(x)}:a${att.id}`, { att: { id: att.id, name: att.name, size: att.size, url: att.url } }, stoppedKeys);
    }
  }
  // #1589: a text attachment (md, csv, json, code, plain) gets a card: Show reads the file once (the same capped,
  // same-origin read as an HTML attachment's) and shows it — Markdown through renderMarkdown (it escapes first), code
  // through the highlighter (escaped), csv as a table and anything else as text, all built with textContent. Nothing in
  // the file is ever run: no frame, no script, no HTML of its own.
  function decorateTextCards(node, x) {
    const atts = Array.isArray(x.attachments) ? x.attachments : [];
    for (const ph of node.querySelectorAll(".text-card[data-att]")) {
      const att = atts.find(a => a && a.id === ph.dataset.att);
      const type = att ? R().attachmentPreviewType(att) : null;
      if (!att || !type || type !== ph.dataset.type) continue;
      buildTextCard(ph, att, type, x);
    }
  }
  function buildTextCard(ph, att, type, x) {
    const doc = list.ownerDocument;
    const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
    ph.textContent = "";
    const head = el("div", "tc-head"); head.setAttribute("data-trust", "thread-control");
    const label = el("span", "tc-label", att.name);
    const show = el("button", "btn btn-sm tc-show", tr("chat.tcShow")); show.type = "button";
    // M-4385: the whole file's raw text (not the 200 lines shown, nor a JSON file as re-indented for reading).
    const copy = el("button", "btn btn-sm tc-copy", tr("chat.copy")); copy.type = "button";
    const dl = el("a", "btn btn-sm tc-dl", tr("chat.tcDownload")); dl.href = R().attachmentUrl(att); dl.setAttribute("download", att.name);
    head.append(label, show, copy);
    // M-2448: a Markdown file opens in the side panel too (the panel reads it, or takes what Show already read).
    const panel = opts.panel || null;
    if (type === "md" && panel && typeof panel.openMarkdown === "function" && x) {
      const toPanel = el("button", "btn btn-sm btn-ghost tc-panel", tr("chat.pvOpenPanel")); toPanel.type = "button";
      toPanel.onclick = () => panel.openMarkdown({ key: `${msgKey(x)}:m${att.id}`, instance: x.instance, msgKey: msgKey(x),
        att: { id: att.id, name: att.name, size: att.size, url: att.url }, sender: x.sender, ts: x.ts, ...(text !== null ? { text } : {}) });
      head.append(toPanel);
    }
    head.append(dl);
    const note = el("div", "pv-note"); note.setAttribute("data-trust", "thread-control");
    const body = el("div", "tc-body"); body.hidden = true;
    ph.append(head, note, body);
    // epoch: advanced when the chat leaves; an action begun before it ends silently (no feedback, no state).
    let text = null, raw = null, reading = 0, reads = 0, all = false, pending = null, epoch = 0, showing = false;
    const draw = () => {
      body.textContent = "";
      const lines = text.split(/\r?\n/);
      const cut = !all && lines.length > TEXT_PREVIEW_LINES;
      const shown = cut ? lines.slice(0, TEXT_PREVIEW_LINES) : lines;
      const src = shown.join("\n");
      // Formatting is built only within TEXT_PREVIEW_NODES: the markup is measured as a string first, never as DOM.
      const plain = () => {
        const pre = el("pre", "tc-pre"), code = el("code", null, src);
        const note = el("div", "pv-note", tr("chat.tcPlain")); note.setAttribute("data-trust", "thread-control");
        pre.append(code); body.append(note, pre);
      };
      if (type === "md") {
        const html = R().renderMarkdown(src);
        if (tagCount(html) > TEXT_PREVIEW_NODES) plain();
        else { const md = el("div", "md"); md.innerHTML = html; body.append(md); }
      } else if (type === "csv" || type === "tsv") {
        const table = csvTable(src, type === "tsv" ? "\t" : ",", el);
        if (table) body.append(table); else plain();
      } else {
        const lang = type === "json" ? "json" : type.startsWith("code:") ? type.slice(5) : "";
        const lit = lang ? R().highlight(src, lang) : null;
        if (lit != null && tagCount(lit) > TEXT_PREVIEW_NODES) plain();
        else {
          const pre = el("pre", "tc-pre"), code = el("code");
          if (lit != null) code.innerHTML = lit; else code.textContent = src;
          pre.append(code); body.append(pre);
        }
      }
      if (cut) {
        const more = el("button", "btn btn-sm tc-more", trf("chat.tcShowAll", lines.length)); more.setAttribute("data-trust", "thread-control"); more.type = "button";
        more.onclick = () => { all = true; draw(); };
        body.append(more);
      }
    };
    // #2053: as an HTML card's read (cardDrop), one still waiting when the chat left is dropped, the card not left Loading.
    // Prism #5140: the dropped read is forgotten too, so a click after coming back reads again (a hung fetch never blocks it).
    cardDrop.set(ph, () => { epoch++; showing = false; if (reading) { reading = 0; pending = null; note.textContent = ""; } });
    // One read for Show and Copy: the file's raw text, or null (the note says why). Only the newest read may settle the card
    // (its text, its note, the shared promise); an older one, dropped or overtaken, resolves null and changes nothing.
    const read = () => {
      if (raw !== null) return Promise.resolve(raw);
      if (pending) return pending;
      const mine = reading = ++reads; note.textContent = tr("chat.pvLoading");
      const current = () => reading === mine;
      const p = loadHtmlAttachment({ id: att.id, name: att.name, size: att.size, url: att.url }, undefined, { ask: TEXT_CARD_MAX, max: TEXT_CARD_MAX }).then((r) => {
        if (!current()) return null;                     // dropped (its chat left meanwhile): a new click reads again
        reading = 0; pending = null;
        if (!r.ok) { note.textContent = r.reason === "over" ? tr("chat.tcOver") : attReason(r.reason); return null; }
        note.textContent = "";
        raw = r.code;
        return raw;
      }, () => {
        if (!current()) return null;
        reading = 0; pending = null; note.textContent = attReason("failed");
        return null;
      });
      pending = p;
      return p;
    };
    show.onclick = async () => {
      if (text !== null) { body.hidden = !body.hidden; show.textContent = tr(body.hidden ? "chat.tcShow" : "chat.tcHide"); return; }
      if (showing) return;                               // Show's own action is single-flight; it joins a read Copy started
      const mine = epoch;
      showing = true;
      try {
        const got = await read();
        if (mine !== epoch) return;                      // dropped with the chat: a newer Show owns the card now
        if (got === null || !ph.isConnected || text !== null) return;   // not read, the card left the page, or drawn meanwhile
        text = got;
        if (type === "json") { try { text = JSON.stringify(JSON.parse(text), null, 2); } catch { /* shown as written */ } }
        draw();
        body.hidden = false; show.textContent = tr("chat.tcHide");
      } finally { if (mine === epoch) showing = false; }
    };
    // The card's own copy: the clipboard write, then its feedback only if the chat has not left since (Prism #5140).
    const copyNow = async (t, mine) => { const ok = await opts.copyText(t); if (mine === epoch) flashCopy(copy, ok); };
    copy.onclick = async () => {
      if (raw !== null) { await copyNow(raw, epoch); return; }
      // Not read yet: the clipboard is handed the read itself (a ClipboardItem of a promise), so the write still belongs to
      // this click when the read takes a moment (Safari refuses a write made after an await). Elsewhere: read, then copy.
      const C = globalThis.ClipboardItem, clip = globalThis.navigator?.clipboard;
      const mine = epoch, got = read();
      if (typeof C === "function" && clip && typeof clip.write === "function" && globalThis.isSecureContext) {
        const blob = got.then((t) => { if (t === null) throw new Error("unread"); return new Blob([t], { type: "text/plain" }); });
        blob.catch(() => { /* observed: the clipboard gets the rejection; a write refused before reading it leaves it unhandled otherwise */ });
        let ok = false;
        try { await clip.write([new C({ "text/plain": blob })]); ok = true; }
        catch { const t = await got; ok = t !== null && mine === epoch && await opts.copyText(t); }   // a write refused for another reason: the usual way, now the text is here
        if (mine === epoch) flashCopy(copy, ok);         // a Copy dropped with the chat says nothing over a newer one
        return;
      }
      const t = await got;
      if (mine !== epoch) return;
      if (t !== null) await copyNow(t, mine); else flashCopy(copy, false);
    };
  }
  /** How many elements an HTML string would build: its opening tags (escaped text has none). */
  function tagCount(html) {
    let n = 0;
    for (let i = html.indexOf("<"); i !== -1; i = html.indexOf("<", i + 1)) { const c = html.charCodeAt(i + 1); if ((c | 32) >= 97 && (c | 32) <= 122) n++; }
    return n;
  }
  /** A csv/tsv as a table: quoted fields ("a, b", "say ""hi""") kept whole; every cell is textContent. */
  function csvTable(src, sep, el) {
    const rows = [];
    let row = [], cell = "", quoted = false;
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (quoted) {
        if (c === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
        else cell += c;
      } else if (c === '"' && cell === "") quoted = true;
      else if (c === sep) { row.push(cell); cell = ""; }
      else if (c === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; }
      else cell += c;
    }
    if (cell !== "" || row.length) { row.push(cell.replace(/\r$/, "")); rows.push(row); }
    // Within the card's budget, or not a table at all (the caller shows it as text).
    let cells = 0;
    for (const r of rows) { cells += r.length; if (r.length > TEXT_PREVIEW_COLUMNS || cells + rows.length > TEXT_PREVIEW_NODES) return null; }
    const table = el("table", "tc-table");
    rows.forEach((r, i) => {
      const tr_ = el("tr");
      for (const v of r) tr_.append(el(i === 0 ? "th" : "td", null, v));
      table.append(tr_);
    });
    const wrap = el("div", "tc-table-wrap"); wrap.append(table);
    return wrap;
  }
  /** Why an attachment's HTML could not be read, for the card's note. */
  const attReason = (reason) => tr(reason === "over" ? "chat.pvAttOver" : reason === "gone" ? "chat.pvAttGone" : "chat.pvAttFailed");
  /** One card: `source` is { n, code } for a fence or { att } for an attachment (its HTML read on the first click). */
  function buildCard(ph, x, key, source, stoppedKeys) {
    const doc = list.ownerDocument;
    const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
    const att = source.att || null;
    let code = att ? null : source.code;
    const head = el("div", "pv-head"); head.setAttribute("data-trust", "thread-control");
    const label = el("span", "pv-label", att ? `${tr("chat.pvHtml")} · ${att.name}` : tr("chat.pvHtml"));
    const run = el("button", "btn btn-sm pv-run", tr("chat.pvPreview")); run.type = "button";
    // #2863: a large file (over 8 MB) is previewed only on this second click, in the card or the panel as first asked.
    const anywayB = el("button", "btn btn-sm pv-anyway", tr("chat.pvAnyway")); anywayB.type = "button"; anywayB.hidden = true;
    const stopB = el("button", "btn btn-sm pv-stop", tr("chat.pvStop")); stopB.type = "button"; stopB.hidden = true;
    // An attachment already has its download link (the file itself) right above the card.
    const dl = att ? null : el("button", "btn btn-sm btn-ghost pv-dl", tr("chat.pvDownload"));
    if (dl) dl.type = "button";
    const panel = opts.panel || null;
    const toPanel = panel ? el("button", "btn btn-sm btn-ghost pv-open", tr("chat.pvOpenPanel")) : null;
    if (toPanel) toPanel.type = "button";
    const menu = el("details", "pv-menu"); menu.setAttribute("data-trust", "preview-menu");
    const sum = el("summary", null, "⋯"); sum.title = tr("chat.pvMenu"); sum.setAttribute("aria-label", tr("chat.pvMenu"));
    const optB = el("button", "chip-btn pv-opt"); optB.type = "button";
    const neverB = el("button", "chip-btn pv-never"); neverB.type = "button";
    menu.append(sum, optB, neverB);
    head.append(label, run, anywayB, stopB, ...(toPanel ? [toPanel] : []), ...(dl ? [dl] : []), menu);
    const note = el("div", "pv-note"); note.setAttribute("data-trust", "thread-control");
    // #1568: the banner, with its "I understand" (hidden until the next sign-in; the frame's border stays).
    const banner = el("div", "pv-banner"); banner.setAttribute("data-trust", "thread-control"); banner.hidden = true;
    const ack = el("button", "btn btn-sm btn-ghost pv-ack", P().bannerAckLabel()); ack.type = "button"; ack.title = P().bannerAckTitle();
    banner.append(el("span", "pv-banner-text", P().banner()), ack);
    const holder = el("div", "pv-holder");
    ph.append(head, note, banner, holder);
    let state = "idle";
    // Reading an attachment: one read per card at a time (a second click while it reads does nothing), and a read
    // whose card was stopped, replaced or left meanwhile is dropped (`reading` moved on, or the card left the page).
    let reading = 0, reads = 0;
    // #2863: where "Preview anyway" runs it ("card" | "panel") and what the card says meanwhile; null: not asked.
    // `tooBig`: over the 50 MB ceiling (listed, or read) — the card says so and offers only the file's download.
    let large = null, largeNote = "", tooBig = !!att && typeof att.size === "number" && att.size > HTML_PREVIEW_MAX;
    const refresh = (reason) => {
      const a = P().availability();
      const going = state === "starting" || state === "running";
      const inPanel = !!panel && panel.shown() === key;   // #1481: the panel shows this block; the card points there
      if (going || reading) large = null;
      if (reason == null && large) reason = largeNote;
      if (reason == null && tooBig) reason = tr("chat.pvAttOver");
      run.hidden = !a.ok || going || inPanel || !!reading || !!large || tooBig;
      anywayB.hidden = !a.ok || !large;
      if (toPanel) toPanel.hidden = inPanel || !!reading || tooBig;
      stopB.hidden = !going && !reading;
      banner.hidden = !going || P().bannerAcked();
      note.textContent = reason != null ? reason : reading ? tr("chat.pvLoading") : going ? (state === "starting" ? tr("chat.pvStarting") : "") : inPanel ? tr("chat.pvInPanel") : a.ok ? "" : a.reason;
      // M-3814: Cloudflare's limit on temporary links — a link to where a fixed preview address is set up.
      if (a.fix && !a.ok && note.textContent === a.reason) { const fix = el("a", "pv-fix", a.fix.label); fix.href = a.fix.href; note.append(" ", fix); }
      optB.textContent = P().optedIn() ? tr("chat.pvDisallow") : tr("chat.pvAllow");
      neverB.textContent = P().never() ? tr("chat.pvNeverUndo") : tr("chat.pvNever");
    };
    /** Over 8 MB: the card asks, and "Preview anyway" runs it where `target` ("card" | "panel") says. */
    const askLarge = (target, reason) => { large = target; largeNote = reason; refresh(reason); };
    /**
     * The HTML, then `then(code)`: at once for a fence or an attachment already read; otherwise read it first — a large
     * one only once `anyway` (its listed size asks before anything is fetched).
     */
    const withCode = async (then, target = "card", anyway = false) => {
      if (code != null) { then(code); return; }
      if (reading) return;
      const mine = reading = ++reads;
      refresh();
      const r = await loadHtmlAttachment(att, undefined, { anyway });
      if (reading !== mine || !ph.isConnected) return;
      reading = 0;
      if (!r.ok && r.reason === "large") { askLarge(target, trf("chat.pvLarge", sizeLabel(r.size))); return; }
      if (!r.ok && r.reason === "over") { tooBig = true; refresh(); return; }
      if (!r.ok) { refresh(attReason(r.reason)); return; }
      code = r.code;
      refresh();
      then(code);
    };
    const ui = { state: (name, reason) => {
      state = name === "starting" || name === "running" ? name : "idle";
      if (name === "large") { askLarge("card", reason || ""); return; }
      large = null; refresh(reason || null);
    } };
    // Nothing is read for Preview on a device that does not allow previews: the button is not even shown there.
    // A Preview click is newer than any Open in panel still reading (#1704): it claims the panel's turn too — and, its
    // own HTML read, starts only if no newer click claimed meanwhile and no preview was started since (the panel's own
    // Preview): a late read never undoes a newer choice. A close is neither, so it does not drop this click.
    const preview = (anyway) => {
      if (!P().availability().ok || reading) return;     // this card already reading: that click stays the one
      const mine = panel ? (panel.claim(), panel.claims()) : 0, started = P().startCount();
      withCode((c) => {
        if ((panel && panel.claims() !== mine) || P().startCount() !== started) { refresh(); return; }
        if (anyway) P().start(key, holder, c, ui, { anyway: true }); else P().start(key, holder, c, ui);
      }, "card", anyway);
    };
    run.onclick = () => preview(false);
    stopB.onclick = () => { if (reading) { reading = 0; refresh(); } else P().stop(key, "stopped", ""); };
    // #1704: this click runs it in the panel, as Preview there would — a running preview moves (it stops here and
    // starts there), an idle one starts there. Whether it can run is the panel's to say: a device that has not allowed
    // previews is offered Allow first (and allowing runs it); where previews are off, nothing runs.
    // An attachment's HTML is read first. The click claims the panel at once, so a newer click (even one still reading)
    // wins: if the panel changed (another click, block, close) or any preview started meanwhile, this one is dropped —
    // a late read never undoes a newer click.
    const openInPanel = (anyway) => {
      if (reading) return;                               // this card already reading: that click stays the one
      if (P().running(key)) P().stop(key, "stopped", "");
      const at = panel.claim(), started = P().startCount();
      withCode((c) => {
        if (panel.version() !== at || P().startCount() !== started) { refresh(); return; }
        large = null; refresh();
        panel.open({ key, instance: x.instance, msgKey: msgKey(x), ...(att ? { att } : { n: source.n }), code: c, sender: x.sender, ts: x.ts, ...(anyway ? { anyway: true } : {}) }, { run: true });
      }, "panel", anyway);
    };
    if (toPanel) toPanel.onclick = () => openInPanel(false);
    anywayB.onclick = () => { const where = large; large = null; if (where === "panel" && toPanel) openInPanel(true); else preview(true); };
    if (dl) dl.onclick = () => opts.download(code);
    ack.onclick = () => P().ackBanner();      // every card and the panel hear it (onChange)
    optB.onclick = () => { menu.open = false; opts.setPreviewOptIn(!P().optedIn()); };
    neverB.onclick = () => { menu.open = false; P().setNever(!P().never()); refreshCards(); };
    cardRefresh.set(ph, refresh);
    htmlCardCount++;
    // #2053: a kept card is shown again later. A read still waiting when its chat left is dropped then: its answer —
    // whenever it comes — starts nothing (no preview, no panel without a new click), and the card is not left Loading
    // (shown again, it is refreshed: refreshCards).
    cardDrop.set(ph, () => { reading = 0; });
    refresh(stoppedKeys.includes(key) ? tr("chat.pvChanged") : null);
  }
  /** Re-read this device's preview choice on every card in this thread. */
  function refreshCards() {
    if (!htmlCardCount) return;
    for (const node of list.querySelectorAll(".html-card[data-card], .html-card[data-att]")) { const f = cardRefresh.get(node); if (f) f(); }
  }

  // Near the bottom (48 px slack): where the READER counts as at the newest message — for the pill and for pinning on scroll.
  const nearBottom = () => R().isNearBottom(scroller.scrollTop, scroller.clientHeight, scroller.scrollHeight);
  // #1584: at the exact bottom — what a pinned view is kept at. The slack is the reader's, not the layout's: a dock that
  // grew by less than 48 px (the working line, a command card, the composer shrinking after a send) used to leave the
  // newest bubble clipped behind it, and the next growth past 48 px put the pill over it.
  const atBottom = () => R().isNearBottom(scroller.scrollTop, scroller.clientHeight, scroller.scrollHeight, 1);
  // M-3272: scrolled back past an unloaded newest end, the pill stays (the live chat is not below what is drawn).
  let drawnRows = [], wouldHide = 0;   // M-4432: the rows as last drawn (list order), and how many the focus rule hides
  function reportJump() { opts.onJump({ show: !nearBottom() || opts.detached?.() === true, unseen }); }
  /**
   * M-4432: whether a row on screen now satisfies `pred` — the rows are in order, so the first one reaching the view is
   * found by halving (a few measurements, whatever the chat holds), then only the rows on screen are read.
   */
  function inView(pred) {
    // The rows as drawn (in the list's order, kept with the draw): halved to the first one reaching the view.
    const rows = drawnRows;
    if (!rows.length) return false;
    const box = scroller.getBoundingClientRect?.(); if (!box) return false;
    const rect = (x) => nodes.get(msgKey(x))?.node?.getBoundingClientRect?.();
    let lo = 0, hi = rows.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; const r = rect(rows[mid]); if (r && r.bottom > box.top) hi = mid; else lo = mid + 1; }
    for (let i = lo; i < rows.length; i++) {
      const r = rect(rows[i]); if (!r || r.top >= box.bottom) break;
      if (pred(rows[i], r)) return true;
    }
    return false;
  }
  function toBottom() { snap(); scroller.scrollTop = scroller.scrollHeight; pinned = true; mark(); }
  /**
   * #2184: a thread's height is rarely a whole number of pixels, and a pinned view's offset is: so each time older messages
   * were drawn above, the whole view moved by the change in that fraction (0.6–0.7 px — the faint jitter of a chat
   * opened cold). A sub-pixel margin above the list keeps the thread's height whole, so the bottom never moves.
   */
  // #2188: one read (the list's box excludes its own margin, so nothing is reset first) and a write only on a change —
  // a reset-then-measure laid a 200-message thread out twice on every pinned draw (2.3 s at 4× CPU on a kept chat).
  let snapped = null;
  function snap() {
    const h = list.getBoundingClientRect().height, f = h - Math.floor(h);
    const want = f > 0.001 && f < 0.999 ? (1 - f) + "px" : "0px";
    if (want !== snapped) { snapped = want; list.style.setProperty("--thread-snap", want); }
  }
  let lastFitWidth = -1;
  // Sizes change without a scroll event (layout after the render, the dock under the thread): while pinned, the view
  // stays flush with the bottom; a reader who scrolled up is never moved.
  // M-4849 W2-10: height-only resizes (composer growing while typing, new messages appending) do not change line wrap, so
  // skip scanning folded status lines when list.clientWidth is positive and unchanged.
  let deferredRender = null, offSlideFlush = null, deferredScrollPin = false, deferredResize = false;
  const clearDeferredSlide = () => { deferredRender = null; deferredScrollPin = false; deferredResize = false; offSlideFlush?.(); offSlideFlush = null; };
  const scheduleSlideFlush = () => {
    if (offSlideFlush) return;
    offSlideFlush = onKbSlideEnd(() => {
      offSlideFlush = null;
      const pending = deferredRender; deferredRender = null;
      const repin = deferredScrollPin; deferredScrollPin = false;
      const refit = deferredResize; deferredResize = false;
      if (disposed || parked) return;
      if (pending) render(pending.msgs, pending.opts);
      if (refit) resized();
      else if (!pending && repin && pinned && !atBottom() && !readerActive()) { toBottom(); mark(); }
    });
  };
  const resized = () => {
    if (isKbSliding()) { deferredResize = true; scheduleSlideFlush(); return; }
    const w = list.clientWidth || 0;
    if (w === 0 || w !== lastFitWidth) { lastFitWidth = w; fitStatus(); }
    if (pinned && !atBottom()) toBottom();
    reportJump();
  };
  /**
   * The user (hmsg-d6ac6dfb): a folded status line whose first two rows fit is plain two lines, no control; one with a
   * row clipped at the width it is drawn at gets its "open" control (`overflows`). Measured in two phases (all reads
   * before any classList writes: M-4849 W2-10) so N folded status lines trigger at most one layout instead of N.
   */
  function fitLines(targets) {
    const writes = [];
    const skipped = [];
    // Phase 1 (reads only)
    for (const m of targets) {
      if (!m || m.isConnected === false) continue;
      const btn = m.querySelector(".st-more");
      if (!btn || btn.dataset.lines) continue;
      const rows = [...m.querySelectorAll(".st-ln")].slice(0, STATUS_FOLD_LINES);
      if (rows[0]?.checkVisibility && !rows[0].checkVisibility({ contentVisibilityAuto: true })) {
        skipped.push(m);
        continue;
      }
      let measured = false, over = false;
      for (const row of rows) {
        if (!row.clientWidth) continue;
        measured = true;
        if (row.scrollWidth > row.clientWidth + 1) over = true;
      }
      if (measured && m.classList.contains("overflows") !== over) writes.push([m, over]);
    }
    // Phase 2 (writes only)
    for (let i = 0; i < writes.length; i++) writes[i][0].classList.toggle("overflows", writes[i][1]);
    return skipped;
  }
  function fitStatus(targets = null) {
    const listTargets = targets ?? list.querySelectorAll(".msg.status-line.folded");
    const skipped = fitLines(listTargets);
    for (let i = 0; i < skipped.length; i++) stale.add(skipped[i]);
    if (stale.size) watchStale();
  }
  /**
   * #4295 review (Prism): a skipped line is measured as soon as it is shown again — the drag ended, or it was scrolled to —
   * by its own check each frame (a style query, no layout) while any is waiting; nothing else is sure to come (the list's
   * size need not change at the release). A line removed meanwhile is dropped. Stops when none waits, or the thread leaves.
   */
  const stale = new Set();
  let staleFrame = null;
  function watchStale() {
    if (staleFrame !== null || disposed || parked || typeof requestAnimationFrame !== "function") return;
    staleFrame = requestAnimationFrame(() => {
      staleFrame = null;
      const pending = [...stale];
      stale.clear();
      const stillSkipped = fitLines(pending);
      for (let i = 0; i < stillSkipped.length; i++) stale.add(stillSkipped[i]);
      if (stale.size) watchStale();
    });
  }
  function unwatchStale() {
    if (staleFrame !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(staleFrame);
    staleFrame = null;
  }
  let ro = typeof ResizeObserver === "function" ? new ResizeObserver(resized) : null;
  if (ro) { ro.observe(list); ro.observe(scroller); }
  // #2158: the reader's own hand on the thread — a wheel, a touch, the scrollbar (a pointer held), a scrolling key
  // outside a text field — and the scroll that follows it until it has been quiet READER_QUIET_MS.
  let inputAt = -Infinity, held = false;
  const touched = () => { inputAt = performance.now(); };
  const hold = (on) => () => { held = on; touched(); };
  const onKey = (ev) => {
    const el = ev.target;
    if (SCROLL_KEYS.has(ev.key) && !(el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || "")))) touched();
  };
  const onScroller = [["wheel", touched], ["touchstart", hold(true)], ["touchend", hold(false)], ["touchcancel", hold(false)], ["pointerdown", hold(true)]];
  const onDocument = [["pointerup", hold(false)], ["pointercancel", hold(false)], ["keydown", onKey]];
  let offBlankTap = null;
  /** Listen for the reader's input on `sc` (and its document: a pointer let go anywhere, a key), or stop. */
  function watchReader(sc, on) {
    const doc = sc.ownerDocument, how = on ? "addEventListener" : "removeEventListener";
    for (const [type, fn] of onScroller) sc[how](type, fn, { passive: true });
    if (doc) for (const [type, fn] of onDocument) doc[how](type, fn, true);
    if (on) { offBlankTap?.(); offBlankTap = installBlankThreadTap(sc); }
    else { offBlankTap?.(); offBlankTap = null; held = false; }
  }
  const readerActive = () => held || performance.now() - inputAt < READER_QUIET_MS;
  watchReader(scroller, true);

  /** Where drawing starts in `msgs`: at the oldest drawn message, or (none yet) the newest THREAD_TAIL. */
  function startIndex() {
    if (!fillingGaps && firstKey !== null && msgs.length && msgKey(msgs[0]) === firstKey) return 0;
    const i = firstKey === null ? -1 : msgs.findIndex((x) => msgKey(x) === firstKey);
    if (fillingGaps && i >= 0) return i;
    // Whatever is drawn stays drawn: the list may have reordered (merged across fleet restarts) or lost its oldest to
    // the cap — so the window starts at the earlier of the oldest drawn key and the first message still drawn.
    const still = nodes.size ? msgs.findIndex((x) => nodes.has(msgKey(x))) : -1;
    const at = [i, still].filter((n) => n >= 0);
    return at.length ? Math.min(...at) : Math.max(0, msgs.length - THREAD_TAIL);
  }
  /** Draw the next chunk of older messages, keeping the reader where they were; then the next, until all are drawn. */
  function grow() {
    growTimer = growFrame = null;
    if (disposed || parked) return;       // the chat left: nothing more is drawn (a kept one fills in when shown again)
    const at = startIndex();
    if (at <= 0) return;
    firstKey = msgKey(msgs[Math.max(0, at - THREAD_CHUNK)]);
    const anchor = fillingGaps && !pinned ? screenAnchor() : null;
    const fromBottom = scroller.scrollHeight - scroller.scrollTop;
    draw({ older: true });                // drawn above the reader: never "new below" (render alone counts those)
    if (pinned) toBottom();
    else if (anchor) { scroller.scrollTop += anchor.node.getBoundingClientRect().top - anchor.at; mark(); }
    else { scroller.scrollTop = scroller.scrollHeight - fromBottom; mark(); }
    scheduleGrow();
    askOlder();                           // M-4432: drawn down to the oldest held, still nothing to scroll (focus on)
  }
  /** After the next frame has painted (the click's own frame stays light), draw a chunk more. */
  function scheduleGrow() {
    if (growTimer !== null || growFrame !== null || startIndex() <= 0) return;
    const later = () => { growFrame = null; growTimer = setTimeout(grow, 0); };
    if (typeof requestAnimationFrame === "function") growFrame = requestAnimationFrame(later); else later();
  }
  /** Everything drawn now (a remembered scroll position, a message to show that is not drawn yet). */
  function growAll() {
    if (startIndex() <= 0) return;
    if (growFrame !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(growFrame);
    if (growTimer !== null) clearTimeout(growTimer);
    growTimer = growFrame = null;
    firstKey = msgs.length ? msgKey(msgs[0]) : null;
    draw({ older: true });
  }

  /**
   * M-3272: the first message on screen and where it is, before a page of scroll-back changes what is held (a page
   * appended below, the oldest unloaded above) — after it, the reader is put back where that message was on screen.
   * Measured on screen (getBoundingClientRect), so a browser that anchored the scroll itself is not moved twice.
   */
  function screenAnchor() {
    // A cold open mounts the tail first. Walk in display order, since the first mounted row
    // may be below the viewport while Show all fills gaps beneath the reader.
    let anchor = null;
    inView((x, rect) => {
      anchor = { node: nodes.get(msgKey(x)).node, at: rect.top };
      return true;
    });
    return anchor;
  }
  const sameMentionLabels = (a, b) => {
    if (a === b) return true;
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  };
  let lastRenderedMsgs = null, lastRenderedMentionLabels = null, lastRenderedFocusOn = false, lastHasDynamic = false;
  /** Draw `next` (this instance's messages). `restore`: the scroll position to return to (null = the bottom). */
  function render(next, renderOpts = {}) {
    if (disposed) return false;
    // M-6012: defer streaming text, tool-history and new-bubble DOM mutations while a keyboard slide is animating;
    // apply the latest snapshot in one go when the slide ends.
    if (isKbSliding() && !parked && nodes.size > 0) {
      const keepRestore = deferredRender?.opts && "restore" in deferredRender.opts && !("restore" in renderOpts)
        ? { ...renderOpts, restore: deferredRender.opts.restore } : renderOpts;
      deferredRender = { msgs: next, opts: keepRestore };
      scheduleSlideFlush();
      return pinned;
    }
    // M-3272: `keep` — a page of scroll-back: never pulled to the bottom (a page appended below the reader is read, not
    // skipped), the reader kept where they were.
    const stick = !renderOpts.keep && (pinned || nearBottom());
    // M-4432: `refilter` — the same rows through another filter (focus on or off): the reader stays where they were, and
    // what comes back is not new (never counted as unseen).
    const anchor = renderOpts.keep || (renderOpts.refilter && !stick) ? screenAnchor() : null;
    msgs = next || [];
    if (!msgs.length) {
      clearMotion();
      for (const v of nodes.values()) { stopIn(v.node); v.handle?.unmount(); }
      nodes.clear(); pollNodes.clear(); outgoingKeys.clear(); rovingNode = null;
      drawnRows = []; wouldHide = 0;      // M-4432: nothing drawn, nothing hidden — said to the page below (reportJump)
      firstKey = null; fillingGaps = false;
      lastRenderedMsgs = null; lastRenderedMentionLabels = null; lastRenderedFocusOn = false; lastHasDynamic = false; htmlCardCount = 0;
      armDay(); armPolls();
      list.textContent = "";
      opts.onEmpty(true);
      reportJump();
      return;
    }
    opts.onEmpty(false);
    // W2-11: exact warm reattach fast path — only on parked-thread reattach (`"restore" in renderOpts`) when no
    // external live-lookup renderer (`opts.taskRefs`) is active, the store's projected view array and mention labels are
    // identical, and no row carries dynamic buttons/polls/outgoing state: the parked DOM is already current.
    const curFocus = focusOn();
    const curMentions = opts.mentionLabels?.();
    const reattach = "restore" in renderOpts && !opts.taskRefs;
    if (reattach && msgs === lastRenderedMsgs && drawnRows.length > 0 && !renderOpts.refilter && !renderOpts.liveSteps
      && !curFocus && !lastRenderedFocusOn && !lastHasDynamic && !outgoingKeys.size && !pollNodes.size
      && sameMentionLabels(curMentions, lastRenderedMentionLabels)
      && !(renderOpts.restore != null && startIndex() > 0)) {
      { const day = dayKey(); if (day !== labelled) relabel(day); }
      armDay(); armPolls();
      const w = list.clientWidth || 0;
      if (w && w !== lastFitWidth) { lastFitWidth = w; fitStatus(); }
      const startAfter = startIndex();
      if (startAfter > 0) scheduleGrow();
      if ("restore" in renderOpts) {
        unseen = 0;
        if (renderOpts.restore == null) toBottom();
        else { scroller.scrollTop = renderOpts.restore; pinned = nearBottom(); mark(); }
      } else if (stick) toBottom();
      askOlder();
      reportJump();
      return;
    }
    // M-4708: Show all can restore hundreds of folded messages. Paint the tail first, as on a cold
    // open, but keep the mounted replies. A reader above the bottom needs the full range for anchoring.
    if (curFocus) fillingGaps = false;
    else if (renderOpts.refilter && stick && wouldHide > THREAD_CHUNK) {
      firstKey = msgKey(msgs[Math.max(0, msgs.length - THREAD_TAIL)]);
      fillingGaps = true;
    }
    // A position to return to that is not the bottom needs the messages above it: all of them, at once (as before).
    if ("restore" in renderOpts && renderOpts.restore != null) firstKey = msgKey(msgs[0]);
    const added = draw({ liveSteps: renderOpts.liveSteps, reattach });
    lastRenderedMsgs = msgs;
    lastRenderedMentionLabels = curMentions;
    lastRenderedFocusOn = curFocus;
    const startAfter = startIndex();
    if (firstKey === null || startAfter > 0) { firstKey = msgKey(msgs[startAfter]); scheduleGrow(); }
    if ("restore" in renderOpts) {
      unseen = 0;
      if (renderOpts.restore == null) toBottom();
      else { scroller.scrollTop = renderOpts.restore; pinned = nearBottom(); mark(); }
    } else if (stick) toBottom();
    else if (anchor) {
      if (anchor.node.isConnected !== false) { const d = (anchor.node.getBoundingClientRect?.().top ?? anchor.at) - anchor.at; if (d) scroller.scrollTop += d; }
      pinned = false; mark();
    } else if (!renderOpts.refilter) unseen += added;
    askOlder();
    reportJump();
  }
  function focusOn() { return !!opts.focus?.on?.(); }
  const noOverflow = () => scroller.scrollHeight <= scroller.clientHeight + 1;
  /**
   * M-4432: focus on, every held row drawn, and nothing left to scroll — the older page is asked for here (no scroll can
   * ask), until the thread overflows or there is no more. On a later tick: a page that just came is drawn from inside the
   * store's own load (still busy then), and the next ask must come after it.
   */
  let olderAsk = null;
  function askOlder() {
    if (olderAsk !== null || !focusOn() || !opts.onTop) return;
    olderAsk = setTimeout(() => {
      olderAsk = null;
      if (disposed || parked || !focusOn() || startIndex() > 0) return;
      if (noOverflow()) opts.onTop({ fill: true });   // not the reader's own scroll: M-6005
    }, 0);
  }
  /** Put the messages from startIndex() on in the list (nodes reused when unchanged). Returns how many are new. */
  function draw(drawOpts) {
    // AGEND-181: activity rows (a turn's thinking and tool steps above its reply) are drawn only when the page gave a
    // way to (opts.activity) — never part of a message: not copied, replied to, counted as unread or reached by ↑/↓.
    // M-4432: a focus mode (opts.focus: its rule, and whether it is on) keeps only what is for the person — filtered here,
    // once per pass, so the kept nodes (and their html) are reused as they are and a hidden row costs nothing to bring
    // back. How many it would hide is counted here too, for the page (never on a scroll).
    const focusOn = !!opts.focus?.on?.(), forPerson = opts.focus?.rule;
    const start = startIndex();
    if (!start) fillingGaps = false;
    let hidden = 0, earlier = 0;
    let shown = [];
    for (let i = forPerson ? 0 : start; i < msgs.length; i++) {
      const x = msgs[i];
      if (x.role === "activity" && !opts.activity) continue;
      if (forPerson && !forPerson(x)) { hidden++; if (focusOn) continue; }
      if (i < start) {
        if (focusOn) earlier++;
        else if (!fillingGaps || !nodes.has(msgKey(x))) continue;
      }
      shown.push(x);
    }
    wouldHide = hidden;
    // An older page used to spend one frame per chunk even when Focus hid the entire page.
    // Consume a sparse prefix now, leaving dense histories on the normal bounded draw path.
    if (focusOn && start) {
      if (hidden && earlier <= THREAD_CHUNK) firstKey = msgKey(msgs[0]);
      else shown = shown.slice(earlier);
    }
    const keep = new Set(shown.map(msgKey));
    drawnRows = shown;
    for (const [k, v] of nodes) if (!keep.has(k)) {
      if (v.x?.clientId && v.node.matches?.(GOING)) { wentOut.add(v.x.clientId); if (wentOut.size > 50) wentOut.delete(wentOut.values().next().value); }
      const sa = settling.get(k); if (sa) { sa.cancel(); settling.delete(k); }
      pollNodes.delete(v.node); outgoingKeys.delete(k); stale.delete(v.node);
      if (rovingNode === v.node) rovingNode = null;
      stopIn(v.node); v.handle?.unmount(); v.node.remove(); nodes.delete(k);
    }
    const mentionLabels = opts.mentionLabels?.();
    const newFolded = [];
    let prev = null, added = 0, hasDynamic = false;
    for (const x of shown) {
      const key = msgKey(x);
      let have = nodes.get(key);
      if (x.role === "activity") {
        hasDynamic = true;
        // One node for the life of the group (a live turn, then the reply it becomes): its island is updated in place,
        // so what the reader opened stays open and nothing remounts or jumps.
        if (!have) {
          const node = list.ownerDocument.createElement("div");
          node.className = "activity-row";
          have = { html: "activity", node, x, handle: opts.activity.mount(node, x.group) };
          nodes.set(key, have);
        } else if (have.x !== x) { have.x = x; have.handle.update(x.group, drawOpts.liveSteps); }
        const want = prev ? prev.nextSibling : list.firstChild;
        if (have.node !== want) list.insertBefore(have.node, want);
        prev = have.node;
        continue;
      }
      if (x.buttons || x.outgoing || x.secretRequest) hasDynamic = true;
      // Filling in older messages or warm-reattaching an identical non-interactive row: node is already current — skip msgHtml().
      if (have && have.x === x && (drawOpts.older || (drawOpts.reattach && !x.buttons && !x.outgoing && !x.secretRequest && sameMentionLabels(have.mentionLabels, mentionLabels)))) {
        const want = prev ? prev.nextSibling : list.firstChild;
        if (have.node !== want) { if (have.node.parentNode === list) stopIn(have.node); list.insertBefore(have.node, want); }
        prev = have.node;
        continue;
      }
      const html = msgHtml(x, mentionLabels);
      if (!have || have.html !== html || (x.clientId && have.x.clientId !== x.clientId && entering.has("out:" + x.clientId))) {
        const stopped = have ? stopIn(have.node) : [];
        if (have) { pollNodes.delete(have.node); stale.delete(have.node); if (rovingNode === have.node) rovingNode = null; }
        const node = msgNode(html, x, stopped);
        const wasGoing = have ? !!have.node.matches?.(GOING) : !!(x.clientId && wentOut.has(x.clientId));
        if (x.clientId) wentOut.delete(x.clientId);
        // Adopt and connect the new node into `list` before starting or retargeting animations so Web Animations bind to the live document timeline.
        if (have) have.node.replaceWith(node);
        else { added++; list.insertBefore(node, prev ? prev.nextSibling : list.firstChild); }
        have = { html, node, x, mentionLabels }; nodes.set(key, have);
        if (entering.size) {
          const sent = x.role === "user" && x.clientId;
          const anim = entering.get(sent ? "out:" + x.clientId : key);
          if (anim?.effect) anim.effect.target = entryTarget(node, sent || opts.isUser(x));
        }
        if (node.querySelector(".poll-left[data-deadline]")) pollNodes.add(node);
        if (node.classList?.contains("status-line") && node.classList.contains("folded")) newFolded.push(node);
        if (wasGoing && !node.matches?.(GOING) && !node.classList.contains("out-failed")) settle(node, key);
        else if (settling.has(key)) { const a = settling.get(key), t2 = settleTarget(node); if (a.effect && t2) a.effect.target = t2; }
      } else { have.x = x; have.mentionLabels = mentionLabels; }   // M-4381: its label is written when the node is made, and again when the day moves (below)
      if (x.outgoing && x.files && x.files.length) outgoingKeys.add(key); else outgoingKeys.delete(key);
      // A preceding post can change without changing this one. Keep previews mounted.
      if (x.roomMessage) have.node.classList.toggle("hub-continuation", x.hubContinuation === true);
      const want = prev ? prev.nextSibling : list.firstChild;
      // A node already in the list is being moved: its preview stops first. A new node (still in its template) has none.
      if (have.node !== want) { if (have.node.parentNode === list) stopIn(have.node); list.insertBefore(have.node, want); }
      prev = have.node;
    }
    lastHasDynamic = hasDynamic;
    { const day = dayKey(); if (day !== labelled) relabel(day); }
    armDay();
    armPolls();
    rove();
    progress();
    const w = list.clientWidth || 0;
    if (w === 0 || w !== lastFitWidth) { lastFitWidth = w; fitStatus(); }
    else if (newFolded.length) fitStatus(newFolded);
    return added;
  }
  /**
   * #2272 (review): one message in the thread is in the Tab order — the last one focused while it is still drawn, else
   * the newest; ↑/↓ move between messages (chat-msg-actions.js). The rest are -1, so Tab passes the thread in one step.
   */
  let roving = null, rovingNode = null;
  function rove(key) {
    if (key !== undefined) roving = key;
    let at = roving && nodes.has(roving) ? nodes.get(roving).node : null;
    if (at && !at.dataset?.key) at = null;
    if (!at) {
      for (let i = drawnRows.length - 1; i >= 0; i--) {
        const n = nodes.get(msgKey(drawnRows[i]))?.node;
        if (n && n.dataset?.key) { at = n; break; }
      }
    }
    if (rovingNode && rovingNode !== at) rovingNode.setAttribute("tabindex", "-1");
    if (at && at.getAttribute("tabindex") !== "0") at.setAttribute("tabindex", "0");
    rovingNode = at;
  }

  // M-6009: phone keyboard opening collapses chrome above the composer, growing .scroller (clamping scrollTop down)
  // before a reply bar or composer re-measure slightly shrinks it in the same turn. Scope the growth re-pin strictly
  // to an active phone keyboard transition so non-keyboard view growth and explicit reveal() jumps never snap back.
  const kbTransition = () => {
    const sh = scroller.closest?.(".shell");
    const panel = scroller.closest?.(".p-chat");
    return !!(sh && (sh.classList?.contains("kb-open") || sh.hasAttribute?.("data-kb-still") || sh.hasAttribute?.("data-kb-opening") || sh.hasAttribute?.("data-kb-closing")))
      || !!panel?.hasAttribute?.("data-kb-slim")
      || !!scroller.parentNode?.querySelector?.(".dock:is([data-kb-lifted], [data-kb-dropping])");
  };

  function onScroll() {
    // #2158: the thread got shorter under a pinned view (text settling on a cold load, a card) and the browser clamped
    // scrollTop to its new end — for the view as tall as it was then; the view got shorter too before WebKit sent that
    // clamp's scroll event (it comes before the ResizeObserver). A view resting exactly at the bottom of the view as it
    // was at the last mark, with no hand of the reader's on the thread, was put there by the browser: still pinned, back
    // at the bottom. Geometry alone can't tell (a reader's move up by the dock's growth lands there too): any input of
    // theirs, and the scroll after it, is theirs and unpins as before. The page's own scrolls (reveal) have no input but
    // don't land there.
    const reader = readerActive();
    if (reader) touched();                // the reader's scroll goes on (smooth, momentum): still theirs while it does
    else if (isKbSliding()) { if (pinned && !atBottom()) { deferredScrollPin = true; scheduleSlideFlush(); } return pinned && opts.detached?.() !== true ? null : scroller.scrollTop; }
    else if (pinned && !atBottom() && (Math.abs(scroller.scrollHeight - lastView - scroller.scrollTop) <= 1 || (kbTransition() && lastView > 0 && scroller.clientHeight > lastView && scroller.scrollTop < lastTop))) toBottom();
    const bottom = nearBottom(), top = scroller.scrollTop;
    // #2087: pinned only at the exact bottom — a reader still wheeling through the last 48 px was pinned there, so
    // the next resize (a picture, a card, the dock) pulled the view the rest of the way down under them. Near the bottom
    // still counts for a new message (render follows it) and for the pill; nothing else moves a view the reader moves.
    if (atBottom()) pinned = true;
    else if (top < lastTop) pinned = false;
    mark();
    if (bottom) unseen = 0;
    reportJump();
    // M-3272: older messages only at the very top, once everything held is drawn (no prefetch); the newest end, unloaded
    // while scrolled back, again at the very bottom.
    // Nothing to scroll: the browser put a thread that Focus made shorter at its top, the reader didn't (M-6005).
    if (top <= 1 && startIndex() <= 0) opts.onTop?.({ fill: noOverflow() });
    if (atBottom() && opts.detached?.() === true) opts.onBottom?.();
    return bottom && opts.detached?.() !== true ? null : scroller.scrollTop;
  }
  function jumpLatest() { toBottom(); unseen = 0; reportJump(); }
  /** Show one message (the panel's "from …" link, #1481): scrolled into view and briefly marked. */
  function reveal(key) {
    if ((fillingGaps || !nodes.has(key)) && msgs.some((x) => msgKey(x) === key)) growAll();     // an older message not drawn yet
    const have = nodes.get(key); if (!have) return false;
    touched();
    if (typeof have.node.scrollIntoView === "function") have.node.scrollIntoView({ block: "center" });
    pinned = atBottom();
    mark();
    have.node.classList.add("flash");
    setTimeout(() => { have.node.classList.remove("flash"); }, 1600);
    return true;
  }

  async function copyFrom(button, text) { flashCopy(button, await opts.copyText(text)); }
  /** A copy button says how it went for a moment: Copied / Copy failed (an icon button in its title). */
  function flashCopy(button, ok) {
    if (button.classList.contains("icon-only")) {
      button.classList.add(ok ? "done" : "fail");
      button.title = ok ? tr("chat.copied") : tr("chat.copyFailed"); button.setAttribute("aria-label", button.title);
      setTimeout(() => { button.classList.remove("done", "fail"); button.title = tr("chat.copyMessage"); button.setAttribute("aria-label", button.title); }, 1200);
      return;
    }
    const was = button.dataset.label || button.textContent; button.dataset.label = was;
    button.textContent = ok ? tr("chat.copied") : tr("chat.copyFailed");
    setTimeout(() => { button.textContent = was; }, 1200);
  }
  /**
   * A chat image: a plain left click (or Enter on it) shows it in the page — M-3210: every image in this chat's thread,
   * in message order, from the one clicked (it was this message's alone). With a modifier key the link does what the browser does (a new tab, a new window, a download); a middle
   * click is not a click event at all. True when it was an image (whether or not it opened).
   */
  function onImageClick(e) {
    const img = e.target && e.target.closest ? e.target.closest("a.att-img") : null;
    if (!img || !list.contains(img)) return false;
    if (opts.openImage && !e.defaultPrevented && (e.button ?? 0) === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
      const links = [...list.querySelectorAll("a.att-img")];
      if (opts.openImage(links.length ? links : [img], img)) e.preventDefault();
    }
    return true;
  }
  /** The thread's own buttons (Copy, Wrap, fold), delegated from the thread element. */
  function onClick(e) {
    if (onImageClick(e)) return;
    const el = e.target && e.target.closest ? e.target.closest("[data-act]") : null;
    if (!el || !list.contains(el)) {
      // A folded status line opens by a click on its text too (not on a link in it); its button is the keyboard's way.
      const text = e.target && e.target.closest ? e.target.closest(".msg.status-line.folded.overflows .st-text") : null;
      const btn = text && !e.target.closest("a") ? text.parentNode.querySelector(".st-more") : null;
      if (btn && list.contains(btn)) onClick({ target: btn });
      return;
    }
    const act = el.dataset.act;
    if (act === "copyMsg") { const x = messageOf(el.dataset.arg); if (x) copyFrom(el, x.text); }
    else if (act === "showReceipt") opts.notice?.(tr("chat.consumedMark"), true);
    else if (act === "openReview") opts.openReview?.();
    else if (act === "copyCode") { const pre = el.closest(".codeblock")?.querySelector("pre"); if (pre) copyFrom(el, pre.textContent); }
    else if (act === "statusAction") opts.statusAction?.(el.dataset.arg);
    else if (act === "subTopic") void opts.subTopicAction?.(el.dataset.arg, el);   // M-4350 PR 2: a sub-topic card's button
    else if (act === "toggleFold") {
      const box = el.closest(".codeblock, .msg.status-line"); if (!box) return;
      const folded = box.classList.toggle("folded");
      if (box.classList.contains("status-line")) {
        // A status line's own label: short at the end of line 2 while folded, its full name for a screen reader.
        el.setAttribute("aria-expanded", folded ? "false" : "true");
        el.setAttribute("aria-label", !folded ? tr("chat.showLess") : el.dataset.lines ? trf("chat.showAll", el.dataset.lines) : tr("chat.showMore"));
        el.textContent = !folded ? tr("chat.showLess") : el.dataset.lines ? trf("chat.showAllShort", el.dataset.lines) : tr("chat.showMoreShort");
        return;
      }
      el.textContent = !folded ? tr("chat.showLess") : el.dataset.lines ? trf("chat.showAll", el.dataset.lines) : tr("chat.showMore");
    } else if (act === "toggleWrap") { opts.toggleWrap(); syncWrap(); }
    else if (act === "replyButton") {
      const m = /^([0-9a-f]{32}):(\d{1,2})$/.exec(el.dataset.arg || "");
      if (m && opts.clickReplyButton) opts.clickReplyButton(m[1], Number(m[2]));
    } else if (act === "secretAnswer") {
      const request = msgs.find(x => x.role === "agent" && x.secretRequest?.id === el.dataset.arg)?.secretRequest;
      if (request?.state === "open") opts.openSecretRequest?.(request);
    } else if (act === "showButtons") { const x = msgs.find(y => y.buttons && y.buttons.id === el.dataset.arg); if (x) reveal(msgKey(x)); }
    else if (act === "reply") { const x = messageOf(el.dataset.arg); if (x) opts.startReply?.(x); }
    else if (act === "sendNow") opts.sendNow?.(el.dataset.arg);                       // #3731: a waiting message, interjected now
    else if (act === "reactPick") openPicker(el);
    else if (act === "reactAdd") { closePicker(true); reactFrom(el, true); }                       // a quick pick: mine added
    else if (act === "reactToggle") reactFrom(el, el.getAttribute("aria-pressed") !== "true");      // a chip: mine on or off
    else if (act === "jumpQuote") void jumpTo(el.dataset.arg);
    else if (act === "resend") opts.resendMessage?.(el.dataset.arg);
    else if (act === "retryOut") opts.retryOutgoing?.(el.dataset.arg);                 // a failed send, again
    else if (act === "putBackOut") opts.putBackOutgoing?.(el.dataset.arg);              // back in the composer, to change it
    else if (act === "deleteOut") opts.deleteOutgoing?.(el.dataset.arg);
    else if (act === "cancelOut") opts.cancelOutgoing?.(el.dataset.arg);                // abort an uploading send
  }
  /**
   * #2272: show the message a reply quotes, flashed — drawn now, or after the chat reads back the longest history the
   * server keeps; otherwise it says it is no longer there.
   */
  async function jumpTo(key, { onGone } = {}) {
    if (typeof key !== "string" || !key) return false;
    if (reveal(key) || unhide(key)) return true;
    // #5135 review: this jump's own token — the lookup holds what it read until the quote is shown or given up, here.
    const own = {};
    const found = opts.findQuoted ? await opts.findQuoted(key, own) : false;
    if (found && (reveal(key) || unhide(key))) { opts.quoteSettled?.(own, true); return true; }
    if (found) opts.quoteSettled?.(own, false);
    // M-3271: a pin's jump shows the copy it kept instead of the notice (onGone).
    if (typeof onGone === "function") onGone(); else opts.notice?.(tr("chat.replyGone"));
    return false;
  }
  /** M-4432: a held row the focus mode hides: the page turns focus off (onUnhide) and it is shown. */
  function unhide(key) {
    if (!focusOn() || !opts.focus?.rule || !opts.focus.onUnhide) return false;
    const x = msgs.find((y) => msgKey(y) === key);
    if (!x || opts.focus.rule(x)) return false;
    opts.focus.onUnhide();
    return reveal(key);
  }
  /** #2272: a drawn message's row (for the message menu and gestures), or undefined. */
  /** M-5444: a row of the device's own copy is there to read only: no menu, reply, pin or share until the server's row takes its place. */
  function messageOf(key) { const x = nodes.get(key)?.x ?? msgs.find(y => msgKey(y) === key); return x?.kept ? undefined : x; }

  /** The thread goes (the chat left, or another instance opened): every preview in it stops first. */
  /**
   * #2053: kept for a later visit — the chat left as it always did (every preview stops: "leave"), but its drawn nodes
   * stay. Nothing of it runs meanwhile: no timer (day labels, polls, filling in), no size observer; the
   * caller drops its subscriptions. Shown again: attach, then render — only what changed is drawn.
   */
  function park() {
    clearDeferredSlide();
    closePicker();
    parked = true;
    if (olderAsk !== null) { clearTimeout(olderAsk); olderAsk = null; }
    clearMotion();
    watchReader(scroller, false);
    if (P()) P().stopAll("leave");
    for (const node of list.querySelectorAll(".html-card[data-att], .text-card[data-att]")) { const f = cardDrop.get(node); if (f) f(); }
    if (ro) { ro.disconnect(); ro = null; }
    unwatchStale();
    if (growFrame !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(growFrame);
    if (growTimer !== null) clearTimeout(growTimer);
    growTimer = growFrame = null;
    if (offDay) { offDay(); offDay = null; }
    if (pollTick) { clearInterval(pollTick); pollTick = null; }
  }
  /** In view in `sc` (the view's scroller): sizes watched there from now on; the caller restores the position. */
  function attach(sc) {
    if (!parked) watchReader(scroller, false);   // moved from the scroller it was made with
    parked = false;
    scroller = sc;
    watchReader(sc, true);
    if (ro) ro.disconnect();
    ro = typeof ResizeObserver === "function" ? new ResizeObserver(resized) : null;
    if (ro) { ro.observe(list); ro.observe(sc); }
    syncWrap();
  }
  /** `own`: only this thread's previews stop (a thread let go while another chat is in view); else every one, as leaving. */
  function dispose(own = false) {
    clearDeferredSlide();
    closePicker();
    disposed = true;
    lastRenderedMsgs = null; lastRenderedMentionLabels = null; lastRenderedFocusOn = false; lastHasDynamic = false; htmlCardCount = 0; lastCodeWrap = null;
    if (olderAsk !== null) { clearTimeout(olderAsk); olderAsk = null; }   // M-4432
    clearMotion();
    if (!parked) watchReader(scroller, false);
    if (ro) ro.disconnect();
    unwatchStale(); stale.clear();
    if (P()) { if (own) P().stopIn(list); else P().stopAll("leave"); }
    // W2-11 (P7g): release decoded Hub no-store inline image buffers on disposal.
    if (typeof list.querySelectorAll === "function") {
      for (const img of list.querySelectorAll('img[src*="/hub/v1/"]')) img.removeAttribute("src");
    }
    for (const v of nodes.values()) v.handle?.unmount();
    nodes.clear(); pollNodes.clear(); outgoingKeys.clear(); rovingNode = null;
    armDay();
    armPolls();
  }

  /** M-3127: open the quick reaction picker under message `key` (its Add reaction button) — the message menu's React; false when none. */
  function pickReaction(key) {
    const node = nodes.get(key)?.node, button = node && node.querySelector('[data-act="reactPick"]');
    if (!button) return false;
    openPicker(button); return true;
  }
  return { render, enter, progress, syncWrap, onScroll, onClick, jumpLatest, reveal, jumpTo, messageOf, rove, refreshCards, park, attach, dispose, nodes, pickReaction, inView, get unseen() { return unseen; }, get hiddenCount() { return wouldHide; } };
}
