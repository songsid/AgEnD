// AGEND-181: which steps belong above which chat reply — a pure function, no DOM, no fetch.
//
// Input: the chat ledger's rows (`rows`: role user/agent/…, `anchor`, `text`, `ts`) and the instance's steps in file order
// (log-steps.ts; the same list the Log tab shows). Output: groups of steps, each placed on a ledger row or at the end:
//
//   • a turn starts at a user step and runs to the next one; `turn_end` closes it;
//   • inside a turn every `reply` tool call closes a segment: the steps since the previous reply (or the turn's start) are
//     what produced THAT reply — thinking, intermediate text, tool calls; the `reply` row itself is the bubble below;
//   • steps after the turn's last reply (the CLI often says one more thing that is never sent) stay on that reply's
//     group as `trailing` once the turn ended; before that they are the live group at the end of the thread.
//
// A segment is placed on its reply's row by the most exact thing that matches, and says which (`level`):
//   id    the reply call's result `messageId` equals the row's `anchor` (what afterReplyRouted records). A call that names
//         an id and finds no such row is never matched by text or time (R4): its segment stays unattached (`none`) or live;
//   text  the start of the call's text equals the start of an agent row's text — rows taken in order, never back (a
//         monotonic cursor: two replies that say the same short thing each get their own row) — and inside the call's own
//         turn, as for `time` (R4: an in-flight reply must not take the row of the next user's reply that says the same);
//   time  an unclaimed agent row written within TIME_SLACK_MS of the call, and inside the call's own turn (from its user
//         row to the next user row; with no user row to tell, from the turn's first step to the next turn's);
//   turn  the turn has no `reply` at all (a backend that has none): its steps go above the last agent row between its
//         user row and the next user row;
//   none  nothing matched: an "activity" group of its own, between the rows by time. Never attached to a guess.
// An assistant step marked `sent` (an ACP agent that used no reply tool: AgEnD sent its closing text as the reply, and left a
// reply step with the bubble's messageId) is that bubble's own text, and is not repeated as a step.
// A `reply` call that failed or was interrupted sent nothing: it claims no row (a retry that worked would lose its row to
// it); its steps join the next segment, and the failed call shows there as an ordinary tool step.
// What a step must be to be shown (AGEND-197): a text with nothing in it — blank, or only punctuation (the `.` Claude Code
// writes after its `reply` call, which is the turn's close-out, not a thought) — is not a step; a turn left with no shown
// step has no group at all. Text after the last reply with substance stays in that reply's group (the same block as the
// turn's other steps), and only until its reply row arrives is it ever the live group.
// A page labels `text`, `time`, `turn` and `none` as inferred. A reply call seen a moment before its row arrives is
// `live` so the group does not jump when the row comes.
// Where the live group sits (#3756): before the first agent row newer than its start (`from`) that no group claims — the
// reply row of this very turn can arrive (SSE) before the steps read that names it, and the block must not be drawn
// under it for one read and then jump above it. At the end when there is none, when a person's message newer than the
// start comes first (it may start another turn: the work is never hung on a later reply), and for rows with no time.
//
// Keys: `act:<turn>:<n>` (n: the segment's number in its turn) — the same key while a segment is live and after its
// reply arrives, so the page keeps the node (no remount, no scroll jump). A turn the transcript gave no id for is named
// by its first user step (else its first step): an id of the transcript, not a position in the window, which moves when
// older steps load or the window is cut.

export const TIME_SLACK_MS = 5000;
/** A reply call this recent, with no row yet, is assumed to be about to get one. */
export const AWAIT_ROW_MS = 15000;
/** The steps a timeline shows (the rest — the user's prompt, the turn's end, compaction notes — are bubbles or noise). */
// A permission request (an ACP agent waiting for a person's answer, #3731) is shown: the buttons are in the block. A request AgEnD's
// own policy allowed (`skipPermissions`) never becomes a step: its tool call carries `auto` instead.
export const SHOWN = new Set(["thinking", "assistant", "tool", "error", "permission"]);
const REPLY_TOOL = /^(?:mcp__agend[\w-]*__|agend[\w-]*:)?reply$/;
const REPLY_TEXT = 200;

/** A text step with words in it: not blank, not only punctuation (letters, digits and symbols such as emoji count). */
export const hasSubstance = (s) => s.kind !== "assistant" || /[^\s\p{P}]/u.test(String(s.body == null ? "" : s.body));

/** The CLI's own notice (agy retrying a malformed tool call, #3731): a line in the block, never something the agent said. */
export const isNotice = (s) => s.kind === "state" && s.note === "malformed_call";

export const rowKeyOf = (x) => `${x.boot}-${x.id}`;
export const isReplyStep = (s) => s.kind === "tool" && typeof s.tool === "string" && REPLY_TOOL.test(s.tool);
/** A reply call that sent nothing (its result was an error, or the turn was interrupted before it finished). */
const isLostReply = (s) => s.status === "failed" || s.status === "interrupted";

const rowTs = (x) => { const t = Date.parse(x.ts); return Number.isFinite(t) ? t : 0; };
/**
 * M-6005: when these steps began and ended, by those that have a time. One can have none (0): a result too long to read whole
 * whose call lies before the steps held (the transcript writes the time at the end of the line), or an agent that gives none.
 */
const beganAt = (steps) => steps.find((s) => s.ts)?.ts || 0;
const endedAt = (steps) => { for (let i = steps.length - 1; i >= 0; i--) if (steps[i].ts) return steps[i].ts; return 0; };
const head = (text) => String(text == null ? "" : text).slice(0, REPLY_TEXT);

/** Runs of steps with the same `turn` (the transcript's own id for it), in file order. */
function turnsOf(steps) {
  const out = [];
  for (const s of steps) {
    const last = out[out.length - 1];
    if (last && last.turn === s.turn) last.steps.push(s);
    else out.push({ turn: s.turn, steps: [s] });
  }
  return out;
}

/**
 * @param rows  ledger rows in order
 * @param steps steps in file order
 * @param opts  { now?: ms, complete?: boolean — the steps reach back to the transcript's start (false: the first turn may
 *              lack its beginning), busy?: boolean — the page knows the agent is working now (a turn with no step
 *              to show yet still gets its live line), stale?: boolean — the steps were held from an earlier showing and
 *              not read again yet (M-4321: an unfinished turn is then live only while busy), instance? }
 * @returns { groups: Group[], live: Group|null }
 *   Group = { key, turn, n, level, rowKey: string|null, items: Step[], trailing: Step[], ts: number, from, to (ms: when the
 *   work for the reply began — the turn's start, or the previous reply's call — and when it ended; `to` 0 while live), partial?: true,
 *   ended: the segment is complete (false: live), turnEnded: the turn is over — only then are `trailing` steps "never sent",
 *   promptKey?: the live group's own prompt row (the key of its turn's user row, when the ledger has it), waitsFor?: the
 *   live group's reply call's id, when its result named one (its row is the only one it may go before); atEnd?: true —
 *   a live group composeRows always puts last (chat-activity.js' status-only "Working…" line) }
 *   `groups` are in thread order; `rowKey` is the row a group sits above (null: between rows by `ts`; the live group by
 *   composeRows' rule).
 */
export function groupSteps(rows, steps, opts = {}) {
  const now = opts.now ?? Date.now();
  const agents = rows.map((x, i) => ({ x, i })).filter((r) => r.x.role === "agent");
  const users = rows.map((x, i) => ({ x, i })).filter((r) => r.x.role === "user");
  const taken = new Set();
  let cursor = 0;                                        // an index into `rows`: text matches never go back past it
  const turns = turnsOf(steps);
  const groups = [];
  let live = null;
  let livePrompt = null;                                 // the newest turn's own prompt row (only it has a live group): composeRows, #3756
  // Prism #3709 R4: the rows some reply call names by its explicit id. A call that names none yet (its result not seen) may
  // still be matched by its words or its time — but never onto a row another call has proved to be its own.
  const named = new Set();
  for (const s of steps) if (isReplyStep(s) && s.anchor && s.anchor.messageId) named.add(s.anchor.messageId);
  const free = (c) => !(c.x.anchor && named.has(c.x.anchor));

  const claim = (r, level) => { taken.add(r.i); if (r.i + 1 > cursor) cursor = r.i + 1; return { rowKey: rowKeyOf(r.x), level }; };
  /** The agent row a `reply` call produced, by the most exact match that holds. */
  const place = (replyStep, inTurn) => {
    const a = replyStep.anchor || {};
    if (a.messageId) {
      // An explicit id is the whole answer: a miss means its row is not here (yet, or any more) — it never falls back to
      // the words or the time, which would hang this turn's work on another reply. Unproved: unattached / live.
      const r = agents.find((c) => !taken.has(c.i) && c.x.anchor === a.messageId);
      return r ? claim(r, "id") : null;
    }
    if (a.replyText) {
      const r = agents.find((c) => c.i >= cursor && !taken.has(c.i) && free(c) && inTurn(c) && c.x.text !== undefined && head(c.x.text) === a.replyText);
      if (r) return claim(r, "text");
    }
    if (replyStep.ts) {
      let best = null, bestD = TIME_SLACK_MS + 1;
      for (const c of agents) {
        if (taken.has(c.i) || !free(c) || !inTurn(c)) continue;
        const d = Math.abs(rowTs(c.x) - replyStep.ts);
        if (d < bestD) { best = c; bestD = d; }
      }
      if (best) return claim(best, "time");
    }
    return null;
  };

  /** The newest group already placed for this turn (a reply whose row is there), if any. */
  const lastPlacedOf = (turnId) => [...groups].reverse().find((g) => g.turn === turnId);

  turns.forEach((turn, ti) => {
    const first = turn.steps.find((s) => s.kind === "user");
    const ended = turn.steps.some((s) => s.kind === "turn_end");
    const lastTurn = ti === turns.length - 1;
    const userRow = first && first.anchor && first.anchor.messageId
      ? users.find((r) => r.x.anchor === first.anchor.messageId) || null : null;
    const tkey = turn.turn || `~${(first || turn.steps[0]).id}`;
    if (lastTurn && userRow) livePrompt = rowKeyOf(userRow.x);
    // Which agent rows can belong to this turn's replies by time: between its user row and the next user row; with no
    // user row to go by, between the turn's first step and the next turn's first (rows keep their own clock).
    const next = userRow ? users.find((r) => r.i > userRow.i) : null;
    const t0 = beganAt(turn.steps) - TIME_SLACK_MS;
    const t1 = (turns[ti + 1] && beganAt(turns[ti + 1].steps)) || Infinity;
    const inTurn = userRow
      ? (c) => c.i > userRow.i && (!next || c.i < next.i)
      : (c) => { const t = rowTs(c.x); return t >= t0 && t < t1; };
    // When the work for a reply began: the turn's start for its first reply, else the previous reply's call.
    let seg = [], n = 0, replied = 0, from = (first && first.ts) || beganAt(turn.steps);
    const segs = [];
    const flush = (replyStep) => { segs.push({ n: n++, items: seg, reply: replyStep, from }); from = replyStep.ts || from; seg = []; };
    for (const s of turn.steps) {
      if (s.kind === "user" || s.kind === "turn_end" || (s.kind === "state" && !isNotice(s))) continue;
      if (s.sent) continue;                                // text AgEnD sent as a bubble: the bubble is where it is shown
      if (isReplyStep(s) && !isLostReply(s)) { replied++; flush(s); continue; }
      if ((SHOWN.has(s.kind) || isNotice(s)) && hasSubstance(s)) seg.push(s);
    }
    const tail = seg;                                      // after the last reply (or the whole turn when it had none)
    const partial = ti === 0 && opts.complete === false && !first;
    // A turn with no reply at all that has ended: its steps go above the last agent row after its user row (`turn`).
    if (!replied && ended && tail.length && userRow) {
      const cand = agents.filter((r) => inTurn(r) && !taken.has(r.i));
      const last = cand[cand.length - 1];
      if (last) {
        taken.add(last.i);
        groups.push({ key: `act:${tkey}:0`, turn: turn.turn, n: 0, level: "turn", rowKey: rowKeyOf(last.x), items: tail, trailing: [], ts: beganAt(tail), from, to: endedAt(tail), ended: true, turnEnded: true, ...(partial ? { partial: true } : {}) });
        return;
      }
    }
    segs.forEach((sg) => {
      const where = place(sg.reply, inTurn);
      const ts = beganAt(sg.items) || sg.reply.ts || 0;
      const base = { key: `act:${tkey}:${sg.n}`, turn: turn.turn, n: sg.n, items: sg.items, trailing: [], ts, from: sg.from, to: sg.reply.ts || 0, ended: true, turnEnded: ended, ...(partial && sg.n === 0 ? { partial: true } : {}) };
      if (where) { groups.push({ ...base, ...where }); return; }
      // M-4321: held steps (`stale`) of an agent the page doesn't know is busy wait for no row: the reply may have long been sent.
      const awaiting = lastTurn && !(opts.stale && !opts.busy) && (sg.reply.status === "running" || (sg.reply.ts && now - sg.reply.ts < AWAIT_ROW_MS));
      if (!awaiting) { groups.push({ ...base, level: "none", rowKey: null }); return; }
      if (live) groups.push({ ...live, level: "none", ended: true });
      live = { ...base, level: "live", rowKey: null, ended: false, ...(sg.reply.anchor && sg.reply.anchor.messageId ? { waitsFor: sg.reply.anchor.messageId } : {}) };
    });
    if (!tail.length) {
      // nothing shown yet, but the agent is working on this turn (the page says so: `busy`). Some CLIs write a
      // thought only when it ends — grok's first record of a turn is the prompt, and a long thought leaves no other record
      // for minutes — so without this the chat showed no block at all while the agent was plainly thinking. An EMPTY live
      // group: the "Working…" line and its elapsed time, nothing guessed. Same key as the group the first step will make
      // (no remount). Only the newest turn, only while it has not ended, only while the page knows the agent is busy: a
      // turn that never wrote its end (a crash, an interrupt) is never a spinner on its own.
      if (opts.busy && !ended && lastTurn && !live && first) {
        live = { key: `act:${tkey}:${n}`, turn: turn.turn, n, level: "live", rowKey: null, items: [], trailing: [], ts: from, from, to: 0, ended: false, turnEnded: false };
      }
      return;
    }
    // What came after the last reply. M-4321: steps held from an earlier showing (`stale`, not read again yet) are live
    // only while the page knows the agent is busy; else the turn may have ended since, and they go as an ended turn's.
    if (!ended && lastTurn && !(opts.stale && !opts.busy)) {
      // Still going. A reply whose row has not arrived yet is the live group, and this is more work after it.
      if (live) live.trailing = tail;
      else if (lastPlacedOf(turn.turn) && tail.every((x) => x.kind === "assistant")) {
        // Only words after a reply whose row is already there: the close-out of that reply's group, not a new live block
        // below the reply (which would then jump back up when the turn ends).
        const g = lastPlacedOf(turn.turn);
        g.trailing = tail; g.to = endedAt(tail) || g.to;
      }
      else live = { key: `act:${tkey}:${n}`, turn: turn.turn, n, level: "live", rowKey: null, items: tail, trailing: [], ts: beganAt(tail), from, to: 0, ended: false, turnEnded: false, ...(partial && !segs.length ? { partial: true } : {}) };
      return;
    }
    // Ended (or an earlier turn that never saw its end): they ride on the last reply's group, shown as never sent.
    const lastPlaced = lastPlacedOf(turn.turn);
    if (lastPlaced) { lastPlaced.trailing = tail; lastPlaced.to = endedAt(tail) || lastPlaced.to; return; }
    groups.push({ key: `act:${tkey}:${n}`, turn: turn.turn, n, level: "none", rowKey: null, items: tail, trailing: [], ts: beganAt(tail), from, to: endedAt(tail), ended: true, turnEnded: ended, ...(partial && !segs.length ? { partial: true } : {}) });
  });
  if (live && livePrompt) live.promptKey = livePrompt;
  if (live && opts.busy) { live.busy = true; if (opts.phase) live.phase = opts.phase; }   // the page knows the agent is working: this live group is shown even when it holds nothing to show yet; grok's phase (reasoning, a tool…) is what the live line says
  return { groups, live };
}

/**
 * The ledger rows with each group as a synthetic `{ role: "activity" }` row before the reply it belongs to; a group
 * with no row (`none`, by its time) between the rows (M-6005: one with no time of its own just before the next group that has
 * one, else at the end; it never holds back the others); the live group before the reply row it is waiting for (see the
 * top: `liveRowIndex`), else last. The rows themselves are never changed.
 */
export function composeRows(rows, { groups, live }) {
  const before = new Map();
  const loose = [], when = new Map();
  let next = (live && (live.ts || live.from)) || Infinity;   // `groups` is in thread order, the live one after them
  for (let i = groups.length - 1; i >= 0; i--) when.set(groups[i], next = groups[i].ts || groups[i].to || next);
  for (const g of groups) {
    if (g.rowKey) { const l = before.get(g.rowKey) || []; l.push(g); before.set(g.rowKey, l); } else loose.push(g);
  }
  const act = (g) => ({ role: "activity", boot: "act", id: g.key, group: g, ts: g.ts ? new Date(g.ts).toISOString() : "" });
  const out = [];
  const looseLeft = loose.slice().sort((a, b) => (when.get(a) === when.get(b) ? 0 : when.get(a) - when.get(b)));
  const liveAt = live ? liveRowIndex(rows, live, before) : -1;
  rows.forEach((x, i) => {
    const t = rowTs(x);
    while (looseLeft.length && t && when.get(looseLeft[0]) < t) out.push(act(looseLeft.shift()));
    for (const g of before.get(rowKeyOf(x)) || []) out.push(act(g));
    if (i === liveAt) out.push(act(live));
    out.push(x);
  });
  for (const g of looseLeft) out.push(act(g));
  if (live && liveAt < 0) out.push(act(live));
  return out;
}

/** A message that waited and was handed to the agent less than this long after it was typed is where it was typed (no move). */
export const SENT_SLACK_MS = 1000;

/**
 * #3731: where a person's message that has to wait for the running turn belongs in the thread.
 *  • While it waits (`delivery: "queued"`; an interjection that was taken does not wait) it is at the bottom, below everything the running turn shows (the work block included): it is
 *    not part of this turn, and a message typed later (a pending bubble) comes after it. `tail` holds them, to be put after the composed rows.
 *  • Once it was handed to the agent (`sentAt`, the fleet's clock) it is where THAT happened — after what was written before that moment, the
 *    previous turn's last reply included — not where it was typed. A message that was never kept waiting stays where it is.
 * Apply before grouping, so the turn windows (between one person's message and the next) are the ones the thread shows.
 * @returns { main: rows without the waiting ones, tail: the waiting rows then the pending bubbles }
 */
export function splitQueued(rows) {
  let end = rows.length;
  while (end > 0 && rows[end - 1].outgoing) end--;
  const queued = [], main = [];
  // An interjection that was taken (`added`, `interrupted`, `sent`) is part of the turn it went into: it stays where it happened, even while its tick still says queued.
  const interjected = (x) => x.steer === "added" || x.steer === "interrupted" || x.steer === "sent";
  for (const x of rows.slice(0, end)) (x.role === "user" && x.delivery === "queued" && !x.outgoing && !interjected(x) ? queued : main).push(x);
  for (const x of main.slice()) {
    if (x.role !== "user" || !x.sentAt) continue;
    const at = Date.parse(x.sentAt), typed = rowTs(x);
    if (!Number.isFinite(at) || !typed || !(at > typed + SENT_SLACK_MS)) continue;
    const from = main.indexOf(x);
    let to = main.length;
    for (let i = from + 1; i < main.length; i++) { const t = rowTs(main[i]); if (t && t > at) { to = i; break; } }
    if (to === from + 1) continue;
    main.splice(from, 1);
    main.splice(to - 1, 0, x);
  }
  return { main, tail: queued.concat(rows.slice(end)) };
}

/**
 * #3756: the row the live group goes before — the first agent row newer than the group's start that no group claims
 * (a reply of this turn whose row came before the steps read that names it). -1 (the end): a person's message newer
 * than the start comes first (other than the turn's own prompt), there is no such row, or the group has no start.
 * Rows with no time are passed over. A reply call whose result named its row's id waits for that row only (R4: never a
 * guess); while it is missing, the end. A group marked `atEnd` (the status-only "Working…" line) is always last.
 */
function liveRowIndex(rows, live, claimed) {
  const from = live.from || live.ts || 0;
  if (!from || live.atEnd) return -1;
  for (let i = 0; i < rows.length; i++) {
    const x = rows[i], t = rowTs(x);
    if (t <= from) continue;                             // older, or no time (0)
    if (x.role === "user" && rowKeyOf(x) !== live.promptKey) return -1;
    if (x.role === "agent" && !claimed.has(rowKeyOf(x)) && (!live.waitsFor || x.anchor === live.waitsFor)) return i;
  }
  return -1;
}
