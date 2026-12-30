// #3226 B: one Hub room's chat as the shared thread (/assets/chat-thread.js) draws it — the room's entries read over the
// Hub's API (hub-client.js), turned into the fleet thread's messages (hubEntryToMessages, the one mapping D, E and F
// extend), polled while the room is shown, and the asker's own questions sent.
//
// Polling: at most once per POLL_MS (the server paces each session's room at the same rate and answers a faster read
// with backpressure), one request at a time, paused while the page is hidden. Unanswered entries are read again (from
// just before the oldest open one); answered history is kept. The messages answer carries the room itself (its state,
// its grant's end, what its link negotiated: `room.features`), fresh each poll.
import { hubFileAttachment } from "./hub-attachments.js";
import { hubClient } from "./hub-client.js";
import { createHubButtonActions } from "./hub-button-actions.js";

export const POLL_MS = 10_000;
/** The server's page: at most this many entries per read, the oldest first (rooms.read LIMIT 100). */
export const PAGE = 100;
/** How often (every n-th read) an open entry older than the tail page is read from its own place (each in turn). */
export const FAR_EVERY = 6;
/** W2-11 (P7g): max settled live entries retained per direct chat when at the live bottom or parked. */
export const HUB_CHAT_LIVE_HELD = 200;
/** Settled for paging: an uncertain question can still be withdrawn, so keep refreshing it. */
const SETTLED = new Set(["answered", "rejected", "cancelled", "failed"]);
const iso = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : undefined);

/** A question's stage as the thread's delivery mark: waiting (◷), at the fleet (✓), answered (✓✓), refused (!). */
export function stageMark(stage) {
  return stage === "queued" ? "queued" : stage === "delivered" || stage === "consumed" ? "processing" : stage === "answered" ? "delivered"
    : stage === "uncertain" ? "cancelled" : "failed";
}

/**
 * One entry of GET /hub/v1/rooms/:id/messages → the thread's messages: the question (the asker's own, "user"), then the
 * answer (the agent's, under the exposure's name) or, for a question that was not answered, a status line saying why.
 * `question`/`answer` are plain strings (an older tab prints them as text); the files, buttons and quote D, E and F add
 * sit beside them (#3226 seams).
 */
export function hubEntryToMessages(entry, room, { me = "", reason = (code) => code || "", progress } = {}) {
  if (!entry || !Number.isSafeInteger(entry.sequence)) return [];
  const stage = entry.receipt ? entry.receipt.stage : "queued", at = entry.receipt ? entry.receipt.at : undefined;
  const id = entry.sequence * 2, out = [];
  if(entry.reopened)return [{boot:"hub",id,role:"status",sender:"",ts:iso(at),text:reason("direct-reopened"),bare:true}];
  const deliveredLine=progress&&(stage==="delivered"||stage==="consumed")?progress((room&&room.exposureName)||""):null;
  const noReply=entry.receipt?.reasonCode==="finished-without-answer";
  // D: a Hub file in the shared thread's shape (hub-attachments.js); one the renderer cannot take is left out.
  const files = (list) => { const a = Array.isArray(list) ? list.map(hubFileAttachment).filter(Boolean) : []; return a.length ? { attachments: a } : {}; };
  // A closed poll's tally is already in its widget. Its automatic agent prompt was not typed by the asker.
  if (entry.pollResult !== true && entry.ownPost !== true) out.push({ boot: "hub", id, role: "user", sender: me, ts: iso(entry.askedAt) ?? iso(at),
    // A concurrent send can take the pending sequence. Keep the slide with the receipt across that redraw.
    ...(typeof entry.messageId === "string" ? { clientId: entry.messageId } : {}),
    text: entry.expired && entry.question === undefined ? "" : String(entry.question ?? ""), ...(!noReply&&!deliveredLine?{delivery:stageMark(stage)}:{}),
    ...files(entry.questionFiles), ...(entry.questionFiles?.length ? { htmlFileCards: true } : {}), ...(entry.quote ? { quote: entry.quote } : {}) });
  if (entry.reaction && entry.answer && out.length && !entry.questionRemoved && !entry.answerRemoved) {
    out[0].reactions = [entry.answer];
    out[0].instance = room?.exposureName || "";
  } else if (entry.answer !== undefined) {
    const source = entry.ownPost !== true && typeof entry.messageId === "string"
      ? { roomMessage: entry.messageId + ":answer", shareablePreview: true }
      : {};
    out.push({ boot: "hub", id: id + 1, role: "agent", sender: (room && room.exposureName) || "", ts: iso(at), text: String(entry.answer),
      ...source, ...files(entry.answerFiles), ...(entry.buttons ? { buttons: entry.buttons } : {}) });
  } else if ((stage === "queued" && ["sharing-policy-wait","sharing-owner-decision"].includes(entry.receipt?.reasonCode)) || stage === "rejected" || stage === "cancelled" || stage === "failed" || stage === "uncertain") {
    out.push({ boot: "hub", id: id + 1, role: "status", sender: "", ts: iso(at), text: reason(entry.receipt && entry.receipt.reasonCode, stage, (room&&room.exposureName)||""), ...(noReply?{bare:true}:{}) });
  }
  if(deliveredLine&&entry.answer===undefined)out.push({boot:"hub",id:id+1,role:"status",sender:"",text:deliveredLine,bare:true});
  return out;
}

/**
 * The store of one room: `subscribe(fn)` (fn(incoming) on any change, with senders only for new answers) → unsubscribe; `messages()`, `room()`, `working()` (the
 * question being worked on, if any: { since }), `closed()`, `loaded()` (first successful history read); `refresh()` (a read now); `send(text, extras)`;
 * F's `clickButton(setId, index)`, `vote(setId, options)`, `busy(setId)`, `mine(setId)`; `stop()`.
 */
export function createHubChatStore(room, { client = hubClient(), me = "", reason, progress, timers = globalThis, doc = typeof document !== "undefined" ? document : null, onEvict = null } = {}) {
  const subs = new Set();
  const st = { live: true, parked: false, revalidating: false, verified: true, readingUp: false, timer: 0, inflight: false, entries: [], room: { ...room }, closed: false, loaded: false, error: null, accessDenied: false, accessEpoch: 0, availabilityEpoch: 0, pending: [], full: false, reads: 0, farTurn: 0 };
  // Announcements keep their existing sender batches. Motion gets thread keys
  // only for live polls, never for pages filling a gap after an outage.
  let historyComplete = false, recovering = false;
  const pendingSequence = index => (st.entries.at(-1)?.sequence || 0) + 1 + index;
  const emit = (incoming, arrivals) => { for (const fn of subs) { try { fn(incoming, arrivals); } catch { /* a subscriber's own failure */ } } };
  const trimLive = () => {
    if ((!st.parked && st.readingUp) || st.entries.length <= HUB_CHAT_LIVE_HELD) return;
    const tailStart = st.entries.length - HUB_CHAT_LIVE_HELD;
    // Keep newest HUB_CHAT_LIVE_HELD entries plus any older unsettled / open-button entries so active turns never drop.
    st.entries = st.entries.filter((e, idx) => idx >= tailStart || !SETTLED.has(e.receipt && e.receipt.stage) || e.buttons?.state === "open");
  };
  const wipe = () => {
    st.entries = []; st.pending = []; st.loaded = false; st.verified = false; st.revalidating = false;
  };
  const merge = (got) => {
    const byId = new Map(st.entries.map((e) => [e.messageId, e]));
    const answers = [];
    for (const e of got) {
      // The first read can span several pages. Later polls revisit unanswered questions and open buttons.
      if (historyComplete && e.answer !== undefined && !e.reopened && byId.get(e.messageId)?.answer === undefined)
        answers.push({ boot: "hub", id: e.sequence * 2 + 1 });
      const next = { ...byId.get(e.messageId), ...e };
      // A returned entry is complete: removed/retained-away controls must not survive in the cache.
      if (!e.buttons) delete next.buttons;
      byId.set(e.messageId, next);
    }
    st.entries = [...byId.values()].sort((a, b) => a.sequence - b.sequence);
    trimLive();
    return answers;
  };
  const schedule = (ms) => { timers.clearTimeout(st.timer); if (st.live && !st.closed && !st.parked) st.timer = timers.setTimeout(poll, ms); };
  async function poll() {
    // S-344 F8: a read asked for while one is on its way (a button's answer, the tab coming back, "check again") follows it,
    // instead of waiting a whole POLL_MS: the answer it was asked for may have landed after the running read began.
    if (st.inflight) { st.again = true; return; }
    if (!st.live || st.closed || st.parked) return;
    if (doc && doc.hidden) { recovering = true; schedule(POLL_MS); return; }
    st.inflight = true;
    const accessEpoch = st.accessEpoch, availabilityEpoch = st.availabilityEpoch;
    // Unsettled entries are read again (from just before the oldest one) — but a full page means there is more after
    // it: read on from the last one first, so an old open entry can never pin the read to the same page (#3246 review).
    const last = st.entries.length ? st.entries[st.entries.length - 1].sequence : 0;
    // Keep one response slot for an unseen entry: PAGE known rows would hide every newer row behind LIMIT PAGE.
    const tail = Math.max(0, last - PAGE + 1);
    const open = st.full ? null : st.entries.find((e) => !SETTLED.has(e.receipt && e.receipt.stage) || e.buttons?.state === "open");
    // The tail page is always read again (the newest entries' stages move); an open entry older than that is read from
    // its own place only every FAR_EVERY-th read, so it never holds back the newer ones (#3246 review, residual).
    // Every FAR_EVERY-th read goes back to one of them, in turn (#3261 review: each old unsettled entry, not only the oldest).
    st.reads += 1;
    const old = st.full ? [] : st.entries.filter((e) => e.sequence - 1 < tail && (!SETTLED.has(e.receipt && e.receipt.stage) || e.buttons?.state === "open"));
    const far = old.length > 0 && st.reads % FAR_EVERY === 0 ? old[(st.farTurn++) % old.length] : null;
    const after = far ? far.sequence - 1 : open ? Math.max(open.sequence - 1, tail) : last;
    let r;
    try { r = await client.read(st.room.id, after); } catch { r = { ok: false, code: "unreachable" }; }
    st.inflight = false;
    const again = st.again === true; st.again = false;
    if (!st.live || st.closed) return;
    if (r.ok) {
      if (accessEpoch !== st.accessEpoch && st.accessDenied) return;
      const got = r.entries || [], known = st.entries.length ? st.entries[st.entries.length - 1].sequence : 0;
      const answers = merge(got);
      // More may follow only when a page came back full AND reached past what was known (a re-read tail page of exactly
      // PAGE rows is not "more").
      st.full = got.length >= PAGE && got[got.length - 1].sequence > known;
      // The room as the server says it now. Its quota is the server's to give: absent means withdrawn (the owner hid it,
      // the grant is gone), never "unchanged" — a band once shown must not outlive that. An answer with no room at all
      // (an older Hub) keeps what is known.
      // A send can learn a pause while this older history read is held. Only a read begun after
      // that refusal may restore availability; keep its history, but never undo the newer refusal.
      const availabilityCurrent = availabilityEpoch === st.availabilityEpoch;
      if (r.room && availabilityCurrent) { st.room = { ...st.room, ...r.room }; if (!Object.prototype.hasOwnProperty.call(r.room, "quota")) delete st.room.quota; }
      st.pending = st.pending.filter((p) => !st.entries.some((e) => e.messageId === p.messageId));
      if (r.room && accessEpoch === st.accessEpoch) st.accessDenied = false;
      if (!st.full) historyComplete = true;
      st.loaded = true; st.verified = true; st.revalidating = false; st.error = null;
      emit(answers.length ? answers.map(() => ({ sender: st.room.exposureName, reply: true })) : undefined,
        recovering ? undefined : answers);
      if (!st.full) recovering = false;
      schedule(availabilityCurrent && !again ? POLL_MS : 0); return;
    }
    recovering = true;
    if (r.code === "revoked" || r.code === "not-found") { st.closed = true; wipe(); onEvict?.(); emit(); return; }
    if (r.code === "denied") { st.accessDenied = true; st.accessEpoch++; wipe(); onEvict?.(); }
    else if (st.revalidating) { st.verified = false; st.revalidating = false; }
    st.error = r.code || "failed"; emit();
    schedule(r.code === "backpressure" ? Math.max(POLL_MS, (r.retryAfter || 10) * 1000) : POLL_MS);
  }
  const onVisible = () => { recovering = true; if (doc && !doc.hidden && !st.parked) schedule(0); };
  if (doc) doc.addEventListener("visibilitychange", onVisible);
  poll();
  const newKey = () => {
    if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
    const b = new Uint8Array(16); crypto.getRandomValues(b); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    const x = [...b].map((v) => v.toString(16).padStart(2, "0")).join("");
    return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
  };
  const actions = createHubButtonActions({ id: room.id, get features() { return st.closed ? [] : st.room.features; } }, {
    client, entries: () => st.entries, refresh: () => schedule(0), changed: emit,
  });
  return {
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    room: () => st.room,
    closed: () => st.closed,
    accessDenied: () => st.accessDenied,
    loaded: () => st.loaded,
    readyForDisplay: () => st.live && !st.closed && !st.accessDenied && st.verified && !st.revalidating,
    isParked: () => st.parked,
    setReadingUp(on) {
      const next = !!on;
      if (st.readingUp === next) return;
      st.readingUp = next;
      if (!next) trimLive();
    },
    park() {
      if (!st.live) return;
      st.parked = true; st.readingUp = false;
      timers.clearTimeout(st.timer);
      trimLive();
    },
    resume() {
      if (!st.live || st.closed || st.accessDenied) return false;
      st.parked = false; st.revalidating = true; recovering = true;
      emit();
      void poll();
      return true;
    },
    error: () => st.error,
    entries: () => st.entries,
    messages() {
      const shown = st.entries.flatMap((e) => hubEntryToMessages(e, st.room, { me, reason, progress }));
      // A question just sent shows at once (the next read brings its entry and replaces it).
      const pend = st.pending.flatMap((p, i) => hubEntryToMessages({ messageId: p.messageId, sequence: pendingSequence(i), askedAt: p.at, receipt: { stage: "queued", at: p.at }, question: p.text, ...(p.files ? { questionFiles: p.files } : {}) }, st.room, { me, reason, progress }));
      return [...shown, ...pend];
    },
    /** The question the agent is working on now (the oldest "consumed" one), with when it started; null when none. */
    working() {
      // M-3596: also from the moment the Hub handed it to the agent (startedAt), long before its "consumed" evidence.
      const w = st.entries.find((e) => e.receipt && e.answer === undefined && (typeof e.startedAt === "number" || e.receipt.stage === "consumed"));
      return w ? { since: typeof w.startedAt === "number" ? w.startedAt : w.receipt.at } : null;
    },
    refresh() { schedule(0); },
    /** #3226 D2: send passes `extras.files` to the client as given (hub-attachments checks the mark). */
    filesV1: true,
    async send(text, extras = {}) {
      const q = String(text || "").trim();
      // M-4144: an image alone is a question (the Hub takes empty words with files).
      if ((!q && !(Array.isArray(extras.files) && extras.files.length)) || st.closed) return { ok: false, code: "invalid" };
      let r;
      try { r = await client.ask(st.room.id, newKey(), q, extras); } catch { r = { ok: false, code: "unreachable" }; }
      if (!r.ok && r.code === "sharing-paused" && st.live) { st.availabilityEpoch++; st.room = { ...st.room, exposureState: "paused" }; emit(); schedule(0); return r; }
      if (!r.ok) { if (r.code === "denied" && st.live) { st.accessDenied = true; st.accessEpoch++; emit(); } if (r.code === "revoked") { st.closed = true; emit(); } return r; }
      // Prism (#4811): the files go with the pending row (an image alone would otherwise show as an empty row). A history
      // read can bring this message back before the POST's answer arrives: then its row is there already, and no second one.
      const fresh = !st.entries.some((e) => e.messageId === r.receipt.messageId) && !st.pending.some((p) => p.messageId === r.receipt.messageId);
      if (fresh) st.pending.push({ messageId: r.receipt.messageId, text: q, at: r.receipt.at || Date.now(), ...(Array.isArray(extras.shown) && extras.shown.length ? { files: extras.shown } : {}) });
      emit(undefined, fresh ? [{ boot: "hub", id: pendingSequence(st.pending.length - 1) * 2 }] : undefined);
      return r;
    },
    clickButton: actions.clickButton,
    vote: actions.vote,
    busy: actions.busy,
    mine: actions.mine,
    stop() {
      st.live = false; st.parked = false; actions.stop(); timers.clearTimeout(st.timer); subs.clear();
      wipe();
      if (doc) doc.removeEventListener("visibilitychange", onVisible);
    },
  };
}
