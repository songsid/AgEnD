// #1408 §5: the web chat's state, for the life of the page — every instance's messages, drafts, files waiting to go,
// failed sends, prompts and turn state. It is fed by the app's one stream from the first frame, whatever panel is on
// screen, so leaving the chat and coming back loses nothing (draft, scroll, files) and re-reads nothing.
//
// What it does is what the dashboard did (#1307, #1306, #1313, #1316, #1317); only where it lives changed. No DOM:
// the chat panel renders it; tests drive it directly.
//
// Requests and #1374: the history of an instance is read once per page, when a person first opens its chat (a
// navigation — it counts as use, as the old click did). Coming back to it reads nothing; the stream keeps it current.
import "/assets/chat-render.js";
import { createLiveAgentReplies } from "./chat-live-replies.js";
import { promptRefusalText, showPromptResult } from "/assets/prompt-words.js";
import { usageCreditsActions } from "./usage-credits-card.js";
import { register } from "/assets/app-i18n.js";

// #4979: its own namespace (a tab kept open across an update keeps the release's chat dictionary).
register("chatUpload", {
  en: { fileUnreadable: "the attached copy can't be read any more (the file was changed, moved or deleted, or access to it was lost) — choose Put back, remove this file, then attach the current one" },
  "zh-TW": { fileUnreadable: "附加的這份檔案已無法讀取（檔案在附加後被變更、移動或刪除，或失去存取權限）。請按「放回輸入框」，移除這個檔案，再附加目前的檔案" },
});
/** #4979 review: the longest the one-byte read after a failed upload may take; past it, the connection's words. */
const UNREADABLE_PROBE_MS = 2000;
/** A message's identity on this page (ids restart with each fleet process; the boot makes them unique). */
const msgKeyOf = (m) => `${m.boot}-${m.id}`;

const R = () => globalThis.AgendChatRender;
/** M-3272: a page of older (or newer) messages, and the most a chat holds on screen. */
const PAGE_SIZE = 100, SCREEN_MAX = 1000;
/** M-4381: what a chat at its newest end holds — what a reload reads (openHistory's limit). */
export const LIVE_HELD = 200;

// #1823: this device's own votes on polls (set id → options), so a reload still marks them. A convenience only: the
// server holds the ballot; storage may be missing or throw (private window), and then marks last for the page.
const POLL_MINE_KEY = "agend_poll_mine";
const POLL_MINE_MAX = 50;
function readPollMine() {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(POLL_MINE_KEY) || "{}");
    const out = {};
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const [id, opts] of Object.entries(v)) if (/^[0-9a-f]{32}$/.test(id) && Array.isArray(opts)) out[id] = opts.filter(Number.isInteger);
    }
    return out;
  } catch { return {}; }
}
function writePollMine(mine) {
  const ids = Object.keys(mine);
  for (const id of ids.slice(0, Math.max(0, ids.length - POLL_MINE_MAX))) delete mine[id];   // the oldest go first
  try { globalThis.localStorage?.setItem(POLL_MINE_KEY, JSON.stringify(mine)); } catch { /* storage unavailable */ }
}

/** Board 003648ac: an answer the server marks `sent` (handed over, and its text says only that) leaves after this. */
const SENT_CLEAR_MS = 8000;
const COMPACT_DONE_CLEAR_MS = 6000;
const COMPACT_UNKNOWN_CLEAR_MS = 12000;
/** The fleet stops following a /compact after 10 minutes (compact-watch.ts); the page waits a minute more. */
const COMPACT_PAGE_LIMIT_MS = 11 * 60_000;

/** Build a store. `deps` (fetch, toast, announce, t, now) are injected so tests can drive every path. */
export function createChatStore(deps) {
  const shownAs = (name) => deps.nameOf?.(name) || name;                    // M-5888: a toast names an agent as its chat does
  const s = {
    resendOwner: null, resendBusy: new Set(), msgs: {}, drafts: {}, replies: {}, pendingFiles: {}, sending: {}, outgoing: {}, instanceStatus: {}, waking: {},
    prompts: {}, workingSince: {}, stopping: {}, cancelling: {}, scrollMemo: {}, historyRead: new Set(), historyLoaded: new Set(), historyFailed: new Set(), kept: {}, gapped: new Set(), allHidden: new Set(), rbBusy: new Set(), sendingNow: new Set(), recentUserMessages: {},
    pollMine: readPollMine(),
    // #1823 (#1828 review): the server's clock minus this device's. A poll's deadline is the server's; a page whose clock
    // is a few seconds off would count a 10 s poll wrong. Only the server's explicit `clock` sets it (#1830 review): a
    // view's rev is when it was made, and a polled or replayed view can be minutes old.
    clockSkew: 0,
    exec: {}, awaiting: {}, current: null,
    // M-3272: scroll-back per instance — { olderMore?, detached?, busy?, held? } (see loadOlder).
    paging: {},
    // #1269: the last chat command per instance — { command, busy, text?, error?, choices? } — shown above the composer.
    commands: {},
  };
  const subs = new Set();
  const commandLeases = new Map();        // instance → the `alive` the card on screen was run under (its pane / page lease)
  const instanceBackends = new Map();     // instance → the backend its status frame named
  const modelRereads = new Map();         // instance → whether another `models` event came while its open /model menu was being read again
  const historyRequests = new Map();
  const visible = new Map();              // mount token → agent; cleanup never clears a successor's focus
  let focused = null;
  const shown = () => new Set([...visible.values(), ...(s.current ? [s.current] : [])]);
  function show(name) {
    const owner = {};
    visible.set(owner, name);
    return {
      focus(value) {
        if (!visible.has(owner)) return;
        if (value) { focused = owner; s.current = name; }
        else if (focused === owner) { focused = null; s.current = null; }
      },
      close() { visible.delete(owner); if (focused === owner) { focused = null; s.current = null; } },
    };
  }
  const pastedTexts = new WeakMap();
  const draftVersions = new Map(), draftTickets = new WeakSet();
  const editDraft = name => draftVersions.set(name, (draftVersions.get(name) || 0) + 1);
  const now = deps.now || (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
  const t = deps.t, tf = deps.t;
  const liveReplies = createLiveAgentReplies(now);

  /** Tell subscribers what changed: `kind` "msgs" (the thread redraws) or "state" (everything else). `rev` counts the
   *  changes, so a view that subscribes after it was drawn can tell whether it missed one (#4936 review). */
  let rev = 0;
  function changed(instance, kind = "state", ...detail) { rev++; for (const fn of [...subs]) fn(instance, kind, ...detail); }
  async function api(method, path, body, signal) {
    const o = { method, headers: { "Content-Type": "application/json" } };
    if (body) o.body = JSON.stringify(body);
    if (signal) o.signal = signal;
    const r = await deps.fetch(path, o);
    return r.json();
  }
  // The server supplies the role. Display names can differ from an instance's ID (or change during a chat).
  // Keep the sender heuristic only for older messages that do not carry a recognized role.
  const isUser = (x, instance) => {
    if (x.role === "user") return true;
    if (x.role === "agent" || x.role === "status") return false;
    const sender = typeof x.sender === "string" ? x.sender : "";
    return sender === "web-user" || (!sender.startsWith("agend") && sender !== instance && sender !== "general");
  };

  // ── The turn (#1307): when this page saw the agent start working (its own monotonic clock, so approximate), a Stop
  // on its way, and an instance waiting on a terminal prompt.
  function noteExec(name, state) {
    const was = R().isBusy(s.exec[name]), busy = R().isBusy(state);
    const known = Object.prototype.hasOwnProperty.call(s.exec, name);
    s.exec[name] = state;
    if (busy && !was) s.workingSince[name] = now();
    if (!busy) { delete s.workingSince[name]; delete s.stopping[name]; }
    if (known && name === s.current && busy !== was) deps.announce(tf(busy ? "chat.a11yWorking" : "chat.a11yIdle", name));
  }
  function applyStatus(d) {
    if (!d || !Array.isArray(d.instances)) return;
    for (const i of d.instances) {
      s.instanceStatus[i.name] = i.status;
      if (typeof i.backend === "string") instanceBackends.set(i.name, i.backend);
      noteExec(i.name, (i.execution_state !== undefined ? i.execution_state : i.state) ?? null);
      const waits = i.state === "awaiting_input" ? (typeof i.interaction_summary === "string" ? i.interaction_summary : "") : null;
      if (i.name === s.current && waits != null && s.awaiting[i.name] == null) deps.announce(tf("chat.awaiting", i.name));
      s.awaiting[i.name] = waits;
      if (i.compact) noteCompact(i.name, i.compact);
    }
    changed(null);
  }
  function applyActivity(d) {
    if (!d || typeof d.instance !== "string") return;
    noteExec(d.instance, d.state ?? null);
    changed(d.instance);
  }

  // ── Messages: one way in, from the stream, a poll or the history; one entry per boot+id.
  /** #1823: the server's clock, `clock` from the stream or a poll answer — handed over as soon as it is read. */
  function noteServerClock(c) {
    if (c && typeof c.now === "number" && Number.isFinite(c.now)) s.clockSkew = c.now - Date.now();
  }
  // M-4381 (#5157 review): the objects of the last catch-up taken as one `messages`; the stream hands each to `message`
  // listeners after it, and those copies are this store's already.
  let batch = new WeakSet();
  function ingest(m, extra) {
    if (batch.has(m)) return;                          // M-4381: this catch-up's message, taken already as one `messages`
    const touched = new Map();
    take(m, extra, touched);
    settle(touched);
  }
  /**
   * M-4381: a catch-up's messages at once: each is taken as ingest() takes it, and each chat they touched is drawn (and
   * announced) once, after the last of them — not once per message (a hundred redraws of the chat on screen).
   */
  function ingestMany(list, extra) {
    batch = new WeakSet(Array.isArray(list) ? list.filter((m) => m && typeof m === "object") : []);
    if (!Array.isArray(list)) return;
    const touched = new Map();
    for (const m of list) take(m, extra, touched);
    settle(touched);
  }
  /** One message into its chat; `touched`: instance → { changed, replied (the sender to announce) }. */
  function take(m, extra, touched) {
    if (!m || typeof m.instance !== "string") return;
    liveReplies.message(m, extra);
    // Even while scrolled back, a late echo proves the server accepted a lost POST.
    if (m.role === "user" && m.clientId) {
      const pending = s.outgoing[m.instance]?.find(e => e.clientId === m.clientId);
      if (pending) {
        rememberSend(pending, m.messageId);
        pending.finishSend?.({ ok: true });
      }
      for (const attempt of reviews.values()) {
        if (attempt.target === m.instance && attempt.clientId === m.clientId) attempt.markAccepted();
      }
    }
    // M-3272: scrolled back past what was unloaded at the newest end — the live message waits (the next page down, or
    // Jump to latest, brings it) and nothing is drawn below the reader meanwhile.
    const paging = s.paging[m.instance];
    if (paging?.detached) { (paging.held ??= []).push(m); if (paging.held.length > PAGE_SIZE * 2) paging.held.shift(); return; }
    const before = s.msgs[m.instance];
    s.msgs[m.instance] = R().mergeMessages(before, [m], capOf(m.instance));
    if (paging && (before || []).length >= capOf(m.instance)) paging.olderMore = true;          // the oldest went: older ones exist
    const t = touched.get(m.instance) || { changed: false, countChanged: false, replied: null };
    touched.set(m.instance, t);
    // The live copy of a message this page sent carries its clientId: its pending bubble goes in this same redraw.
    if (settleOutgoing(m.instance, m.role === "user" ? m.clientId : undefined) && s.msgs[m.instance] === before) t.changed = true;
    // A new reply is a row this chat did not hold and now does (#5135 review: at the cap a new row evicts an old one, so the
    // count stays flat — counting rows went silent once a chat held its first LIVE_HELD).
    const same = (x) => x && x.boot === m.boot && x.id === m.id;
    const isNew = s.msgs[m.instance] !== before && !(before || []).some(same) && (s.msgs[m.instance] || []).some(same);
    if (isNew && m.role === "user" && m.delivery !== "failed" && !m.character && !m.click && typeof s.recentUserMessages[m.instance] === "number") {
      const nextCount = Math.min(10, s.recentUserMessages[m.instance] + 1);
      if (nextCount !== s.recentUserMessages[m.instance]) {
        s.recentUserMessages[m.instance] = nextCount;
        t.countChanged = true;
      }
    }
    if (m.instance === s.current && isNew && m.role !== "status" && !isUser(m, m.instance)) t.replied = m.sender;
    if (s.msgs[m.instance] !== before) t.changed = true;
  }
  function settle(touched) {
    for (const [instance, t] of touched) {
      if (t.replied !== null) deps.announce(tf("chat.a11yReplied", t.replied));
      if (t.changed) changed(instance, "msgs");
      if (t.countChanged) changed(instance);
    }
  }
  function applyDeliveries(list) {
    if (!Array.isArray(list)) return;
    const touched = new Set();
    for (const d of list) {
      if (!d || typeof d.instance !== "string") continue;
      const before = s.msgs[d.instance];
      s.msgs[d.instance] = R().applyDelivery(before, d.messageId, d.delivery, d);
      if (s.msgs[d.instance] !== before) touched.add(d.instance);
    }
    for (const i of touched) changed(i, "msgs");
  }
  /** #1266: a reply's buttons ended — its message shows it. */
  function applyReplyButtons(u) {
    if (!u || typeof u.instance !== "string") return;
    const before = s.msgs[u.instance];
    s.msgs[u.instance] = R().applyReplyButtons(before, u.buttons);
    if (s.msgs[u.instance] !== before) changed(u.instance, "msgs");
  }
  /** M-4302 P2: an ask for a secret ended (saved or expired) — its reply shows how. Never back to open. */
  function applySecretRequest(u) {
    if (!u || typeof u.instance !== "string" || !u.request || typeof u.request.id !== "string") return;
    const list = s.msgs[u.instance];
    if (!Array.isArray(list)) return;
    const i = list.findIndex((m) => m && m.secretRequest && m.secretRequest.id === u.request.id);
    if (i < 0 || list[i].secretRequest.state !== "open" || (u.request.state !== "saved" && u.request.state !== "expired")) return;
    const out = list.slice();
    out[i] = { ...list[i], secretRequest: { ...list[i].secretRequest, state: u.request.state, level: u.request.level } };
    s.msgs[u.instance] = out; changed(u.instance, "msgs");
  }
  /** #2305: the instance reacted to a message — its bubble shows it. */
  function applyReactions(u) {
    if (!u || typeof u.instance !== "string" || typeof u.boot !== "string" || typeof u.id !== "number") return;
    const before = s.msgs[u.instance];
    s.msgs[u.instance] = R().applyReactions(before, u.boot, u.id, u.reactions);
    if (s.msgs[u.instance] !== before) changed(u.instance, "msgs");
  }
  /**
   * #1266: click one of a reply's buttons (the first click anywhere answers for everyone). On a poll (#1823) it is this
   * session's vote: the answer is its ballot, which only this page marks.
   */
  async function clickReplyButton(instance, id, index) {
    if (s.rbBusy.has(id)) return;
    s.rbBusy.add(id); changed(instance, "msgs");
    let r;
    try { r = await api("POST", "/ui/reply-button", { instance, id, index }); }
    catch (err) { r = { error: err && err.message ? err.message : t("chat.disconnected") }; }
    if (r && r.answered && Array.isArray(r.options)) { s.pollMine[id] = r.options.filter(Number.isInteger); writePollMine(s.pollMine); }
    s.rbBusy.delete(id); changed(instance, "msgs");
    if (!r || !r.answered) deps.toast(r && r.error ? r.error : t("chat.disconnected"), false);
  }

  /**
   * #3731 "Send now": a message of mine that waits behind the running turn is taken out of the queue and interjected. One press per message
   * (the button is off from the press on). The answer says how it went; a message that was no longer waiting (the turn ended meanwhile) was
   * sent by the queue as any message and is left alone — nothing is sent twice.
   */
  async function sendNow(instance, messageId) {
    if (!messageId || s.sendingNow.has(messageId)) return;
    s.sendingNow.add(messageId); changed(instance, "msgs");
    let r;
    try { r = await api("POST", "/ui/send-now", { instance, messageId }); }
    catch (err) { r = { error: err && err.message ? err.message : t("chat.disconnected") }; }
    if (r && typeof r.steer === "string") {
      s.msgs[instance] = R().applyDelivery(s.msgs[instance], messageId, undefined, { steer: r.steer });   // (its `sentAt` comes from the server, on the fleet's clock)
      if (r.steer === "held" || r.steer === "held_unverified") deps.toast(t(`chat.steer_${r.steer}`), false);
    } else if (!r || r.error) { s.sendingNow.delete(messageId); deps.toast(r && r.error ? r.error : t("chat.disconnected"), false); }
    changed(instance, "msgs");
  }

  /**
   * M-5149: the read this page began before its code was here (early-reads.js), for that chat's first visit, once. Taken as
   * it comes when nobody has asked for that chat yet: the chat is then drawn with its messages, not drawn empty first and
   * again a moment later. (It stays complete: the stream goes on from where this read ended.)
   */
  let firstRead = deps.firstRead ?? null;
  function firstReadOf(name) {
    if (!firstRead || firstRead.instance !== name) return null;
    const { done } = firstRead;
    firstRead = null;
    return done;
  }
  const mine = firstRead;
  if (mine) void mine.done.then((r) => {
    if (firstRead !== mine) return;                    // a visit took it (it is waiting for this very answer)
    firstRead = null;
    if (!r || s.gapped.has(mine.instance) || s.historyRead.has(mine.instance)) return;
    s.historyRead.add(mine.instance);
    applyHistory(mine.instance, r, null);
  });
  /**
   * S-958, for the log only: each chat's last lookup of its copy, { at, why }. `why` it wasn't shown is known once the lookup is done: "none" kept, or "late",
   * messages from the server were there first. A chat that needs no lookup gets no new one: what is here is then an earlier opening's (chat-open-time.js).
   */
  const lookups = new Map();
  /**
   * M-5444: what this device kept of a chat (chat-copy-keep.js), shown until the server's answer is there, and only where nothing else is: its rows are
   * marked `kept` (chat-thread.js offers nothing on them), and the answer replaces them whole. Whether the copy is on screen now.
   */
  async function showKept(name) {
    const nothing = () => !s.historyLoaded.has(name) && !(s.msgs[name] || []).length;
    if (!deps.chatCopy || !nothing()) return !!s.kept[name];
    const lookup = { at: now(), why: null }; lookups.set(name, lookup);
    let c = null; try { c = await deps.chatCopy.read(name); } catch { /* no copy */ }
    if (!c || !Array.isArray(c.messages) || !c.messages.length) { lookup.why = "none"; return !!s.kept[name]; }
    if (!nothing()) { if (!s.kept[name]) lookup.why = "late"; return !!s.kept[name]; }
    s.kept[name] = { saved: c.saved, below: c.below ?? null, head: c.head?.name === name ? c.head : null };
    s.msgs[name] = c.messages.map(({ files, ...m }) => ({ ...m, instance: name, kept: true, ...(files ? { keptNote: files === 1 ? t("chatCopy.fileOne") : t("chatCopy.files", files) } : {}) }));
    changed(name, "msgs"); changed(name, "history");
    return true;
  }
  function dropKept(name) {
    if (!s.kept[name]) return;
    delete s.kept[name]; s.msgs[name] = (s.msgs[name] || []).filter((m) => !m.kept);
    changed(name, "history");
  }
  /** The chat's messages when they are the server's own newest: read, live, not scrolled back past the newest end. Else null. */
  function settledMessages(name) { return s.historyLoaded.has(name) && !s.kept[name] && !s.gapped.has(name) && !s.paging[name]?.detached ? s.msgs[name] || [] : null; }
  /** One history answer into the store; `stale`: the keys it replaces (after a gap), or null. */
  function applyHistory(name, r, stale) {
    dropKept(name);                                    // M-5444: the server's answer, never beside the copy it replaces
    recovered(name);                                   // M-5223: loaded, and an earlier failure is cleared on screen too
    if (typeof r.resendOwner === "string") s.resendOwner = r.resendOwner;
    let countChanged = false;
    if (typeof r.recentUserMessages === "number" && Number.isFinite(r.recentUserMessages) && s.recentUserMessages[name] !== r.recentUserMessages) {
      s.recentUserMessages[name] = r.recentUserMessages;
      countChanged = true;
    }
    // Kept even when the person has moved on: the store is page-lived, and the answer belongs to `name`.
    // #2848: a guest's chat whose every message is hidden from it (between agents): its empty chat says so.
    if (r.allHidden === true) s.allHidden.add(name); else s.allHidden.delete(name);
    for (const m of r.messages) liveReplies.message(m);
    // M-5223: a page from the archive is on screen (a jump): the newest 200 beside it would leave a silent hole. They are
    // read again as the reader comes back to the live end (loadNewer, backToLatest).
    if (s.paging[name]?.detached) {
      if (countChanged) changed(name);
      return;
    }
    if (stale && s.gapped.has(name)) {
      s.gapped.delete(name);
      s.msgs[name] = R().mergeMessages((s.msgs[name] || []).filter((m) => !stale.has(msgKeyOf(m))), r.messages, 500);
    } else s.msgs[name] = R().mergeMessages(s.msgs[name], r.messages, 500);
    settleOutgoing(name);
    changed(name, "msgs");
    if (countChanged) changed(name);
  }

  /**
   * Read an instance's history once per page (the first time a person opens its chat). #2188: `signal` — the chat was
   * left before the answer came (clicking down the sidebar): the read is aborted, nothing is merged, and the next visit
   * reads again.
   */
  async function openHistory(name, lease, signal) {
    if (s.historyRead.has(name) || signal?.aborted) return false;
    s.historyRead.add(name);
    const request = {}; historyRequests.set(name, request);
    const current = () => historyRequests.get(name) === request;
    // M-5223: a chat never read yet whose read fails says so (historyState), never as a new, empty chat. A chat already
    // read keeps what it holds, and the next visit reads again.
    const failed = () => { s.historyRead.delete(name); if (!s.historyLoaded.has(name)) s.historyFailed.add(name); };
    // M-5374: the first read says it is out too ("first"): until its answer, an empty chat is unknown, not empty.
    const before = s.historyFailed.has(name) || !s.historyLoaded.has(name);
    if (before) changed(name, "history");                                   // a retry: "loading" while it is out
    void showKept(name);
    // M-2260: after a gap, what this chat held when the read began may sit across a hole: the answer replaces it, and
    // only what arrived while the read was out (the live stream) is kept beside it — exactly what a reload would show.
    const stale = s.gapped.has(name) ? new Set((s.msgs[name] || []).map(msgKeyOf)) : null;
    try {
      const early = stale ? null : firstReadOf(name);
      const r = (early && await early) || (signal?.aborted ? null : await api("GET", `/ui/history?instance=${encodeURIComponent(name)}&limit=${LIVE_HELD}`, undefined, signal));
      if (!current()) return false;
      if (signal?.aborted) { s.historyRead.delete(name); return false; }
      if (!r || !Array.isArray(r.messages)) { failed(); return true; }
      applyHistory(name, r, stale);
    } catch { if (current()) { if (signal?.aborted) s.historyRead.delete(name); else failed(); } /* the live stream still works; Retry or the next visit tries again */ }
    finally {
      if (current()) { historyRequests.delete(name); if (before || s.historyFailed.has(name)) changed(name, "history"); }
    }
    void lease;
    return true;
  }

  // ── Prompts the fleet has open (hang / clean exit / interactive input): the same buttons the platform shows.
  const endedPrompts = new Set();
  function onPrompt(p) {
    if (!p || typeof p.nonce !== "string" || endedPrompts.has(p.nonce)) return;
    const had = s.prompts[p.nonce];
    const fresh = !had;
    // A prompt already held (being answered, or claimed from Needs you) keeps its busy/answered state: a repeat of it
    // only refreshes its text and buttons (#1463 review).
    if (!had) s.prompts[p.nonce] = { ...p, resolved: false, busy: false };
    else if (!had.resolved) Object.assign(had, p);
    // #4936 review: its chat redraws whenever the prompt changed — also in the moment a chat is drawn but not yet counted as
    // shown (store.show runs in an effect, after the first render). A chat elsewhere also gets the toast.
    if (fresh || !had.resolved) changed(p.instance);
    if (fresh && p.kind !== "status" && !shown().has(p.instance)) deps.toast(tf("chat.promptFor", shownAs(p.instance), p.text), false);
  }
  /** The open prompts, on every stream (re)connect and with every poll: a prompt answered or expired while this page
   *  was not listening is caught up here, and no timer ever re-reads anything. */
  function applyPrompts(list) {
    if (!Array.isArray(list)) return;
    const open = new Set(list.map(p => p.nonce));
    for (const p of list) {
      if (endedPrompts.has(p.nonce)) continue;
      const had = s.prompts[p.nonce];
      if (!had) s.prompts[p.nonce] = { ...p, resolved: false, busy: false };
      else if (!had.resolved) Object.assign(had, p);
    }
    for (const n of Object.keys(s.prompts)) if (!s.prompts[n].resolved && !open.has(n)) {
      if (s.prompts[n].kind) delete s.prompts[n];
      else s.prompts[n].resolved = true;
    }
    changed(null);
  }
  function resolvePrompt(d) {
    if (d?.webPrompt && typeof d.nonce === "string") {
      endedPrompts.add(d.nonce);
      if (endedPrompts.size > 1024) endedPrompts.delete(endedPrompts.values().next().value);
    }
    const p = d && s.prompts[d.nonce];
    if (!p) return;
    if (p.kind) {
      delete s.prompts[d.nonce];
      changed(p.instance);
      return;
    }
    p.resolved = true; p.busy = false;
    if (d.outcome) p.outcome = d.outcome;
    deps.setTimeout(() => { if (s.prompts[d.nonce] === p) { delete s.prompts[d.nonce]; changed(p.instance); } }, 60000);
    changed(p.instance);
  }
  /** `text`: #2675 — the typed answer, for an action the prompt shows a text box for. */
  async function answerPrompt(p, action, text) {
    if (p.busy || p.resolved || p.kind === "status") return;
    const confirmation = (p.view && p.view.kind === "usage-credits" ? usageCreditsActions(p.view, p.actions) : p.actions)?.find(a => a.id === action)?.confirmation;
    p.busy = true; p.confirming = !!confirmation; p.answerAction = action; changed(p.instance);
    if (confirmation) {
      const yes = deps.confirm ? await deps.confirm({ ...confirmation, danger: true }) : false;
      p.confirming = false;
      if (!yes || p.resolved || s.prompts[p.nonce] !== p) {
        p.busy = false; changed(p.instance); return;
      }
    }
    changed(p.instance);
    const pressed = text === undefined ? (p.actions || []).find((a) => a.id === action) : null;
    const answered = pressed ? showPromptResult.press?.(p.nonce) : null;     // M-5888: the result says what was chosen, if this press won
    let r;
    try { r = await api("POST", "/ui/prompt", { instance: p.instance, nonce: p.nonce, action, ...(text !== undefined ? { text } : {}) }); }
    catch (err) { r = { error: err && err.message ? err.message : t("chat.disconnected") }; }
    const chose = r?.answered === true ? pressed?.label : undefined;
    answered?.(chose);
    if (showPromptResult(r?.completion, deps.toast, chose)) {
      resolvePrompt({ webPrompt: true, nonce: p.nonce });
      return;
    }
    if (r && r.answered) return;   // a scoped outcome also arrives as prompt_resolved
    const latest = s.prompts[p.nonce];
    for (const q of latest && latest !== p ? [p, latest] : [p]) { q.busy = false; if (r && r.gone) q.resolved = true; }
    if (r?.gone && (latest ?? p).kind) delete s.prompts[p.nonce];
    changed(p.instance);
    deps.toast(r?.reason || p.kind ? promptRefusalText(r?.reason) : r?.error || t("chat.disconnected"), false);
  }
  /**
   * Answer a prompt known only by its nonce (Needs you, #1386): the page's one claim on it. A prompt this store does not
   * hold yet is entered now, busy, so the chat, a second click and a later hydration all see the same claim; the next
   * prompts list or prompt_resolved settles it, as for any prompt.
   */
  function answerByNonce(item, action, text) {
    if (!item || typeof item.nonce !== "string") return Promise.resolve();
    let p = s.prompts[item.nonce];
    if (!p) p = s.prompts[item.nonce] = item.prompt ? { ...item.prompt, resolved: false, busy: false } : { instance: item.instance, nonce: item.nonce, text: item.text || item.detail || "", actions: item.actions || [], ...(item.view ? { view: item.view } : {}), resolved: false, busy: false };
    return answerPrompt(p, action, text);
  }
  /** A claim taken elsewhere before this store existed (Needs you, before Chat booted): held here from now on. */
  function holdPrompt(item, confirming = false, answerAction) {
    if (!item || typeof item.nonce !== "string") return;
    let p = s.prompts[item.nonce];
    if (!p) p = s.prompts[item.nonce] = item.prompt ? { ...item.prompt, resolved: false, busy: false } : { instance: item.instance, nonce: item.nonce, text: item.text || item.detail || "", actions: item.actions || [], resolved: false, busy: false };
    if (!p.resolved) { p.busy = true; p.confirming = confirming; p.answerAction = answerAction; changed(p.instance); }
  }
  /** That claim's answer was refused: the prompt can be answered again (unless it was settled meanwhile). */
  function releasePrompt(nonce) {
    const p = s.prompts[nonce];
    if (p && !p.resolved) { p.busy = false; p.confirming = false; changed(p.instance); }
  }
  const promptsFor = (instance) => Object.values(s.prompts).filter(p => p.instance === instance);

  // ── Sending (Discord-like, the user's request): a message shows at once as its own bubble, dimmed while it goes; its
  // files show their upload progress. The server's copy replaces it when it arrives — matched by the page's clientId
  // (on the live copy) or the messageId the send answered with — so it is never shown twice. A send that fails stays,
  // marked, with Retry and Delete: nothing is lost, and nothing is put back into the composer behind the person's back.
  // Sends of one chat go out in order, one at a time; a later one waits behind an earlier one still going.
  let outSeq = 0;
  // The send itself may start a turn before its echo arrives. Keep the observation local
  // to this tab and attempt, regardless of whether the stream or POST answers first.
  const busyAtSend = new Map();
  function rememberSend(e, messageId) {
    if (!messageId) return;
    busyAtSend.set(messageId, e.busyAtSend);
    if (busyAtSend.size > LIVE_HELD) busyAtSend.delete(busyAtSend.keys().next().value);
  }
  function showWaiting(m) {
    return busyAtSend.get(m.messageId) ?? (m.kept || R().isBusy(s.exec[m.instance]));
  }
  const objectUrl = (f) => { try { return globalThis.URL && typeof URL.createObjectURL === "function" && /^image\/(png|jpeg|gif|webp)$/.test(f.type || "") ? URL.createObjectURL(f) : null; } catch { return null; } };
  const freeUrl = (u) => { try { if (u) URL.revokeObjectURL(u); } catch { /* gone */ } };
  const newClientId = () => {
    const bytes = new Uint8Array(12);
    try { globalThis.crypto.getRandomValues(bytes); } catch { for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256); }
    return "c" + [...bytes].map((x) => x.toString(16).padStart(2, "0")).join("");
  };
  /** Pending bubbles the server's copy now stands for go (their previews freed). Returns whether any went. */
  function settleOutgoing(name, clientId) {
    const list = s.outgoing[name];
    if (!list || !list.length) return false;
    const ids = new Set((s.msgs[name] || []).map((m) => m.messageId).filter(Boolean)), clients = new Set(clientId ? [clientId] : []);
    const kept = list.filter((e) => !((e.messageId && ids.has(e.messageId)) || clients.has(e.clientId)));
    if (kept.length === list.length) return false;
    for (const e of list) if (!kept.includes(e)) {
      e.finishReview?.(true); // The stream may beat the HTTP response.
      e.finishSend?.({ ok: true });
      for (const f of e.files) freeUrl(f.url);
    }
    s.outgoing[name] = kept;
    return true;
  }
  /** The thread as drawn: the server's messages, then this page's pending ones. */
  function threadRows(name) {
    const out = s.outgoing[name];
    const rows = out && out.length ? (s.msgs[name] || []).concat(out) : (s.msgs[name] || []);
    return s.resendBusy.size ? rows.map(m => s.resendBusy.has(msgKeyOf(m)) ? { ...m, resending: true } : m) : rows;
  }
  /**
   * #4979: whether the browser can no longer read a file the person attached (changed, moved or deleted on disk since,
   * or access lost). Bounded (review P2): a read that does not settle in UNREADABLE_PROBE_MS counts as readable, so a
   * failed upload always ends and the chat's later sends are not held behind it.
   */
  function fileUnreadable(file) {
    if (!file || typeof file.slice !== "function") return Promise.resolve(false);
    return new Promise((resolve) => {
      const timer = (deps.setTimeout || setTimeout)(() => resolve(false), UNREADABLE_PROBE_MS);
      const settle = (v) => { try { clearTimeout(timer); } catch { /* a test's timer */ } resolve(v); };
      let read;
      try { read = Promise.resolve(file.slice(0, 1).arrayBuffer()); } catch { settle(true); return; }
      read.then(() => settle(false), () => settle(true));
    });
  }
  /** Upload one file, its progress told as it goes (XHR: fetch cannot report an upload's progress). */
  async function uploadFile(target, file, onProgress, signal) {
    if (signal && signal.aborted) { const err = new Error("aborted"); err.name = "AbortError"; throw err; }
    const url = `/ui/upload?instance=${encodeURIComponent(target)}`;
    const X = deps.XMLHttpRequest;
    if (!X) {                                                            // no XHR given (a test): the whole file at once
      const r = await deps.fetch(url, { method: "POST", headers: { "Content-Type": file.type || "application/octet-stream", "X-Agend-Filename": encodeURIComponent(file.name || "file") }, body: file, ...(signal ? { signal } : {}) });
      let body = {};
      try { body = await r.json(); } catch { /* not JSON */ }
      if (!r.ok || !body || typeof body.id !== "string") throw new Error(body && body.error ? `${file.name}: ${body.error}` : `${file.name}: upload failed (${r.status})`);
      onProgress?.(file.size || 0, file.size || 0);
      return body;
    }
    // The CSRF header the page's fetch adds (agend-auth.js), added here too; a 401 ends the session as fetch's would.
    const csrf = globalThis.AgendAuth && typeof globalThis.AgendAuth.csrf === "function" ? await globalThis.AgendAuth.csrf().catch(() => null) : null;
    if (signal && signal.aborted) { const err = new Error("aborted"); err.name = "AbortError"; throw err; }
    return new Promise((resolve, reject) => {
      const xhr = new X();
      const onAbort = () => { try { xhr.abort(); } catch { /* already closed */ } };
      const clean = () => { if (signal) signal.removeEventListener("abort", onAbort); };
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      xhr.open("POST", url);
      xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
      xhr.setRequestHeader("X-Agend-Filename", encodeURIComponent(file.name || "file"));
      if (csrf) xhr.setRequestHeader("X-Agend-CSRF", csrf);
      if (xhr.upload && onProgress) xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) onProgress(ev.loaded, ev.total); };
      xhr.onload = () => {
        clean();
        let body = {};
        try { body = JSON.parse(xhr.responseText || "{}"); } catch { /* not JSON */ }
        if (xhr.status === 401) globalThis.AgendAuth?.unauthorized?.();
        if (xhr.status >= 200 && xhr.status < 300 && body && typeof body.id === "string") resolve(body);
        else reject(new Error(body && body.error ? `${file.name}: ${body.error}` : `${file.name}: upload failed (${xhr.status})`));
      };
      // #4979: a browser does not send a file it can no longer read (changed after it was attached, moved, deleted); its
      // request fails as a dropped connection would. Reading one byte of it tells the two apart. Retry sends the same
      // copy, so the words point to Put back and attaching the current file.
      const cutOff = () => { clean(); fileUnreadable(file).then((changedFile) => reject(new Error(`${file.name}: ${t(changedFile ? "chatUpload.fileUnreadable" : "chat.uploadNoConnection")}`))); };
      xhr.onerror = cutOff;
      xhr.onabort = () => {
        if (signal && signal.aborted) { clean(); const err = new Error("aborted"); err.name = "AbortError"; reject(err); return; }
        cutOff();
      };
      xhr.send(file);
    });
  }
  const uploadAborts = new Map();
  // A review uses the same ordered queue, without taking the composer draft, quote or files.
  // A missing response is ambiguous. Keep the batch identity independently of its
  // temporary bubble so the next send can use the server's clientId deduplication.
  const reviews = new Map();
  function forgetReview(owner) { reviews.delete(owner); }
  function sendReview(target, owner, format, accepted, currentHead, locate) {
    const { clientId, rows, head, positions } = owner.begin(newClientId(), currentHead, locate);
    const text = format(rows, head, positions);
    const attempt = { target, clientId, markAccepted() {
      if (reviews.get(owner) !== attempt) return; // edited, discarded or already settled
      reviews.delete(owner);
      accepted?.();
    } };
    reviews.set(owner, attempt);
    return new Promise(resolve => enqueue(target, { text, clientId, resolve(ok) {
      if (ok) attempt.markAccepted();
      resolve(ok);
    } }));
  }
  /** Send what the composer holds: its bubble at once, then out in this chat's order. */
  function send(target, opts = {}) { return enqueue(target, null, undefined, opts); }
  // A quick reply is an ordinary send with its own text. Leave the draft, quote and files together.
  function sendQuickReply(target, text) {
    if (typeof text !== "string" || !text.trim() || !target) return Promise.resolve({ ok: false });
    return new Promise((resolve) => enqueue(target, null, text, { onSettled: resolve }));
  }
  function enqueue(target, review, quickReply, opts = {}) {
    const separate = review || quickReply !== undefined;
    const txt = review ? review.text : (quickReply ?? s.drafts[target] ?? "").trim();
    const files = separate ? [] : (s.pendingFiles[target] || []).slice();
    if ((!txt && !files.length) || !target) { opts.onSettled?.({ ok: false }); return; }
    const quote = separate ? null : s.replies[target];
    const e = {
      // "You" until the server's copy (with the person's name) replaces it: no request is made for a name.
      boot: "out", id: ++outSeq, instance: target, role: "user", sender: t("chat.you"), text: txt,
      ts: new Date().toISOString(), clientId: review?.clientId ?? newClientId(), replyTo: quote ? { boot: quote.boot, id: quote.id, sender: quote.sender, text: quote.text, media: quote.media } : undefined,
      quote, busyAtSend: R().isBusy(s.exec[target]), outgoing: { state: "queued" }, ...(opts.steer ? { steerAsked: true } : {}),
      files: files.map((f) => ({ file: f, name: f.name || "file", size: f.size || 0, type: f.type || "", url: objectUrl(f), loaded: 0, total: f.size || 0, state: "waiting", id: null })),
    };
    if (typeof opts.onSettled === "function") {
      let settled = false;
      e.finishSend = (res) => { if (!settled) { settled = true; opts.onSettled(res); } };
    }
    (s.outgoing[target] = s.outgoing[target] || []).push(e);
    if (review) e.finishReview = review.resolve;
    else if (!separate) {
      editDraft(target);
      s.drafts[target] = "";
      s.pendingFiles[target] = [];
      if (quote) delete s.replies[target];
    }
    changed(target, "msgs");
    changed(target);
    changed(target, "sent", { boot: e.boot, id: e.id });          // your own message: the thread goes to the bottom
    return pump(target);
  }
  /** Take this chat's waiting sends, one after another. */
  async function pump(target) {
    if (s.sending[target]) return;
    s.sending[target] = true;
    try {
      for (let e = nextQueued(target); e; e = nextQueued(target)) await deliver(target, e);
    } finally { s.sending[target] = false; delete s.waking[target]; changed(target); }
  }
  const nextQueued = (target) => (s.outgoing[target] || []).find((x) => x.outgoing.state === "queued");
  /** One send: its files (each with its own progress), then the message. */
  async function deliver(target, e) {
    e.outgoing = { state: "sending" };
    s.waking[target] = s.instanceStatus[target] === "paused";
    changed(target, "msgs"); changed(target);
    let r;
    const ac = e.files.length && typeof AbortController === "function" ? new AbortController() : null;
    if (ac) uploadAborts.set(e.clientId, ac);
    try {
      for (const f of e.files) {
        if (f.id) continue;                                              // uploaded by an earlier try
        if (!(s.outgoing[target] || []).includes(e)) { e.finishSend?.({ ok: false }); return; }
        f.state = "uploading"; f.loaded = 0; changed(target, "progress");
        let last = 0;
        const body = await uploadFile(target, f.file, (loaded, total) => {
          f.loaded = loaded; f.total = total || f.total;
          const at = deps.now ? deps.now() : Date.now();
          if (at - last > 60 || loaded >= f.total) { last = at; changed(target, "progress"); }
        }, ac?.signal);
        f.id = body.id; f.state = "done"; f.loaded = f.total; changed(target, "progress");
      }
      if (ac && uploadAborts.get(e.clientId) === ac) uploadAborts.delete(e.clientId);
      if (!(s.outgoing[target] || []).includes(e)) { e.finishSend?.({ ok: false }); return; } // cancelled while uploading
      if (e.files.length) changed(target, "msgs");                       // hide Cancel once files are uploaded
      const body = { instance: target, message: e.text, clientId: e.clientId };
      const ids = e.files.map((f) => f.id);
      if (ids.length) body.attachments = ids;
      if (e.quote) body.replyTo = { boot: e.quote.boot, id: e.quote.id };
      if (e.steerAsked) body.steer = true;                              // #3731: Ctrl+Enter, `/steer text`
      r = await api("POST", "/ui/send", body);
    } catch (err) {
      if (ac && uploadAborts.get(e.clientId) === ac) uploadAborts.delete(e.clientId);
      if (!(s.outgoing[target] || []).includes(e)) { e.finishSend?.({ ok: false }); return; } // cancelled meanwhile
      const f = e.files.find((x) => x.state === "uploading");
      if (f) f.state = "failed";
      // The browser's own words for a request that never reached the server (Chrome, Firefox, Safari): the page's.
      const offline = err && err.name === "TypeError" && /failed to fetch|networkerror|load failed/i.test(err.message || "");
      r = { error: offline ? t("chat.sendNoConnection") : err && err.message ? err.message : t("chat.disconnected") };
    }
    if (!(s.outgoing[target] || []).includes(e)) { e.finishSend?.({ ok: false }); return; }                // deleted meanwhile
    if (r && !r.error && r.sent !== false) {
      e.outgoing = { state: "sent" };
      e.finishReview?.(true);
      e.finishSend?.({ ok: true });
      if (typeof r.messageId === "string") {
        e.messageId = r.messageId;
        rememberSend(e, r.messageId);
      }
      // #3731: how the interjection went. Only a message that did not go as asked is said in a line; the rest is the bubble's mark.
      if (typeof r.steer === "string") {
        e.steer = r.steer;
        if (r.steer === "interrupted" || r.steer === "unsupported") deps.toast(t(r.steer === "interrupted" ? "chat.steerNoteInterrupted" : "chat.steerNoteUnsupported"), false);
        else if (r.steer === "held" || r.steer === "held_unverified") deps.toast(t(`chat.steer_${r.steer}`), false);
      }
      settleOutgoing(target);
      changed(target, "msgs"); changed(target);
      return;
    }
    // Files the server no longer holds (they are released when a delivery fails) are uploaded again on Retry.
    if (r && typeof r.error === "string" && /files? (are|is) not available|no such file|already sent/i.test(r.error)) for (const f of e.files) { f.id = null; f.state = "waiting"; }
    // #2272: the quoted message is gone: Retry sends it without the quote.
    if (r && r.reason === "reply_gone") { e.quote = undefined; e.replyTo = undefined; }
    const why = r && r.reason;
    const key = typeof why === "string" ? `chat.sendFailure_${why}` : "";
    // M-2297: the per-PC limit names its number and the agents holding the slots.
    const holders = why === "machine_limit" && Array.isArray(r.holders)
      ? r.holders.filter((h) => h && typeof h.name === "string").map((h) => (h.unknown ? t("chat.machineLimitUnknown", h.name) : h.name)).join(", ")
      : "";
    const localized = key ? (why === "machine_limit" ? t(key, String(r.limit ?? "?"), holders || "?") : t(key)) : "";
    e.outgoing = { state: "failed", error: localized && localized !== key ? localized : (r && r.error ? r.error : t("chat.disconnected")) };
    changed(target, "msgs"); changed(target);
    deps.toast(e.outgoing.error, false);
    e.finishSend?.({ ok: false, error: e.outgoing.error });
    if (e.finishReview) {
      // Keep the editable comments instead of also offering a second Retry on the bubble.
      deleteOutgoing(target, e.clientId);
      e.finishReview(false);
    }
  }
  function canResend(target, message) {
    return message?.instance === target && message.role === "user" && message.delivery === "failed"
      && !!s.resendOwner && message.retry?.owner === s.resendOwner;
  }
  async function resendMessage(target, key) {
    const message = (s.msgs[target] || []).find(m => msgKeyOf(m) === key);
    if (!message || !canResend(target, message) || s.resendBusy.has(key)) return;
    s.resendBusy.add(key); changed(target, "msgs");
    try {
      const r = await api("POST", "/ui/resend", { instance: target, boot: message.boot, id: message.id, attempt: message.retry.attempt });
      if (r?.message) applyDeliveries([r.message]);
      if (!r?.sent) deps.toast(t(r?.reason === "attachment_gone" ? "chat.resendAttachmentGone" : r?.reason === "reply_gone" ? "chat.resendReplyGone" : "chat.resendFailed"), false);
    } catch { deps.toast(t("chat.resendFailed"), false); }
    finally { s.resendBusy.delete(key); changed(target, "msgs"); }
  }
  /** A failed send, sent again (the same bubble; files already uploaded are not uploaded again). */
  function retryOutgoing(target, clientId) {
    const e = (s.outgoing[target] || []).find((x) => x.clientId === clientId);
    if (!e || e.outgoing.state !== "failed") return;
    e.busyAtSend = R().isBusy(s.exec[target]);
    e.outgoing = { state: "queued" };
    for (const f of e.files) if (f.state === "failed") f.state = "waiting";
    changed(target, "msgs");
    return pump(target);
  }
  /** A failed send, let go (its previews freed). */
  function deleteOutgoing(target, clientId) {
    const list = s.outgoing[target] || [];
    const e = list.find((x) => x.clientId === clientId);
    if (!e || e.outgoing.state !== "failed") return;
    for (const f of e.files) freeUrl(f.url);
    s.outgoing[target] = list.filter((x) => x !== e);
    e.finishSend?.({ ok: false });
    changed(target, "msgs"); changed(target);
  }
  /** M-4524: cancel an uploading send before it posts (abort its XHR and drop its bubble). */
  function cancelOutgoing(target, clientId) {
    const list = s.outgoing[target] || [];
    const e = list.find((x) => x.clientId === clientId);
    if (!e || (e.outgoing.state !== "queued" && e.outgoing.state !== "sending")) return;
    if (!e.files.some((f) => f.state !== "done")) return;
    const ac = uploadAborts.get(clientId);
    if (ac) { uploadAborts.delete(clientId); try { ac.abort(); } catch { /* already aborted */ } }
    for (const f of e.files) freeUrl(f.url);
    s.outgoing[target] = list.filter((x) => x !== e);
    e.finishSend?.({ ok: false });
    changed(target, "msgs"); changed(target);
  }
  /**
   * A failed send, back in the composer to change it: its text before what is typed there now, its files (within the
   * limits) and its reply, if none is started; the bubble goes. The page records the composer's undo step first.
   */
  function putBackOutgoing(target, clientId) {
    const list = s.outgoing[target] || [];
    const e = list.find((x) => x.clientId === clientId);
    if (!e || e.outgoing.state !== "failed") return;
    const draft = s.drafts[target] || "";
    editDraft(target);
    s.drafts[target] = e.text ? (draft ? e.text + "\n" + draft : e.text) : draft;
    for (const f of e.files) freeUrl(f.url);
    s.outgoing[target] = list.filter((x) => x !== e);
    if (e.quote && !s.replies[target]) s.replies[target] = e.quote;
    changed(target, "msgs");
    if (e.files.length) addFiles(target, e.files.map((f) => f.file)); else changed(target);
  }
  function addFiles(target, list) {
    if (!target) return;
    const res = R().checkFiles(s.pendingFiles[target] || [], [...(list || [])]);
    editDraft(target);
    s.pendingFiles[target] = res.kept;
    // M-5346: files past the count share one notice ("a.png +49: …"): a whole folder may be dropped at once.
    const over = res.rejected.filter((x) => x.reason === "too-many");
    for (const x of res.rejected) {
      if (x.reason === "too-many" && x !== over[0]) continue;
      const why = R().fileRejection(x.reason), more = x === over[0] && over.length > 1 ? ` +${over.length - 1}` : "";
      deps.toast(`${x.name}${more}: ${t(why.key, ...why.values)}`, false);
    }
    changed(target);
  }
  function removeFile(target, index) { editDraft(target); (s.pendingFiles[target] || []).splice(index, 1); changed(target); }
  /** A long paste as a .txt file when it fits beside what is attached; true when it was attached. */
  function attachPastedText(target, text) {
    if (!target) return false;
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
    const f = new File([text], `pasted-${stamp}.txt`, { type: "text/plain" });
    const taken = s.pendingFiles[target] || [];
    if (R().checkFiles(taken, [f]).rejected.length) { deps.toast(t("chat.pasteKeptAsText")); return false; }
    pastedTexts.set(f, text);
    addFiles(target, [f]);
    deps.toast(tf("chat.pasteAttached", text.length.toLocaleString()));
    return true;
  }
  /** A pasted file back into the composer as text. */
  function fileBackAsText(target, index) {
    const f = (s.pendingFiles[target] || [])[index];
    if (!f || !pastedTexts.has(f)) return;
    editDraft(target);
    s.pendingFiles[target].splice(index, 1);
    const draft = s.drafts[target] || "";
    s.drafts[target] = draft ? `${draft}\n${pastedTexts.get(f)}` : pastedTexts.get(f);
    changed(target);
  }
  const isPasted = (f) => pastedTexts.has(f);
  /** Typing stays local. */
  function setDraft(target, value) { editDraft(target); s.drafts[target] = value; }
  // M-4381 PR2: what a reload would lose. Text: a draft, or a message not sent yet (queued, failed). Files: ones attached,
  // or riding on a message not sent yet. Sending: a message out and not answered (#5160 review: its text is in no draft
  // until it is — a reload waits for it).
  function unsentWork() {
    let text = false, sending = false;
    const fileItems = [];
    for (const v of Object.values(s.drafts)) if (typeof v === "string" && v.trim()) text = true;
    for (const v of Object.values(s.pendingFiles)) if (Array.isArray(v)) fileItems.push(...v);
    for (const list of Object.values(s.outgoing)) for (const e of list || []) {
      const st = e.outgoing?.state;
      if (st === "sent") continue;
      if (st === "sending") sending = true; else text = true;
      if (e.files?.length) fileItems.push(...e.files);
    }
    return { text, files: fileItems.length, fileItems, sending };
  }
  /** M-4381 PR2: each chat's text to keep across a reload: its draft, after any message not sent yet (as put back). */
  function keptDrafts() {
    const out = {};
    for (const name of new Set([...Object.keys(s.drafts), ...Object.keys(s.outgoing)])) {
      const unsentTexts = (s.outgoing[name] || []).filter((e) => e.outgoing?.state === "queued" || e.outgoing?.state === "failed").map((e) => e.text).filter(Boolean);
      const text = [...unsentTexts, s.drafts[name] || ""].filter((x) => x && x.trim()).join("\n");
      if (text) out[name] = text;
    }
    return Object.keys(out).length ? out : null;
  }
  /**
   * M-4381 PR2: this store as page-reload.js's source. #5160 leader: kept for this sign-in only — the page knows no person,
   * only its session's handle (new at every sign-in), so the text comes back after a plain reload in the same session,
   * never after another sign-in; no handle, nothing kept.
   */
  function draftSource(auth = () => globalThis.AgendAuth) {
    return { id: "chat", aside: true, save: () => keptDrafts(), restore: (kept, owner, from) => restoreDrafts(kept, owner, from), unsent: () => unsentWork(),
      who: async () => { const h = await auth()?.sessionHandle?.(); return typeof h === "string" && h ? `fleet-session:${h}` : null; } };
  }
  /**
   * M-4381 PR2: the text a reload kept, back in its chats. Never over something typed since: a chat that already holds
   * text keeps it, and the kept text goes below it (#5163 review: both survive the next reload), unless it is in it.
   */
  const restoredChat = new Set();   // `<copy>\0<chat>\0<text>`: what one stored copy put back already (never twice)
  function restoreDrafts(kept, owner, from) {
    if (!kept || typeof kept !== "object") return;
    for (const [name, text] of Object.entries(kept)) {
      if (typeof text !== "string" || !text.trim()) continue;
      // Not that very text again, nor this same copy's text put back here already (#5163 review: one stored copy is
      // one draft instance — a later copy with the same words is a new draft, and comes back).
      const have = s.drafts[name] || "", mark = from ? `${from}\u0000${name}\u0000${text}` : null;
      if (have === text || (mark && restoredChat.has(mark))) continue;
      if (mark) restoredChat.add(mark);
      s.drafts[name] = have.trim() ? `${have}\n\n${text}` : text; changed(name);
    }
  }
  /** #3637: one page-local, compare-and-clear ticket. No outgoing requests or persistent storage. */
  function captureDraft(name) {
    const ticket = { name, version: draftVersions.get(name) || 0, reply: s.replies[name],
      payload: { text: s.drafts[name] || "", files: [...(s.pendingFiles[name] || [])], reply: s.replies[name] ? { ...s.replies[name] } : null } };
    draftTickets.add(ticket); return ticket;
  }
  function draftCurrent(ticket) {
    return draftTickets.has(ticket) && ticket.version === (draftVersions.get(ticket.name) || 0)
      && ticket.payload.text === (s.drafts[ticket.name] || "") && ticket.reply === s.replies[ticket.name]
      && ticket.payload.files.length === (s.pendingFiles[ticket.name] || []).length
      && ticket.payload.files.every((file, i) => file === s.pendingFiles[ticket.name][i]);
  }
  function clearCapturedDraft(ticket) {
    if (!draftCurrent(ticket)) return false;
    draftTickets.delete(ticket); editDraft(ticket.name);
    s.drafts[ticket.name] = ""; s.pendingFiles[ticket.name] = []; delete s.replies[ticket.name]; changed(ticket.name); return true;
  }
  function acceptDraft(name, data) {
    if (!data || Object.keys(data).sort().join(",") !== "files,reply,text" || typeof data.text !== "string" || data.text.length > 1_000_000
      || !Array.isArray(data.files) || data.files.length > R().fileLimits().maxFiles
      || data.files.some(file => typeof File !== "function" || !(file instanceof File))
      || (s.drafts[name] || "") || (s.pendingFiles[name] || []).length || s.replies[name]) return false;
    const reply = data.reply;
    if (reply !== null && (!reply || Object.keys(reply).some(key => !["boot", "id", "sender", "text", "media"].includes(key))
      || typeof reply.boot !== "string" || reply.boot.length > 128 || !Number.isSafeInteger(reply.id) || reply.id < 0
      || typeof reply.sender !== "string" || reply.sender.length > 1000 || typeof reply.text !== "string" || reply.text.length > 160
      || (reply.media !== undefined && !["photo", "document"].includes(reply.media)))) return false;
    const files = R().checkFiles([], data.files);
    if (files.rejected.length || files.kept.length !== data.files.length) return false;
    editDraft(name); s.drafts[name] = data.text; s.pendingFiles[name] = files.kept;
    if (reply) s.replies[name] = { ...reply };
    changed(name); return true;
  }
  /** #2911: a line added to the composer for the person to edit (after what is typed, on its own line; never twice). */
  function addToDraft(target, line) {
    const d = s.drafts[target] || "";
    if (!target || !line || d.split("\n").includes(line)) return;
    editDraft(target);
    s.drafts[target] = d ? `${d.replace(/\n+$/, "")}\n${line}` : line;
    changed(target);
  }
  /**
   * #2272: reply to a message of this chat — what the bar above the composer shows (its sender and first words); only
   * its row is sent. One at a time per chat: a new one replaces it.
   */
  function startReply(target, m) {
    if (!target || !m || typeof m.boot !== "string" || typeof m.id !== "number") return;
    editDraft(target);
    s.replies[target] = { boot: m.boot, id: m.id, sender: String(m.sender || ""), text: String(m.click?.label ?? m.text ?? "").replace(/\s+/g, " ").trim().slice(0, 160),
      media: (m.attachments || []).length ? ((m.attachments || []).some(a => a.kind === "photo") ? "photo" : "document") : undefined };
    changed(target);
  }
  function clearReply(target) { if (s.replies[target]) { editDraft(target); delete s.replies[target]; changed(target); } }
  /**
   * #2272: the quoted message, drawn for a jump: in what this chat holds, or after reading the longest history the
   * server keeps for it (the newest 500). false: no longer kept.
   */
  async function findQuoted(name, key, own) {
    const has = () => (s.msgs[name] || []).some(m => `${m.boot}-${m.id}` === key);
    if (has()) return true;
    // #5135 review: this lookup owns a hold on the live 500 from its read — a guest's or a read-only page has no archive to
    // fall back on, so what the read brought must stay to be shown, whatever the reader scrolls or the thread redraws
    // meanwhile. `own`: the caller's token — it keeps the hold past the lookup until it settles it (quoteSettled, at the
    // reveal); without one, the hold ends with the lookup. Its own merge keeps the full window regardless.
    const token = own || {};
    holdQuote(name, token);
    let moved = false;                                 // M-5223: the list was replaced while this read was out
    try {
      if (!s.paging[name]?.detached) {
        const list = listOf(name);
        const r = await api("GET", `/ui/history?instance=${encodeURIComponent(name)}&limit=500`);
        // Another jump's page, Jump to latest or a gap put a new list there: this answer is not for
        // it, and this older lookup does not replace it either. A lookup that found nothing changed no list.
        moved = listOf(name) !== list;
        if (!moved && !s.paging[name]?.detached && r && Array.isArray(r.messages)) {
          s.msgs[name] = R().mergeMessages(s.msgs[name], r.messages, Math.max(capOf(name), 500)); settleOutgoing(name); changed(name, "msgs");
          if (!s.gapped.has(name)) recovered(name);
        }
      }
      // M-3272: past the newest 500 — the archive's page around it (a search or pin jump to an older message).
      if (!moved && !has()) await loadAround(name, key);
    } catch { /* the jump says it is not there */ }
    const found = has();
    if (!found || !own) quoteSettled(name, token, false);
    return found;
  }

  // ── M-3272: scroll-back. Older pages come only when the reader reaches the very top (loadOlder, no prefetch); at most
  // SCREEN_MAX messages are held — past it the far end is unloaded (the newest: `detached`, live messages wait in `held`;
  // the oldest: `olderMore`), and read again as the reader scrolls back to it (loadNewer / loadOlder). A jump to a message
  // no longer held loads the page around it (loadAround). The host serves them from its archive past the 500-message
  // window (GET /ui/history/older | newer | around: an admin's; a guest gets none — it is refused, so nothing more).
  function pagingOf(name) { return (s.paging[name] ??= {}); }
  /**
   * #4103 review F1: each chat's paging generation. A jump (loadAround), Jump to latest (backToLatest) and a stream gap
   * replace what is held; a page still in flight then belongs to a list that is gone — merged into the new one it left a
   * silent hole (the around page plus an old page, everything between never shown). Bumped by each of those; a page
   * whose generation moved (or whose paging state was replaced) is dropped.
   */
  const pageGen = new Map();
  const genOf = (name) => pageGen.get(name) ?? 0;
  const bumpGen = (name) => { pageGen.set(name, genOf(name) + 1); return genOf(name); };
  /**
   * M-5223: which list a chat holds: another one after a jump's page, Jump to latest or a gap. Not the generation above:
   * that moves with a jump that found nothing too, which leaves the list as it is.
   */
  const listGen = new Map(); let gaps = 0;
  const newList = (name) => listGen.set(name, (listGen.get(name) ?? 0) + 1);
  const listOf = (name) => `${gaps}-${listGen.get(name) ?? 0}`;
  const stale = (name, gen, p) => genOf(name) !== gen || s.paging[name] !== p;
  /**
   * How many messages a chat holds: SCREEN_MAX once the reader has paged back; while they read up the live chat, 500;
   * else what a reload reads (LIVE_HELD). M-4381: a chat left open on a busy agent filled to 500 and stayed there (F5
   * starts from 200), and every redraw of it cost two and a half times as much — typing lagged until F5. At the newest
   * end the oldest go as new ones come, as a reload would have them; reaching the top reads them again (loadOlder).
   */
  function capOf(name) {
    if (s.paging[name]?.olderMore !== undefined || s.paging[name]?.detached) return SCREEN_MAX;
    return readingUp.has(name) || quoteHolds.has(name) ? 500 : LIVE_HELD;
  }
  /** M-4381: the chats whose reader is scrolled up from the newest (the thread says so as it reports its Jump pill). */
  const readingUp = new Set();
  function setReadingUp(name, up) { if (up) readingUp.add(name); else readingUp.delete(name); }
  /**
   * #5135 review: each quote lookup's own hold on the live 500 (name → the lookups' tokens), from its read until its quote
   * is shown or given up. Scrolling and redraws never touch it; a token releases only its own hold.
   */
  const quoteHolds = new Map();
  function holdQuote(name, token) {
    const held = quoteHolds.get(name) || new Set();
    held.add(token); quoteHolds.set(name, held);
  }
  /** A lookup's quote was shown (`shown`: the reader is up there now — the scroll state holds from here) or given up. */
  function quoteSettled(name, token, shown) {
    if (shown) readingUp.add(name);
    const held = quoteHolds.get(name);
    if (!held || !token || !held.delete(token)) return;
    if (!held.size) quoteHolds.delete(name);
  }
  const keyOfRow = (m) => `${m.boot}-${m.id}`;
  /**
   * The reader is at the very top: the PAGE_SIZE messages before the oldest held. False: none (more), or busy. `fill`: nobody
   * scrolled — Focus hides most of the thread and it asks for more to show. The reader is at the newest end then, so a page
   * that would unload it is not read (M-6005).
   */
  async function loadOlder(name, { fill = false } = {}) {
    const p = pagingOf(name), rows = s.msgs[name] || [], gen = genOf(name);
    if (fill && rows.length + PAGE_SIZE > SCREEN_MAX) return false;
    if (p.busy || p.olderMore === false || !rows.length || s.kept[name]) return false;   // M-5444: the kept rows are about to be replaced
    p.busy = true;
    try {
      const r = await api("GET", `/ui/history/older?instance=${encodeURIComponent(name)}&before=${keyOfRow(rows[0])}&limit=${PAGE_SIZE}`);
      if (stale(name, gen, p)) return false;                            // what it was for was replaced meanwhile
      if (!r || !Array.isArray(r.messages)) { p.olderMore = false; return false; }
      let next = R().mergeMessages(r.messages, s.msgs[name] || [], Infinity);
      if (fill && next.length > SCREEN_MAX) return false;               // messages came meanwhile: left as if never asked for
      p.olderMore = r.more === true;
      if (!r.messages.length) return false;
      if (next.length > SCREEN_MAX) { next = next.slice(0, SCREEN_MAX); p.detached = true; }     // the newest end unloaded
      s.msgs[name] = next;
      changed(name, "page");
      return true;
    } catch { return false; } finally { p.busy = false; }
  }
  /** Scrolled back down to what is held, the newest unloaded: the next PAGE_SIZE; the live end reached: attached again. */
  async function loadNewer(name) {
    const p = pagingOf(name), rows = s.msgs[name] || [], gen = genOf(name);
    if (p.busy || !p.detached || !rows.length) return false;
    p.busy = true;
    try {
      const r = await api("GET", `/ui/history/newer?instance=${encodeURIComponent(name)}&after=${keyOfRow(rows[rows.length - 1])}&limit=${PAGE_SIZE}`);
      if (stale(name, gen, p)) return false;
      if (!r || !Array.isArray(r.messages)) return false;
      let next = R().mergeMessages(s.msgs[name] || [], r.messages, Infinity);
      if (r.more !== true) { next = R().mergeMessages(next, p.held || [], Infinity); p.detached = false; p.held = []; }
      if (next.length > SCREEN_MAX) { next = next.slice(next.length - SCREEN_MAX); p.olderMore = true; }   // the oldest unloaded
      s.msgs[name] = next;
      if (!p.detached) settleOutgoing(name);
      changed(name, "page");
      return true;
    } catch { return false; } finally { p.busy = false; }
  }
  /** The page around one message (a jump): what is held is replaced by it. False: it is in neither window nor archive. */
  async function loadAround(name, key) {
    const gen = bumpGen(name);                                         // a page in flight now belongs to a list going away
    const r = await api("GET", `/ui/history/around?instance=${encodeURIComponent(name)}&key=${encodeURIComponent(key)}&limit=${PAGE_SIZE}`);
    if (genOf(name) !== gen) return false;                             // another jump (or Jump to latest) came after it
    if (!r || !Array.isArray(r.messages) || !r.messages.length) return false;
    const p = pagingOf(name);
    dropKept(name);
    s.msgs[name] = R().mergeMessages([], r.messages, Infinity);
    p.olderMore = r.olderMore === true; p.detached = r.newerMore === true; p.held = [];
    newList(name);
    changed(name, "msgs");
    recovered(name);
    return true;
  }
  /** M-5223: a jump read this chat's messages after its first read had failed: nothing is missing any more. */
  function recovered(name) { s.historyLoaded.add(name); if (s.historyFailed.delete(name)) changed(name, "history"); }
  /** M-5223: "failed" — this chat's history could not be read; "loading" — it is being read again; M-5374: "first" — its first read is
   *  out (nothing of it is known yet); "" otherwise. */
  function historyState(name) {
    const out = historyRequests.has(name);
    if (s.kept[name]) return out || !s.historyFailed.has(name) ? "kept" : "keptFailed";   // M-5444: the copy is on screen; its answer is awaited, or failed
    return s.historyFailed.has(name) ? (out ? "loading" : "failed") : out && !s.historyLoaded.has(name) ? "first" : "";
  }
  /** Jump to latest while scrolled back past an unloaded newest end: the live chat again, as a first visit reads it. */
  async function backToLatest(name) {
    const p = s.paging[name];
    if (!p?.detached) return false;
    const held = p.held || [];
    bumpGen(name); newList(name);
    delete s.paging[name];
    s.historyRead.delete(name); s.historyLoaded.delete(name);   // M-5223: only the held ones are left, so a failed read says so
    s.msgs[name] = R().mergeMessages([], held, 500);
    changed(name, "msgs");
    await openHistory(name);
    return true;
  }
  /** What the thread needs to know: whether older or newer pages remain to be read. */
  function pagingState(name) { const p = s.paging[name] || {}; return { olderMore: p.olderMore !== false, detached: !!p.detached }; }

  // ── Stop the reply under way (the composer's Stop, or Esc). Set before the request goes, so a held Esc or a second
  // click sends nothing more (#1317); "Stopping…" until the agent goes idle, or a minute passes.
  async function cancelReply(target) {
    if (!target || s.cancelling[target]) return;
    s.cancelling[target] = true;
    changed(target);
    let r;
    try { r = await api("POST", `/ui/cancel/${encodeURIComponent(target)}`); }
    catch (err) { r = { error: err && err.message ? err.message : t("chat.disconnected") }; }
    delete s.cancelling[target];
    if (r && !r.error) {
      const wasBusy = R().isBusy(s.exec[target]);
      if (wasBusy) {
        s.stopping[target] = true;
        deps.setTimeout(() => { if (s.stopping[target]) { delete s.stopping[target]; changed(target); } }, 60000);
      }
      deps.toast(`${shownAs(target)}: ${t(wasBusy ? "chat.stopRequested" : "chat.stopSent")}`);
    } else deps.toast(r && r.error ? r.error : t("chat.disconnected"), false);
    changed(target);
  }

  // ── Chat commands (#1269): the instance's own /ctx, /compact, /clear, /model … through POST /ui/command. One command
  // at a time per instance, claimed before the request goes (a double Enter sends nothing more). /clear answers with a
  // confirmation first: asked in the app's dialog, and a yes counts only while `alive()` (the chat that asked is still
  // the one on screen) — the token is the server's, used once, for the instance as it was when asked.
  // M-5491: none for a chat drawn before its agent is known (`hold`), whatever control asks.
  const heldChats = new Set();
  const hold = (name, on) => { if (on) heldChats.add(name); else heldChats.delete(name); };
  async function runCommand(target, command, args, opts = {}) {
    if (!target || heldChats.has(target) || !commandFree(target)) return;
    const alive = opts.alive || (() => true);
    if (!alive()) return;
    const previous = s.commands[target];
    // What it was run with (#4003 review): a list asked for ("/model") is a menu while it loads; a pick ("/model <id>") is not.
    const pending = { command, busy: true, ...(args ? { args } : {}), ...(opts.action && previous?.command === command ? { choices: previous.choices } : {}) };
    s.commands[target] = pending;
    commandLeases.set(target, alive);
    changed(target);
    const post = async (extra) => {
      try { return await api("POST", "/ui/command", { instance: target, command, ...(args ? { args } : {}), ...(opts.action ? { action: opts.action } : {}), ...extra }); }
      catch (err) { return { error: err && err.message ? err.message : t("chat.disconnected") }; }
    };
    let r = await post({});
    if (!alive() || s.commands[target] !== pending) return;
    if (r && r.confirm) {
      const yes = deps.confirm ? await deps.confirm({ title: `/${command}`, message: r.confirm.message, confirmLabel: t(command === "backend" ? "chat.cmdConfirmBackend" : "chat.cmdConfirm"), danger: true }) : false;
      if (!yes || !alive() || s.commands[target] !== pending) { if (s.commands[target] === pending) { delete s.commands[target]; changed(target); } return; }
      r = await post({ confirm: r.confirm.token });
      if (!alive() || s.commands[target] !== pending) return;
    }
    const follow = r && r.follow && r.follow.kind === "compact" ? r.follow : null;
    showCommand(target, r && r.choices ? { command, busy: false, choices: r.choices }
      : r && r.error ? { command, busy: false, error: r.error, ...(opts.action ? { choices: pending.choices } : {}) }
      : { command, busy: false, text: (r && r.text) || "", ...(r && r.report ? { report: r.report } : {}), ...(r && r.sent === true ? { sent: true } : {}), ...(follow ? { compact: follow.id ? "running" : "unknown", watch: follow.id } : {}) });
    changed(target);
  }
  // Board 003648ac: an answer the server marks `sent` leaves by itself; a sent /compact says "compacting…" until the
  // status frame's `compact` (same watch id) says it ended, then leaves when it is done. Everything else — a refusal
  // (even one worded as text), a list to choose from, an answer to read, a compaction timed out, lost or not made — stays.
  function showCommand(target, card) {
    s.commands[target] = card;
    const later = (ms, fn) => deps.setTimeout(() => { if (s.commands[target] === card) { fn(); changed(target); } }, ms);
    const leave = () => { delete s.commands[target]; };
    if (card.busy || card.error || card.choices || ["timeout", "lost", "not_compacted"].includes(card.compact)) return;
    if (card.compact === "running") later(COMPACT_PAGE_LIMIT_MS, () => showCommand(target, { ...card, compact: "timeout" }));
    else if (card.compact === "done") later(COMPACT_DONE_CLEAR_MS, leave);
    else if (card.compact === "unknown") later(COMPACT_UNKNOWN_CLEAR_MS, leave);
    else if (card.sent === true) later(SENT_CLEAR_MS, leave);
  }
  /** The status frame's word on a followed /compact: done, not compacted (kiro said so, board 907c7899), timed out, or lost. */
  function noteCompact(name, view) {
    const c = s.commands[name];
    if (!c || c.compact !== "running" || !view || view.id !== c.watch || !["done", "not_compacted", "timeout", "lost"].includes(view.state)) return;
    showCommand(name, { ...c, compact: view.state });
    changed(name);
  }
  function dismissCommand(target) { delete s.commands[target]; commandLeases.delete(target); changed(target); }
  /**
   * The `models` stream event (a sign-in ended, or a discovery that outlasted the menu's wait finished): a /model menu still
   * open on this card reads its list again, in place. It is the same plain `/model` read the menu opened with — it applies
   * no model — and it lands only while the card is still the one on screen and the lease it was run under is alive: a pick,
   * Refresh, another command, a dismissal or a page that moved on in the meantime all retire it. The "more" view (its own
   * action) and /backend's steps are not re-read.
   */
  async function reloadModelMenu(event) {
    const only = event && typeof event.backend === "string" ? event.backend : null;
    for (const target of Object.keys(s.commands)) {
      const card = s.commands[target], alive = commandLeases.get(target);
      if (!card || card.command !== "model" || card.busy || card.error || !card.choices || card.choices.step === "backend") continue;
      if ((card.choices.actions || []).includes("refreshAll") || !alive || !alive()) continue;
      const backend = instanceBackends.get(target);
      if (only && backend && backend !== only) continue;
      if (modelRereads.has(target)) { modelRereads.set(target, true); continue; }   // read once more when this one is back
      modelRereads.set(target, false);
      try {
        let shownCard = card;
        do {
          modelRereads.set(target, false);
          let r;
          try { r = await api("POST", "/ui/command", { instance: target, command: "model" }); } catch { break; }
          if (!alive() || s.commands[target] !== shownCard || !r || r.error || !r.choices || r.choices.step === "backend") break;
          shownCard = { command: "model", busy: false, choices: r.choices };
          showCommand(target, shownCard);
          changed(target);
        } while (modelRereads.get(target));
      } finally { modelRereads.delete(target); }
    }
  }
  /** Whether a command can start for `target` now (none is out): checked before a typed command line is consumed. */
  const commandFree = (target) => !(s.commands[target] && s.commands[target].busy);

  /**
   * M-2260: the catch-up after a long absence brought only the newest messages ("gap"): every chat this page holds may
   * have a hole. Each reads its newest history again — the one on screen now, the others when they are next opened.
   */
  function onGap() {
    for (const name of new Set([...Object.keys(s.msgs), ...s.historyRead])) { s.historyRead.delete(name); s.gapped.add(name); }
    gaps++;
    s.paging = {};                         // M-3272: read again as a first visit — scroll-back starts over from the newest
    for (const name of pageGen.keys()) bumpGen(name);   // #4103 review F1: a page in flight belongs to the list a gap replaces
    for (const name of shown()) void openHistory(name);
  }
  /** Wire the store to the app's stream, for the life of the page. */
  function attach(stream) {
    stream.on("gap", onGap);
    stream.on("status", applyStatus);
    stream.on("activity", applyActivity);
    stream.on("message", ingest);
    stream.on("messages", ingestMany);                                  // M-4381: a catch-up, one redraw per chat
    stream.on("agent_reply_live", liveReplies.receipt);
    stream.on("delivery", (d) => applyDeliveries([d]));
    stream.on("deliveries", applyDeliveries);
    stream.on("prompt", onPrompt);
    stream.on("prompts", applyPrompts);
    stream.on("prompt_resolved", resolvePrompt);
    stream.on("reply_buttons", applyReplyButtons);
    stream.on("secret_request", applySecretRequest);   // M-4302 P2
    stream.on("reactions", applyReactions);                              // #2305
    stream.on("clock", noteServerClock);                                  // #1823
    stream.on("models", reloadModelMenu);
  }

  return {
    state: s,
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    rev: () => rev,
    setCurrent(name) { focused = null; s.current = name; },
    setReadingUp, quoteSettled,
    show,
    onAgentReply: liveReplies.subscribe,
    unsentWork, keptDrafts, restoreDrafts, draftSource,
    attach, applyStatus, applyActivity, ingest, ingestMany, applyDeliveries, openHistory, onGap,
    onPrompt, applyPrompts, resolvePrompt, answerPrompt, answerByNonce, holdPrompt, releasePrompt, promptsFor,
    applyReplyButtons, clickReplyButton, applySecretRequest, sendNow,
    uploadFile, send, sendQuickReply, sendReview, forgetReview, retryOutgoing, resendMessage, canResend, deleteOutgoing, cancelOutgoing, putBackOutgoing, threadRows, showWaiting, addFiles, removeFile, attachPastedText, fileBackAsText, isPasted, setDraft,
    startReply, clearReply, findQuoted, settledMessages, showKept, keptAt: (name) => s.kept[name]?.saved ?? null, keptLookup: (name) => lookups.get(name) ?? null, keptBelow: (name) => s.kept[name]?.below ?? null, keptHead: (name) => s.kept[name]?.head ?? null, loadOlder, loadNewer, loadAround, backToLatest, pagingState, addToDraft, captureDraft, draftCurrent, clearCapturedDraft, acceptDraft,
    cancelReply, isUser, runCommand, hold, dismissCommand, commandFree, reloadModelMenu,
    allHidden: (name) => s.allHidden.has(name), recentUserMessages: (name) => s.recentUserMessages[name] ?? 0, historyState,
  };
}
