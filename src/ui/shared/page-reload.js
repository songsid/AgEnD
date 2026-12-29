// M-4381 PR2 (leader 12-12, run-4 proposal): the page reloads only when it can't be trusted — a new version, a gap its
// catch-up couldn't repair — never on a timer. A reload never drops what the person was writing: each composer's unsent
// text goes to this tab's sessionStorage just before the reload and comes back after it, to the same signed-in session
// only (registerDraftSource: a new sign-in, or another person, never gets it); that copy is read once, as the page
// loads, and removed at once, so nothing stale can come back later. Files can't be kept that way: a reload the person
// asks for with files attached asks first; a quiet one never happens then.
import { register, t } from "./app-i18n.js";
import { confirmDialog } from "./ui-confirm.js";
import { toast } from "./ui-toast.js";

register("pageReload", {
  en: {
    updated: "Updated to the latest version.",
    caughtUp: "Reloaded to catch up on what you missed.",
    filesQuestion: "Reloading removes the files you attached. Reload now?",
    messagesQuestion: "Reloading removes messages that weren't sent. Reload now?",
    reload: "Reload",
    later: "Later",
    notKept: "Your unsent text can't be kept right now, so the page wasn't reloaded.",
    stillSending: "A message is still sending. Reload once it's sent.",
  },
  "zh-TW": {
    updated: "已更新到最新版本。",
    caughtUp: "已重新載入，補上你錯過的內容。",
    filesQuestion: "重新載入會移除你附加的檔案。要現在重新載入嗎？",
    messagesQuestion: "重新載入會移除沒有送出的訊息。要現在重新載入嗎？",
    reload: "重新載入",
    later: "稍後",
    notKept: "目前無法保留你未送出的文字，所以沒有重新載入。",
    stillSending: "還有訊息正在送出，送出後再重新載入。",
  },
});

export const RELOAD_KEY = "agend.reload.v1";
const NOTICES = { version: "pageReload.updated", gap: "pageReload.caughtUp" };

/**
 * A composer that keeps unsent work: `id` (one per kind), `save()` → what to keep (JSON; null for nothing),
 * `restore(saved)`, `unsent()` → { text, files } — whether it holds text, and files (attached or uploading) — and
 * `who()` → who it is kept for (a string, or a promise of one; null: unknown), and optionally `whoNow()` — the same,
 * read as it saves, for a composer whose person can change while the page stays (the Hub's sign-in), and `aside: true`: its
 * text is also set aside while the page is in the background (M-5148, below). #5160 leader: kept text comes back only
 * to the same signed-in person — stored with that `who`, and handed back only when `who()` on the next page is the same;
 * otherwise (another person, a new sign-in, nobody known) it is dropped.
 */
const sources = new Map();
let carried = null;   // what the reload carried for sources not registered yet: read once from storage, then removed
let cameFor = null;   // the reason this page was quietly reloaded for: never quietly again for the same one (no loop)
let cameForBuild = null;   // M-5831: …and the build, where the reload named one (the Hub): only that build is never again

function storage() { try { return globalThis.sessionStorage || null; } catch { return null; } }

/** As the page loads: what the last reload in this tab carried, taken out of storage at once. */
export function takeCarried() {
  const st = storage();
  let raw = null;
  try { raw = st?.getItem(RELOAD_KEY) ?? null; st?.removeItem(RELOAD_KEY); } catch { /* storage blocked */ }
  let v = null;
  try { v = raw ? JSON.parse(raw) : null; } catch { v = null; }
  carried = v && typeof v === "object" ? { drafts: v.drafts && typeof v.drafts === "object" ? v.drafts : {}, notice: typeof v.notice === "string" ? v.notice : null, build: typeof v.build === "string" ? v.build : null, from: snapshotId(v) } : null;
  cameFor = carried?.notice ?? null;
  cameForBuild = carried?.build ?? null;
  return carried;
}

// Read as this module loads (the app's first modules), before any composer joins.
takeCarried();

/** A composer joins; what the reload carried for it is handed over once. */
export function registerDraftSource(source) {
  const entry = { source, who: null };
  sources.set(source.id, entry);
  const whoNow = Promise.resolve().then(() => source.who()).then((w) => (typeof w === "string" && w ? w : null), () => null);
  void whoNow.then((w) => { entry.who = w; });
  entry.whoReady = whoNow;
  const saved = carried?.drafts?.[source.id];
  if (saved !== undefined) handOver(entry, saved, carried.from);
  if (source.aside === true) { holdAside(); void takeAside(entry); }
  return () => { if (sources.get(source.id) === entry) sources.delete(source.id); };
}

/**
 * Held in `carried` (and carried on by a reload) until the composer's person is known; then restored or dropped, once.
 * #5160 review: the person may have changed since `who()` answered (the Hub's sign-in): asked again now, and the
 * composer is handed the owner it must restore for — it checks that against its own state as it builds anything.
 */
function handOver(entry, saved, from) {
  const source = entry.source;
  void entry.whoReady.then((w) => {
      if (carried?.drafts?.[source.id] !== saved) return;
      delete carried.drafts[source.id];
      if (!w || !saved || saved.who !== w || sources.get(source.id) !== entry) return;           // not the same person: dropped
      let now = w;
      try { if (typeof source.whoNow === "function") now = source.whoNow() || null; } catch { now = null; }
      if (now !== saved.who) return;
      // `from`: which stored copy this is (its write id) — a composer never puts the same copy back twice (#5163 review).
      try { source.restore(saved.v, saved.who, from); } catch { /* a composer that changed shape: its text is lost, never the page */ }
  });
}

/** The notice a quiet reload left, shown once (the app's toast). */
export function showCarriedNotice(show = toast, own = null) {
  // M-5831: reloaded for a build and not on it (a cache gave the old page): never "Updated".
  const key = carried?.notice && !(own && carried.build && carried.build !== own) && NOTICES[carried.notice];
  if (carried) carried.notice = null;
  if (key) show(t(key), true);
}

/**
 * What a component holds outside any registered composer (#5160 leader: a Hub room's and a Hub 1:1 question's files,
 * attached or uploading; #5160 review: a Hub send not answered yet). `holder`: any object unique to that component.
 */
const fileHolders = new Map(), sendHolders = new Set();
/** `files`: the component's file entries now (objects; #5160 review: consent is to these very entries), or 0/[] for none. */
export function holdFiles(holder, files) {
  // An entry with a `key` (the Hub's chips: replaced by a new object as their upload ends) is the same file by that key.
  const list = Array.isArray(files) ? files.filter((f) => f && typeof f === "object").map((f) => (typeof f.key === "string" ? `file:${f.key}` : f)) : [];
  if (list.length) fileHolders.set(holder, list); else fileHolders.delete(holder);
}
export function holdSend(holder, on) { if (on) sendHolders.add(holder); else sendHolders.delete(holder); }
/**
 * M-4396: messages a component holds that were not sent (a Hub room's failed sending bubbles: their words live nowhere
 * else). `messages`: one per message — its id (a string), or { id, files: the keys it holds through holdFiles } — or 0/[]
 * for none. A reload asks first, with its own line; that answer covers the message's own files (Prism on #5159), and
 * any other file still held is asked about with the files' line.
 */
const messageHolders = new Map();
export function holdMessages(holder, messages) {
  const items = [], covers = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    const id = typeof m === "string" ? m : m && typeof m.id === "string" ? m.id : "";
    if (!id) continue;
    items.push(`msg:${id}`);
    if (m && typeof m === "object" && Array.isArray(m.files)) for (const k of m.files) if (typeof k === "string") covers.push(`file:${k}`);
  }
  if (items.length) messageHolders.set(holder, { items, covers }); else messageHolders.delete(holder);
}
/** The file entries a held message's answer covers (its own files). */
function coveredByMessages() { const s = new Set(); for (const { covers } of messageHolders.values()) for (const c of covers) s.add(c); return s; }
const isMessage = (x) => typeof x === "string" && x.startsWith("msg:");

/** text: unsent text; files: files attached or uploading; sending: a send not answered yet (its text is in neither). */
function unsent() {
  let text = false, sending = sendHolders.size > 0;
  const items = [];
  for (const list of fileHolders.values()) items.push(...list);
  for (const { items: list } of messageHolders.values()) items.push(...list);
  for (const { source: s } of sources.values()) {
    try {
      const u = s.unsent() || {}; text ||= !!u.text; sending ||= !!u.sending;
      if (Array.isArray(u.fileItems)) items.push(...u.fileItems.filter((f) => f && typeof f === "object"));
      else if (u.files) items.push(s);                       // a source that only says it has some: itself stands for them
    } catch { text = true; }
  }
  return { text, files: items.length, items, sending };   // items: the very entries — one not asked about is asked about
}

/** M-5831: what a reload would meet now, for a page with its own idea of idle (the Hub: hub-build.js). */
export function unsentNow() { const u = unsent(); return { text: u.text, files: u.files > 0, sending: u.sending }; }

/** Idle: nothing unsent or sending, no dialog open, and no one typing (focus in no text field). */
export function pageIdle(doc = globalThis.document) {
  const u = unsent();
  if (u.text || u.files || u.sending) return false;
  if (!doc) return true;
  if (doc.querySelector?.("dialog[open]")) return false;
  const a = doc.activeElement;
  if (a && (a.tagName === "TEXTAREA" || a.tagName === "SELECT" || (a.tagName === "INPUT" && !/^(button|checkbox|radio|submit|reset|range|color|file|image)$/i.test(a.type || "")) || a.isContentEditable)) return false;
  return true;
}

/**
 * Keep every composer's unsent text for the next page in this tab. True only when all of it is committed (#5160 review):
 * a composer with unsent text whose person is not known, or whose save fails, or storage that refuses the write
 * (quota, blocked) — false, and the caller keeps the page. What the last reload carried for a composer not loaded since
 * (the Hub panel loads late) goes on with it.
 */
let goingFor = null;   // the notice of a quiet reload under way: the pagehide save below keeps it
let goingBuild = null; // …and its build
let wrote = null;      // the id of the copy this document stored, while it may still be there
let lastWrite = null;  // the id of this document's last write (kept across a bfcache round trip)
let writeSeq = 0;
const writeId = () => { const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${++writeSeq}`; lastWrite = id; return id; };
export function keepForNextPage(notice = goingFor) {
  // #5163 review (Fable): a signed-out or ended session keeps nothing — its copy could never come back (the next sign-in
  // has a new handle), and on a shared computer it would sit in the tab after the person left. Any copy goes too.
  if (sessionGone()) { try { storage()?.removeItem(RELOAD_KEY); } catch { /* */ } wrote = null; return false; }
  const drafts = {};
  for (const [id, saved] of Object.entries(carried?.drafts || {})) drafts[id] = saved;   // not restored yet: carried on
  let complete = true;
  for (const entry of sources.values()) {
    const s = entry.source;
    let v = null, who = entry.who;
    try { v = s.save(); if (typeof s.whoNow === "function") who = s.whoNow() || null; } catch { complete = false; continue; }
    if (v === null || v === undefined) continue;
    if (!who) { complete = false; continue; }                  // nobody to keep it for: never kept (fail closed)
    drafts[s.id] = { who, v };
  }
  // #5163 review: each write carries its own id (`w`), so a page knows a stored copy is its own by that, not by content.
  const id = writeId();
  const body = JSON.stringify({ drafts, ...(notice ? { notice, ...(goingBuild ? { build: goingBuild } : {}) } : {}), w: id });
  try { const st = storage(); if (!st) return false; st.setItem(RELOAD_KEY, body); if (st.getItem(RELOAD_KEY) !== body) return false; }
  catch { return false; }
  wrote = id;
  return complete;
}

const SEND_WAIT_MS = 10_000;
/** Until no send is out (answered, or refused and put back), at most `ms`: true when none is left. */
async function sendsSettled(ms = SEND_WAIT_MS, sleep = (n) => new Promise((r) => setTimeout(r, n))) {
  const end = Date.now() + ms;
  while (unsent().sending) { if (Date.now() >= end) return false; await sleep(100); }
  return true;
}

/**
 * The person asked to reload: with files attached they are asked first; a send still out is waited for (its text is
 * in no composer until it is answered); then the unsent text is kept. When it can't be kept, the page stays and says
 * so — never a reload that loses it. False: not reloaded.
 */
export function reloadPage(opts = {}) {
  // Nothing to ask or wait for (the usual case): kept and reloaded at once, in the click itself.
  const u = unsent();
  if (!u.files && !u.sending) return Promise.resolve(leave(opts.reload ?? defaultReload, opts.say ?? toast));
  return reloadAfterChecks(opts);
}
/** The page goes — when its text is kept (or there is none to keep). */
function leave(reload, say) {
  if (!keepForNextPage() && (unsent().text || carriedPending())) { try { storage()?.removeItem(RELOAD_KEY); } catch { /* */ } say(t("pageReload.notKept"), false); return false; }
  reload();
  return true;
}
/** A reload the browser can do: a test page (or an odd embedding) may have none. */
function defaultReload() { const l = globalThis.location; if (l && typeof l.reload === "function") l.reload(); }
async function reloadAfterChecks({ reload = defaultReload, ask = confirmDialog, say = toast, waitMs = SEND_WAIT_MS, sleep } = {}) {
  // #5160 review: files and sends are checked again right before leaving — a file attached while a send was waited for
  // (or while the question was open) is asked about too. Each answer holds only until something else had to be waited for.
  const agreed = new Set();                                 // the file entries the person agreed to lose
  const unasked = () => unsent().items.filter((f) => !agreed.has(f));
  for (let round = 0; round < 5; round++) {
    const fresh = unasked();
    if (fresh.length) {
      // M-4396: unsent messages among them are asked about first, with their line — an answer that covers their own
      // files only. Every other file is asked about next round, with the files' line (Prism on #5159).
      const messages = fresh.filter(isMessage), covered = coveredByMessages();
      const batch = messages.length ? fresh.filter((f) => isMessage(f) || covered.has(f)) : fresh;
      const yes = await ask({ message: t(messages.length ? "pageReload.messagesQuestion" : "pageReload.filesQuestion"), confirmLabel: t("pageReload.reload"), cancelLabel: t("pageReload.later") });
      if (!yes) return false;
      for (const f of batch) agreed.add(f);
      continue;                                              // the dialog took time: look again
    }
    if (unsent().sending) {
      if (!(await sendsSettled(waitMs, sleep))) { say(t("pageReload.stillSending"), false); return false; }
      continue;                                              // time passed: look again before going
    }
    break;
  }
  if (unsent().sending || unasked().length) return false;            // still moving after five rounds: stay
  // Text the page can't keep — a composer's, or one carried for a composer not loaded yet — keeps the page.
  return leave(reload, say);
}

/** The page's sign-in has ended (signed out, or the session expired: agend-auth.js). */
function sessionGone() { try { return globalThis.AgendAuth?.sessionEnded?.() === true || globalThis.window?.AgendAuth?.sessionEnded?.() === true; } catch { return false; } }
/** The stored copy's identity: its write id, or (an older page's, with none) one made up as it is read. */
function snapshotId(v) { return typeof v?.w === "string" && v.w ? v.w : `read-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`; }
/** Text a reload carried for a composer that hasn't taken it yet (not loaded, or its person not known yet). */
function carriedPending() { return Object.keys(carried?.drafts || {}).length > 0; }

/**
 * The page can't be trusted (`reason`: "version" or "gap"): reload now when idle, with its notice after. Only when the
 * notice (the loop guard) is committed: storage that refuses it keeps the page, and its line offers Reload.
 * M-5831: with `build`, the guard is that build alone — a tab open for weeks follows every update, each once. `idle`: the
 * caller's own test.
 */
export function quietReload(reason, { reload = defaultReload, doc = globalThis.document, build = null, idle = pageIdle } = {}) {
  if ((build ? build === cameForBuild : reason === cameFor) || !idle(doc)) return false;      // this page came from that reload: its line offers Reload
  goingBuild = build;
  if (!keepForNextPage(reason)) { goingBuild = null; try { storage()?.removeItem(RELOAD_KEY); } catch { /* */ } return false; }
  goingFor = reason;
  reload();
  return true;
}

// #5160 (leader, Lumen's read): a reload the page didn't start (F5, an installed app restarting in this tab) keeps the
// text too — saved as the page goes, into the same session-keyed copy. A closed tab drops sessionStorage with it. A page
// the browser keeps and shows again (the back/forward cache) is still this page: its copy goes, so none comes back later.
const pageWindow = globalThis.window || globalThis;
// #5163 review: a page the browser keeps alive (pagehide persisted: the back/forward cache) is not going — it keeps its
// own text in memory and stores nothing, so the next page never takes a draft that page still holds. Shown again, it
// takes back only the copy it stored itself (a reload of its own that was then undone), never a later page's.
pageWindow.addEventListener?.("pagehide", (e) => {
  const going = !(e && e.persisted);
  if (going) keepForNextPage();
  leaveAside(going);
});
pageWindow.addEventListener?.("pageshow", (e) => {
  if (!(e && e.persisted)) return;
  if ([...sources.values()].some(({ source }) => source.aside === true)) holdAside();
  goingFor = null; goingBuild = null;
  // A copy this page wrote (a reload of its own, undone) goes. One a later page wrote is that page's unsent text (it is
  // gone now): taken in as a reload's would be — its own composers get it through the owner checks, the rest is carried
  // on — so this page's next save keeps it instead of writing over it (#5163 review).
  let stored = null;
  try { stored = storage()?.getItem(RELOAD_KEY) ?? null; } catch { stored = null; }
  let v = null;
  try { v = stored ? JSON.parse(stored) : null; } catch { v = null; }
  try { if (stored !== null) storage()?.removeItem(RELOAD_KEY); } catch { /* */ }
  wrote = null;
  if (!v || typeof v !== "object") return;
  // A copy with no write id is an older page's (#5160's format): another document's, taken in (#5163 review).
  const mine = v.w !== undefined && v.w === lastWrite;
  if (mine || !v.drafts || typeof v.drafts !== "object") return;
  const from = snapshotId(v);
  carried = { drafts: { ...(carried?.drafts || {}) }, notice: null, from };
  for (const [id, saved] of Object.entries(v.drafts)) {
    carried.drafts[id] = saved;
    const entry = sources.get(id);
    if (entry) handOver(entry, saved, from);
  }
});

// ── M-5148: text set aside while the page is in the background ──
// A phone takes a background page's memory back without a word: no pagehide, so nothing above ran, and an app opened from
// the Home Screen is a new tab with an empty sessionStorage. So when the page is hidden, the unsent text of a composer that
// asks for it (`aside`) also goes to localStorage, and it is taken away again as the page is shown.
// - Every page has its own copy, and holds a lock of the same name for as long as it lives (Web Locks: the browser lets go
//   of it when the page is gone, however it went). A page that starts takes only the copies nobody holds, so a draft another
//   open tab still has is never taken. A browser without locks sets nothing aside.
// - The rules above hold: only to the same signed-in person's session, once, and nothing after the sign-in has ended — a
//   page that hears that end removes every copy, and so does the sign-in page (signin.js: the same prefix).
// - A tab the person closes or reloads says so (pagehide): its copy goes, and sessionStorage decides as before. The
//   installed app keeps its copy: closing it is not closing a tab, and its next start has no sessionStorage.
export const ASIDE_PREFIX = "agend.aside.v1.";
export const ASIDE_MAX_AGE_MS = 7 * 86_400_000;      // the longest a public link's sign-in can last
const asideKey = ASIDE_PREFIX + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
let asideHeld = false, asideFree = null, asideAsked = 0, asideEnds = false, asideWatched = false;

const asideStorage = () => { try { return globalThis.localStorage || null; } catch { return null; } };
const asideLocks = () => { const l = globalThis.navigator?.locks; return l && typeof l.request === "function" ? l : null; };
const asideKeys = (st) => { const out = []; for (let i = 0; i < st.length; i++) { const k = st.key(i); if (k && k.startsWith(ASIDE_PREFIX)) out.push(k); } return out; };
const installed = () => { try { return globalThis.matchMedia?.("(display-mode: standalone)")?.matches === true || globalThis.navigator?.standalone === true; } catch { return false; } };
const dropAside = (key = asideKey) => { try { asideStorage()?.removeItem(key); } catch { /* storage blocked: nothing was kept */ } };
/** A copy as stored, or null when it cannot be read. */
function readAside(st, key) {
  try { const v = JSON.parse(st.getItem(key)); return v && typeof v === "object" && typeof v.at === "number" && v.drafts && typeof v.drafts === "object" ? v : null; } catch { return null; }
}
/** Any page that loads, whoever it is for: a copy nobody came back for does not stay longer than this. */
function sweepAside() {
  const st = asideStorage();
  if (!st) return;
  try { for (const k of asideKeys(st)) { const v = readAside(st, k); if (!v || Date.now() - v.at > ASIDE_MAX_AGE_MS) st.removeItem(k); } } catch { /* storage blocked */ }
}
sweepAside();
function dropAllAside() { const st = asideStorage(); if (!st) return; try { for (const k of asideKeys(st)) st.removeItem(k); } catch { /* storage blocked */ } }

function onAsideVisibility() {
  if (!asideHeld) return;                                              // not granted yet, or the page has left
  if (globalThis.document.hidden) setAside(); else dropAside();
}
/** This page's lock, asked for once and held until the page leaves; nothing is set aside before it is granted. */
function holdAside() {
  const locks = asideLocks();
  if (!locks || asideFree) return;
  if (!asideWatched) { asideWatched = true; globalThis.document?.addEventListener?.("visibilitychange", onAsideVisibility); }
  const turn = ++asideAsked, until = new Promise((free) => { asideFree = free; });
  void Promise.resolve(locks.request(asideKey, () => { if (turn === asideAsked && asideFree) asideHeld = true; return until; }))
    .catch(() => { if (turn === asideAsked) { asideHeld = false; asideFree = null; } });
  if (!asideEnds && globalThis.AgendAuth?.onSessionEnd) { asideEnds = true; globalThis.AgendAuth.onSessionEnd(dropAllAside); }
}
/** The page is hidden: what its composers hold now, or nothing. */
function setAside() {
  const st = asideStorage();
  if (!st || !asideHeld || sessionGone()) { dropAside(); return; }
  const drafts = {};
  for (const { source, who } of sources.values()) {
    if (source.aside !== true || !who) continue;                      // nobody to keep it for: never kept
    try { const v = source.save(); if (v !== null && v !== undefined) drafts[source.id] = { who, v }; } catch { /* this one is not kept */ }
  }
  if (!Object.keys(drafts).length) { dropAside(); return; }
  try { st.setItem(asideKey, JSON.stringify({ at: Date.now(), drafts })); } catch { dropAside(); }   // full: no half-old copy
}
/** The page leaves. A page the browser may show again keeps its own text; its lock would keep it out of that cache. */
function leaveAside(going) {
  if (going && installed()) setAside(); else dropAside();
  asideHeld = false;
  if (asideFree) { asideFree(); asideFree = null; }
}
/** A composer has joined: the copies of pages that are gone, oldest first, each looked at by one page at a time. */
async function takeAside(entry) {
  const st = asideStorage(), locks = asideLocks();
  if (!st || !locks) return;
  const who = await entry.whoReady;
  if (!who) return;                                                    // not known now: they wait for a page that knows
  try {
    for (const key of asideKeys(st).filter((k) => k !== asideKey).sort((a, b) => (readAside(st, a)?.at ?? 0) - (readAside(st, b)?.at ?? 0))) {
      await locks.request(key, { ifAvailable: true }, (lock) => {
        const { source } = entry;
        if (!lock || sources.get(source.id) !== entry || st.getItem(key) === null) return;
        const v = readAside(st, key), saved = v?.drafts[source.id], age = v ? Date.now() - v.at : 0;
        st.removeItem(key);
        if (!saved || saved.who !== who || age > ASIDE_MAX_AGE_MS || sessionGone()) return;
        try { source.restore(saved.v, saved.who, key); } catch { /* a composer that changed shape: its text is lost, never the page */ }
      });
    }
  } catch { /* storage or locks blocked meanwhile */ }
}
