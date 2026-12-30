// #1408 §3/§5: the app's one source of live updates, for the whole page whatever panel is showing.
//
// The mode comes from the server (<body data-mode / data-web-transport>):
// - local, signed in: ONE EventSource on /ui/events; while it is silent or down, /ui/poll every 5 s until it speaks.
// - the public link (data-web-transport="poll"): NO EventSource; /ui/poll from the start. M-3278: the fixed (named) link's
//   admin page has no poll mark and streams as locally (a quick tunnel buffers a stream; guests and read sessions poll).
// - View-only (step 2): neither.
// A proxy that buffers a stream looks exactly like a server that never sends, so a stream that says nothing is treated
// as no stream. Every read here is on the #1374 passive list: no timer here ever counts as the person's activity.
// The poll's cursor is the stream's cursor; ticks and prompts come with every poll, so nothing is re-read elsewhere.
//
// Catching up (#1425 review): a listener that attached after the stream opened (the chat loading only on Retry) missed
// the frames sent on connect, and a healthy stream sends only status after that. catchUp() reads /ui/poll once — and
// orders it against the live stream: while that read is in flight, live events are held, and once its snapshot is
// applied they are replayed in arrival order, so an answer or a new prompt that came meanwhile is never undone by the
// older snapshot. A failed read is retried a few times with a growing delay, and then waits for the person (Retry);
// the state is told as "hydration" events. Polls never overlap: a poll asked for while one runs follows it.
//
// Reconnecting (#1580): a fleet restart drops every open tab's stream at once, and used to have each tab retry through
// the browser's own EventSource loop (about every 3 s) AND poll every 5 s, both forever, hidden or not — through a
// relay (WSL2's wslrelay, a tunnel) that is dozens of fresh connections per tab per minute. Now this file owns it:
// - a dropped stream is closed (no browser retry) and reopened on a capped exponential backoff with jitter (about
//   1, 2, 4, 8, 16, then 30 s; each 50–100 % of its step). One EventSource at a time, ever.
// - a stream that fails before it speaks is followed by ONE /ui/poll probe: answered → the fleet is up and only the
//   stream is broken (a buffering proxy): poll every 5 s as before (M-5953: every 30 s while the page is hidden, and at
//   once when it is shown again), and keep retrying the stream on the backoff; not
//   answered → "reconnecting", and no poll loop at all. The public link's poll loop backs off the same way.
// - a step due while the tab is hidden waits until it is shown again (a live stream stays open: Needs you).
// - every reconnect catches up once the new stream speaks (catchUp(), with the page's cursor — #1566/#1578), so what
//   was said meanwhile is shown, once.
// - a 401 is the session ending: nothing is retried (agend-auth.js says so).
// - M-2260: a catch-up after a long absence carries only the newest messages (the server's budget) and says so
//   (`truncated`): "gap" tells the chats to read their newest history again — it converges like a reload, never by
//   asking a slow link for hours of replies in one answer.
// - suspend()/resume(): the page is leaving (pagehide) / came back from the back-forward cache.
//
// Coming back (M-5148): a phone freezes a page in the background and its connection dies without a word: the page then
// waited for its silence limit (30 s) or its next poll before it asked. Shown again, it reads what it missed at once. After
// a silence longer than a healthy connection ever keeps (RETURN) it also lets go of what it had and reconnects; after a
// shorter one it cannot know yet, so it keeps its stream and lets go when the next heartbeat is overdue.

import { createStatusChanges } from "./status-changes.js";

// #1218: steps_tick — an instance's transcript moved while a Log watches it (SSE only: a poll page asks the Log itself).
// #1918: traffic — a message between instances moved; delegation — a task opened, or its report closed it (SSE only: the
// org canvas reads /ui/traffic when it has no stream).
// #2233: backend_login — a dashboard sign-in started, moved or ended (no details: the page reads its own view).
// models — a backend's model list changed (a sign-in ended, a discovery finished): `{ backend }`, SSE only; an open
// /model menu or Settings model field reads its list again.
// alpha.2 (M-2300): agent_proposals — an agent's Windows request came or was decided (no details: a web-only fleet's
// owner reads GET /ui/agent-proposals).
// tasks — the task board changed: the card numbers a write touched (SSE only: the board reads again when it is shown).
// task_wakes — where a comment of a card stands changed (a notice was handed to delivery, delivered, read, failed): `{ ids }`, the card
// numbers and nothing else (SSE only: an open card reads itself again, and the unread is read again).
// offices — the stored offices changed ({ rev }; SSE only: the Office view reads /ui/offices again).
// office_skins — a skin pack was uploaded or deleted ({ rev }; SSE only: the Office view reads /ui/office-skins again).
// office_acts — the agents' live acts in the Office view changed ({ acts }, #2578; a poll page reads /ui/office-acts).
// pins — an agent's pinned messages changed ({ instance, rev }, M-3271; SSE only: its open chat reads /ui/pins again).
// contact-auth — an agent's contact permissions or one of its contact requests changed ({ instance, ticketId?, revision },
// M-3339; SSE only: an open Permissions tab or Authorizations page reads its own scoped route again).
// gap — M-4381: a reconnect's replay (Last-Event-ID) left older messages out, as a truncated poll does (M-2260).
// status_changes — M-5149: what moved in the status since this stream's last one; told to the page as a whole `status`.
// page_shares / office_shares — M-5822: an open share started or ended (SSE only: open share dialogs/buttons refresh).
const EVENTS = ["status", "status_changes", "message", "agent_reply_live", "delivery", "deliveries", "prompt", "prompts", "prompt_resolved", "activity", "needs", "reply_buttons", "secret_request", "reactions", "steps_tick", "clock", "traffic", "delegation", "backend_login", "models", "tasks", "task_wakes", "offices", "office_skins", "office_acts", "office_pack_changes", "office_shares", "page_shares", "agent_proposals", "pins", "contact-auth", "request-context-control", "gap", "notice"];
const MAX_HELD = 1000;                    // live events held during one catch-up read; more → read again afterwards
const RETRY_DELAYS = [1000, 2000, 4000];  // after the first failed catch-up read; then it waits for Retry
const POLL_LIMIT_MS = 10000;              // a poll that has not answered by then counts as failed
const MAX_OVERFLOW_READS = 3;            // reads again after dropped live events, within one catch-up
// #1580: the reconnect backoff — step n waits min(cap, base·2ⁿ), drawn from 50–100 % of that (jitter: tabs that lost
// the fleet together do not come back together).
export const RECONNECT = { baseMs: 1000, capMs: 30000, shutdownMs: 10000 };
export function reconnectDelay(step, random = Math.random) {
  const full = Math.min(RECONNECT.capMs, RECONNECT.baseMs * 2 ** Math.min(step, 20));
  return Math.round(full * (0.5 + random() * 0.5));
}

/** M-5953: how often the poll loop asks: a page nobody sees asks less often. With the stream up there is no loop. */
export const POLL = { shownMs: 5000, hiddenMs: 30000 };

/**
 * M-5148: how long nothing was heard before a page shown again takes its connection for dead (the stream's heartbeat is
 * 10 s, the poll 5 s); how long it was away before it asks at all; how long it waits before asking (a request made in the
 * very turn a phone wakes a page can hang); and how long that first read may take before it is asked again.
 */
export const RETURN = { streamMs: 15000, pollMs: 6500, awayMs: 2000, settleMs: 100, readMs: 4000 };

export function createStream(opts) {
  const env = opts.env || globalThis;
  const listeners = new Map();          // event name → Set of handlers
  // S-354: `ticks` is the server's tick cursor from the last applied poll — the next one carries only the ticks moved since.
  const state = { connection: "connecting", cursor: "", ticks: "", hydration: "none" };
  let sse = null, pollTimer = null, silentTimer = null, closed = false, started = false;
  // #1580: the reconnect step waiting, how many failed in a row, a step waiting for the tab to be shown, a page that left.
  let reconnectTimer = null, attempts = 0, waitingVisible = false, suspended = false, ended = false, retryAt = 0;
  let shutdownUntil = 0;               // monotonic; retained through pagehide/pageshow
  const random = typeof env.random === "function" ? env.random : Math.random;
  const doc = env.document || null;
  const hidden = () => !!(doc && doc.hidden);
  const now = () => (env.performance && typeof env.performance.now === "function" ? env.performance.now() : Date.now());
  // M-5148: the wall clock, not `now()`: a monotonic clock may stand still while the device sleeps.
  const wall = () => (typeof env.wallNow === "function" ? env.wallNow() : Date.now());
  let askedAt = 0, rested = false;                 // M-5953: when the poll loop last asked, and whether it left a turn out since
  let heardAt = 0, hiddenAt = null, returnTimer = null, streamSpoke = false;
  const heard = () => { heardAt = wall(); };
  // Prism on #5750: a reconnected stream says nothing of what came before it listened. A read that began after it did is
  // owed (this names the listening it is owed for; 0: none): until one succeeds a live message never moves the cursor —
  // the next read would start past the hole — and no catch-up is done.
  let owed = 0, listenings = 0;
  const changes = createStatusChanges();          // M-5149: the status as this page's streams told it
  let polling = null, pollAgain = false, pollSeq = 0;   // the poll in flight, whether another was asked for meanwhile
  let held = null;                                // live events held while a catch-up read is in flight
  let catching = null, retryTimer = null, retryWake = null;
  // #1580 review: who owns the work in flight. `readEpoch` moves when the page lets everything go (suspend, end,
  // close): a read, a catch-up or a queued poll begun before it neither emits, nor releases, nor queues, nor decides
  // anything. `epoch` also moves when the stream comes back live: a fallback read's or a probe's late failure must not
  // turn a healthy stream into "reconnecting" — those control decisions belong to the epoch they started in.
  let readEpoch = 0, epoch = 0;

  function emit(name, data, extra) {
    const set = listeners.get(name);
    if (set) for (const fn of [...set]) { try { fn(data, extra); } catch (e) { if (env.console) env.console.error(e); } }
  }
  function sseIngress() {
    try { return Object.freeze({ source: "sse", receivedAt: now() }); } catch { return undefined; }
  }
  function setConnection(c) { if (state.connection !== c) { state.connection = c; emit("connection", c); } }

  // M-2260: a tab the browser froze for hours gets every heartbeat it missed at once when it wakes — thousands of status
  // frames, each a whole snapshot, each redrawing the page (seconds of work before the newest message shows). A status
  // that comes after a quiet moment is delivered at once, as before; more statuses before the next turn of the page's
  // task loop replace the waiting one, delivered then — or before any other event, so the order of events never changes.
  // The next turn is a 0 ms timer: in a hidden tab the browser may run it late (a minute when throttled) — a status
  // then waits that long while nobody looks (Needs you, the title's count and notifications ride `needs`, never held).
  let pendingStatus = null, statusBurst = false;
  const turn = () => env.setTimeout(endBurst, 0);
  function endBurst() { statusBurst = false; flushStatus(); }
  function flushStatus() { const d = pendingStatus; pendingStatus = null; if (d !== null) live("status", d, null); }
  function liveStatus(data) {
    if (statusBurst) { pendingStatus = data; return; }
    statusBurst = true; turn();
    live("status", data, null);
  }
  function setHydration(h) { if (state.hydration !== h) { state.hydration = h; emit("hydration", h); } }

  /** A live event: delivered now, or held (in order) while a catch-up snapshot is on its way. */
  function live(name, data, cursor, extra) {
    if (held) {
      if (held.length < MAX_HELD) held.push([name, data, cursor, extra]); else held.overflow = true;
      return;
    }
    if (cursor && !owed) state.cursor = cursor;
    emit(name, data, extra);
    // A full set of open prompts arrives on every (re)connect: whatever a failed catch-up missed is current again.
    // Not while a read is still owed: the prompts are current then, the messages are not.
    if (name === "prompts" && !owed && (state.hydration === "failed" || state.hydration === "retrying") && !catching) setHydration("ok");
  }
  function release() {
    const list = held;
    held = null;
    if (!list) return false;
    for (const [name, data, cursor, extra] of list) { if (cursor && !owed) state.cursor = cursor; emit(name, data, extra); }
    return !!list.overflow;
  }

  /**
   * One /ui/poll; resolves { ok, overflow }: ok when it was read and applied, overflow when more live events arrived
   * meanwhile than could be held (what was held is applied; the rest is recovered by reading again — see below).
   * - Ordered against the live stream, whatever asked for it (the fallback loop, a catch-up, a poll queued behind
   *   another): live events that arrive while it is in flight are held and replayed after its snapshot, so an older
   *   snapshot never lands on top of newer events (#1425 review).
   * - Never two at once: a poll asked for meanwhile runs after it — unless the caller only wants the current read
   *   (`join`, the catch-up): then it waits for that one and queues nothing.
   * - One that has not answered within POLL_LIMIT_MS counts as failed and its late answer is ignored, so a stuck
   *   request never holds up the polls after it (or the live events it holds).
   */
  function pollOnce(opts = {}) {
    if (polling) { if (!opts.join) pollAgain = true; return polling; }
    const mine = ++pollSeq, ep = readEpoch, pays = owed;
    let status = 0;                                  // this read's HTTP status — its own, never another read's
    flushStatus();                                   // a status that came before this read is older than its snapshot
    if (sse && !held) held = [];
    let limit = null;
    const read = (async () => {
      try {
        const ticks = state.ticks ? `&ticks=${encodeURIComponent(state.ticks)}` : "";
        const r = await env.fetch(`/ui/poll?after=${encodeURIComponent(state.cursor)}${ticks}`, { cache: "no-store" });
        status = r.status | 0;
        if (closed || mine !== pollSeq || !r.ok) return false;
        const d = await r.json();
        if (closed || mine !== pollSeq) return false;
        if (typeof d.now === "number") emit("clock", { now: d.now });   // #1823: read just now, handed over at once
        if (d.status) emit("status", d.status);
        // M-4381: a catch-up's messages in one hand-over first (`messages`, one redraw per chat) for a listener that takes
        // them so; then each one to every `message` listener, as before (#5157 review: the Test Room's dialogue). A listener
        // of both knows the batch's own objects (the chat store skips them).
        if ((d.messages || []).length && listeners.get("messages")?.size) emit("messages", d.messages, { source: "poll" });
        for (const m of d.messages || []) emit("message", m, { source: "poll" });
        if (typeof d.cursor === "string") state.cursor = d.cursor;
        // M-2260: the server sent only the newest messages of a long absence (its catch-up budget): the chats read their
        // newest history again, as a reload would, instead of this read carrying everything that was missed.
        if (d.truncated === true) emit("gap", {});
        if (Array.isArray(d.deliveries)) emit("deliveries", d.deliveries);
        if (Array.isArray(d.prompts)) emit("prompts", d.prompts);
        if (Array.isArray(d.reply_buttons)) for (const u of d.reply_buttons) emit("reply_buttons", u);   // #1266
        if (Array.isArray(d.reactions)) for (const u of d.reactions) emit("reactions", u);               // #2305
        if (Array.isArray(d.needs)) emit("needs", { items: d.needs });
        if (Object.hasOwn(d, "requestContextCutover")) emit("request-context-control", d.requestContextCutover);
        if (typeof d.tickCursor === "string") state.ticks = d.tickCursor;
        if (!sse) heard();                              // an answered poll says nothing about the stream beside it
        emit("poll-applied", {});
        return true;
      } catch { return false; /* the next tick, or the catch-up's retry, tries again */ }
    })();
    const timedOut = new Promise((resolve) => { limit = env.setTimeout(() => { if (mine === pollSeq) pollSeq++; resolve(false); }, opts.limitMs || POLL_LIMIT_MS); });
    const p = polling = Promise.race([read, timedOut]).then((ok) => {
      env.clearTimeout(limit);
      // Let go of (suspend, end, close) while it was out: it decides nothing — and touches nothing that is newer.
      if (ep !== readEpoch) return { ok: false, overflow: false, status, stale: true };
      if (mine === pollSeq) pollSeq++;               // whatever this read still does from here on is ignored
      if (polling === p) polling = null;
      if (closed) { held = null; return { ok: false, overflow: false, status }; }
      // #1580: the session ended, whichever read heard it — everything stops here, queued work included.
      if (status === 401) { held = null; end(); return { ok: false, overflow: false, status }; }
      if (ok && pays === owed) owed = 0;
      // Read, but begun before the stream listened: the catch-up reads once more now, and what came live waits for that
      // read too (so nothing newer is shown before what it brings). After a failed read it is delivered, as ever.
      const overflow = ok && owed && catching ? false : release();
      // Live events were dropped: what they changed is recovered by catching up — inside its lifecycle, so a failed
      // recovery read is retried and shown, never taken for done (#1425 review). A catch-up awaiting this read loops.
      if (overflow && !catching) catchUp();
      if (pollAgain) { pollAgain = false; pollOnce(); }
      return { ok, overflow, status };
    });
    return p;
  }
  /** #1580 review: the page lets go of everything in flight — reads, the queued poll, the catch-up and its retry wait. */
  function cancelWork() {
    pendingStatus = null;                            // a page let go of (suspend, end, close) draws no waiting status
    readEpoch++; epoch++;
    owed = 0;                                        // the cursor stands where the last read left it; a new stream owes anew
    pollSeq++; polling = null; pollAgain = false; held = null;
    env.clearTimeout(retryTimer); retryTimer = null;
    const wake = retryWake; retryWake = null;
    catching = null;
    if (wake) wake();                                // the old catch-up settles (false) instead of waiting forever
  }
  /** The 5 s poll: the public link's transport, and a reachable fleet whose stream does not get through. */
  function startPolling(pollNow = true) {
    if (pollTimer || closed || suspended || ended) return;
    heard();
    setConnection("polling");
    askedAt = wall(); rested = false;                // read just now, or in this turn
    if (pollNow) pollTick();
    pollTimer = env.setInterval(() => {
      // Half a turn early counts as due: a browser's timers in a hidden tab come a little off.
      if (hidden() && wall() - askedAt < POLL.hiddenMs - POLL.shownMs / 2) { rested = true; return; }
      void pollTick();
    }, POLL.shownMs);
  }
  /** Shown again, and the poll loop had left turns out: what is on the page may be old, so it asks now (RETURN.settleMs: not in the very turn a phone wakes it). */
  function askSoon() {
    env.clearTimeout(returnTimer);
    returnTimer = env.setTimeout(() => { returnTimer = null; if (pollTimer && rested) void pollTick(); }, RETURN.settleMs);
  }
  async function pollTick() {
    askedAt = wall(); rested = false;
    const ep = epoch;
    const r = await pollOnce();
    if (closed || suspended || ended || ep !== epoch || r.stale || r.ok || r.overflow) return;
    // Not answered: the fleet is not there (a restart). The loop stops — no poll storm — and the backoff takes over.
    stopPolling();
    setConnection("reconnecting");
    scheduleStep();
  }
  function stopPolling() { rested = false; if (pollTimer) { env.clearInterval(pollTimer); pollTimer = null; } }   // no loop, no turn left out
  function alive() {
    if (state.connection !== "live") epoch++;      // back live: earlier fallback/probe failures decide nothing now
    stopPolling();
    attempts = 0;
    env.clearTimeout(reconnectTimer); reconnectTimer = null; waitingVisible = false;
    env.clearTimeout(silentTimer); silentTimer = env.setTimeout(startPolling, 30000);
    setConnection("live");
  }

  // ── #1580: reconnecting ──
  function closeStream() {
    if (sse) { sse.onerror = null; try { sse.close(); } catch { /* already closed */ } }
    sse = null;
    env.clearTimeout(silentTimer); silentTimer = null;
  }
  /** Open the one EventSource. `again`: a reconnect — once it speaks, catch up on what was said while it was away. */
  function openStream(again, from = "") {
    closeStream();
    heard();                                             // counted from here: a stream just asked for is not silent yet
    // M-5149: the status as changes, from the one this page has when the server still knows it. `from`: where the page's
    // first read ended (start()), so what came since is replayed on this stream.
    const rev = changes.rev();
    const es = sse = new env.EventSource(`/ui/events?status=changes${rev ? `&rev=${encodeURIComponent(rev)}` : ""}${from}`);
    let spoke = false; streamSpoke = false;
    silentTimer = env.setTimeout(startPolling, 15000);   // the server sends a status frame the moment a stream opens
    es.addEventListener("shutdown", (e) => {
      if (es !== sse || closed || suspended || ended) return;
      let data;
      try { data = JSON.parse(e.data); } catch { return; }
      if (data?.retry_ms !== RECONNECT.shutdownMs) return;
      shutdownUntil = now() + RECONNECT.shutdownMs + Math.round(random() * 5000);
      cancelWork(); closeStream(); stopPolling();
      env.clearTimeout(reconnectTimer); reconnectTimer = null; waitingVisible = false;
      attempts = Math.max(attempts, 4);
      setConnection("reconnecting");
      scheduleStep(shutdownUntil - now());
    });
    for (const name of EVENTS) {
      es.addEventListener(name, (e) => {
        if (es !== sse) return;                          // a stream this page already let go of
        // Snapshot before parsing or any synchronous connection/hydration observer can consume time.
        const ingress = name === "message" || name === "agent_reply_live" ? sseIngress() : undefined;
        let data;
        try { data = JSON.parse(e.data); } catch { return; }
        heard();
        // A read already out (M-5148: the return's own) began before this stream listened: it does not pay what is owed.
        if (!spoke) { spoke = streamSpoke = true; alive(); if (again) { owed = ++listenings; catchUp(); } }
        else alive();
        // #1823: a clock reading is about now, not about order: it is never held behind a catch-up (it would be stale).
        if (name === "clock") { emit(name, data); return; }
        if (name === "status") { liveStatus(changes.whole(data, data?.status_rev)); return; }
        // Put together as it arrives, before anything may drop or hold it: the next changes start from this one.
        if (name === "status_changes") {
          const status = changes.apply(data);
          if (status) { liveStatus(status); return; }
          closeStream(); setConnection("reconnecting"); scheduleStep();   // not from the status held here: ask for it whole
          return;
        }
        flushStatus();                                   // a status waiting goes first: the order never changes
        live(name, data, name === "message" ? e.lastEventId : null, ingress);
      });
    }
    es.onerror = () => {
      if (es !== sse) return;
      closeStream();                                     // never the browser's own retry loop
      if (closed || suspended || ended) return;
      if (spoke) { setConnection("reconnecting"); scheduleStep(); return; }
      probe();
    };
  }
  /** The stream failed before it spoke: is the fleet there at all? One poll says. */
  async function probe() {
    if (pollTimer) { scheduleStep(); return; }          // already polling: that loop is the probe
    const ep = epoch;
    const r = await pollOnce({ join: true });
    if (closed || suspended || ended || ep !== epoch || r.stale) return;
    if (r.ok) startPolling(false);                       // reachable, the stream does not get through: poll meanwhile
    else setConnection("reconnecting");
    scheduleStep();
  }
  function scheduleStep(delay) {
    if (reconnectTimer || closed || suspended || ended) return;
    const ms = Math.max(delay ?? reconnectDelay(attempts++, random), shutdownUntil - now());
    retryAt = now() + ms;
    emit("retry", { inMs: ms });
    reconnectTimer = env.setTimeout(() => { reconnectTimer = null; step(); }, ms);
  }
  function step() {
    if (closed || suspended || ended) return;
    if (shutdownUntil > now()) { scheduleStep(shutdownUntil - now()); return; }
    if (hidden()) { waitingVisible = true; return; }    // not while nobody looks: the next step waits to be shown
    if (opts.transport === "poll") { pollProbe(); return; }
    openStream(true);
  }
  /** The public link's reconnect step: one poll; answered → the 5 s loop again (it just read), else the next step. */
  async function pollProbe() {
    const ep = epoch;
    const r = await pollOnce();
    if (closed || suspended || ended || ep !== epoch || r.stale) return;
    if (r.ok) { attempts = 0; startPolling(false); }
    else scheduleStep();
  }
  function onVisible() {
    if (hidden()) { hiddenAt ??= wall(); return; }
    const away = hiddenAt === null ? 0 : wall() - hiddenAt;
    hiddenAt = null;
    if (waitingVisible) { waitingVisible = false; step(); if (rested) askSoon(); return; }
    if (closed || suspended || ended || !started) return;
    if (silentTooLong()) { reconnect(); return; }      // it asks as it comes back
    if (rested) { askSoon(); return; }
    if (away < RETURN.awayMs || !sse) return;
    env.clearTimeout(returnTimer);
    returnTimer = env.setTimeout(() => {
      void pollOnce({ join: true, limitMs: RETURN.readMs });
      returnTimer = env.setTimeout(() => { returnTimer = null; if (!closed && !suspended && !ended && silentTooLong()) reconnect(); },
        Math.max(0, RETURN.streamMs - (wall() - heardAt)) + 1);
    }, RETURN.settleMs);
  }
  const silentTooLong = () => wall() - heardAt > (opts.transport === "poll" ? RETURN.pollMs : RETURN.streamMs);
  /** Let go first: frames of the dead connection still queued would only redraw old states, one after another (M-2260). */
  function reconnect() {
    suspend();
    returnTimer = env.setTimeout(() => { returnTimer = null; resume(); }, RETURN.settleMs);
  }
  /**
   * M-5148: what was missed, asked for now — the stream catches up only once it speaks, a round trip later, and that
   * catch-up is still the one that counts (its retries, its Retry). This one is quiet: no answer in time, once more unless
   * the stream spoke meanwhile, and then it leaves it to the stream.
   */
  async function readMissed() {
    const ep = readEpoch;
    for (let i = 0; i < 2; i++) {
      const r = await pollOnce({ join: true, limitMs: RETURN.readMs });
      if (r.ok || r.stale || streamSpoke || closed || ended || ep !== readEpoch) return;
    }
  }
  function end() {
    if (ended) return;
    ended = true;
    cancelWork();
    closeStream(); stopPolling();
    env.clearTimeout(reconnectTimer); reconnectTimer = null;
    setConnection("ended");
  }

  /**
   * Read what is current now, once, ordered against the live stream (see the top). Resolves true once a read was
   * applied. While retries are spent it resolves false and the state stays "failed" until catchUp() is called again.
   * It opens no transport: still the one EventSource, and no polling loop.
   */
  function catchUp() {
    if (closed || ended || shutdownUntil > now()) return Promise.resolve(false);
    if (catching) return catching;
    env.clearTimeout(retryTimer); retryTimer = null;
    setHydration("catching");
    const ep = readEpoch;
    // Settles this catch-up; the page's current one is cleared only if it is still this one (a resume may have
    // started a newer one meanwhile).
    const done = (value, hydration) => { if (catching === me) { catching = null; if (hydration) setHydration(hydration); } return value; };
    const me = (async () => {
      let failures = 0, overflows = 0;
      for (;;) {
        // A poll already on its way will do (its answer reaches the listener that just attached); nothing is queued.
        const { ok, overflow } = await pollOnce({ join: true });
        if (closed || ep !== readEpoch) return done(false);   // let go of (suspend, end — a 401 — or close): no retry
        if (ok && owed) continue;                        // it began before the stream listened: the next one counts
        if (ok && !overflow) return done(true, "ok");
        if (ok) {
          // Read, but live events were dropped meanwhile: not done until a read without that succeeds. At once (nothing
          // failed), and bounded: a stream that floods every read gives up as failed, with Retry.
          if (++overflows > MAX_OVERFLOW_READS) return done(false, "failed");
          continue;
        }
        if (failures >= RETRY_DELAYS.length) return done(false, "failed");
        setHydration("retrying");
        await new Promise((resolve) => { retryWake = resolve; retryTimer = env.setTimeout(resolve, RETRY_DELAYS[failures++]); });
        retryTimer = null; retryWake = null;
        if (closed || ep !== readEpoch) return done(false);
      }
    })();
    catching = me;
    return me;
  }

  /** #1580: the page is leaving (pagehide): the stream and every timer go — nothing is left half-open. */
  function suspend() {
    env.clearTimeout(returnTimer); returnTimer = null;   // a return under way (M-5148) that leaves again: resume() picks it up
    if (closed || !started || suspended) return;
    suspended = true;
    cancelWork();
    closeStream(); stopPolling();
    env.clearTimeout(reconnectTimer); reconnectTimer = null; waitingVisible = false;
  }
  /** #1580: back from the back-forward cache (pageshow, persisted): reconnect at once and catch up. */
  function resume() {
    if (closed || !suspended || ended) return;
    suspended = false;
    epoch++;
    if (shutdownUntil > now()) {
      setConnection("reconnecting"); scheduleStep(shutdownUntil - now()); return;
    }
    attempts = 0;
    if (opts.transport === "poll") { startPolling(); return; }
    openStream(true);
    void readMissed();
  }

  /** A page that polls: the first read's status until its first poll answers (that one is newer, and brings the rest). */
  async function drawFirst(first) {
    const ep = readEpoch, d = first ? await first : null;
    if (d && !state.cursor && !closed && ep === readEpoch) emit("status", d.status);
  }
  async function openAfter(first) {
    const ep = readEpoch, d = await first;
    if (polling) await polling;                          // the chat loaded by a Retry: its catch-up is never beside a stream it does not hold
    if (closed || ep !== readEpoch || sse) return;       // left meanwhile: coming back opens the stream and reads
    if (d && !state.cursor) {
      state.cursor = d.cursor;
      if (typeof d.tickCursor === "string") state.ticks = d.tickCursor;
      live("status", changes.whole(d.status, d.statusRev), null);
    }
    // From where the last read ended (that one, or a catch-up's); neither: the stream opens as it does without a first read.
    openStream(false, state.cursor ? `&after=${encodeURIComponent(state.cursor)}${state.ticks ? `&ticks=${encodeURIComponent(state.ticks)}` : ""}` : "");
  }

  /** Open the transport. Called once every listener that must see the first frames is attached (the chat's store):
   *  a status, prompts or deliveries frame sent on connect is never missed.
   *  M-5149: `first` — the page's first read (early-reads.js: a promise of it, or of null). Its status is drawn at once, and
   *  the stream opens from where that read ended; without one, or once the page let go meanwhile, as ever. */
  function start(first) {
    if (started || closed) return;
    started = true;
    if (opts.mode === "full" && doc && typeof doc.addEventListener === "function") doc.addEventListener("visibilitychange", onVisible);
    if (opts.mode === "full" && opts.transport === "poll") { startPolling(); void drawFirst(first); }
    else if (opts.mode === "full" && first) { heard(); void openAfter(first); }
    else if (opts.mode === "full") openStream(false);
    else setConnection("none");
  }

  return {
    /** Listen to one event ("status", "message", …, "connection" or "hydration"); returns the unsubscribe. */
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(fn);
      return () => listeners.get(name)?.delete(fn);
    },
    start,
    started: () => started,
    catchUp,
    connection: () => state.connection,
    hydration: () => state.hydration,
    cursor: () => state.cursor,
    usesEventSource: () => sse !== null,
    /** #1580: ms until the next reconnect step (0 when none is waiting). */
    retryIn: () => (reconnectTimer ? Math.max(0, retryAt - now()) : 0),
    suspend, resume,
    /** For tests and page unload: nothing is emitted after this. */
    close() {
      closed = true;
      cancelWork();
      stopPolling();
      closeStream();
      env.clearTimeout(reconnectTimer); env.clearTimeout(retryTimer); env.clearTimeout(returnTimer);
      if (doc && typeof doc.removeEventListener === "function") doc.removeEventListener("visibilitychange", onVisible);
    },
    _pollOnce: pollOnce,
  };
}
