// AGEND-181 / AGEND-197: the chat's activity block — above each agent reply, what the agent did to produce it (thinking,
// intermediate text, tool calls); the turn in progress grows live at the end of the thread.
//
//   observeActivity(name, …)   reads the instance's steps (GET /ui/steps?chat=1, the Log's own read: masked and cut by the
//                              server to the agent's tool_progress, live by the stream's steps_tick — and by a poll when the
//                              page's stream has fallen back to polling) and composes the thread's rows with each group.
//   ActivityBlock              one group, drawn as #3648's mockups: a native <details> in a `.card`. Running: shut to ONE
//                              live line — the current step · N tools · elapsed — and, opened, the steps (the newest in bold).
//                              Finished: one line "Tool history · used N tools" with its duration, above the reply; opened,
//                              the steps. The rows are the Log's own (log-row.js, compact).
//   mountActivity(node, …)     a Preact island in a node of the chat's keyed DOM thread (chat-thread.js), updated in place
//                              — the same node for a live turn and for the reply it becomes (no remount, state kept).
//
// Nothing here runs unless this is an admin session (M-3278: on any listener, the public link too) (<body data-chat-activity="1">; the server
// refuses anyone else), the agent's tool_progress is not off (the answer's `level`), and this browser has Show activity on
// (the ⋯ menu). The server decides what a step holds (tool_progress) and who gets thinking (an admin, switch on).
import { html, render, useEffect, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { createStore } from "/assets/app-store.js";
import { Icon } from "/assets/ui-icons.js";
import { unitText } from "/assets/clock-text.js";
import { everyShown } from "/assets/idle-work.js";
import { CAT_ICON, KIND_ICON, KeptChoices, LogRow, collapse, mergeSteps, stepLine, tl, useKept } from "./log-row.js";
import { composeRows, groupSteps } from "./chat-activity-groups.js";

register("act", {
  en: {
    working: "Working…", history: "Tool history", activity: "Activity", usedTools: "used {0} tools", usedTool: "used 1 tool",
    tools: "{0} tools", tool: "1 tool", stepsN: "{0} steps", stepN: "1 step", noteInferred: "This group is placed by inference: {0}",
    lvl_text: "Matched by the reply's text", lvl_time: "Matched by time", lvl_turn: "Shown above the last reply of this turn", lvl_none: "Not tied to a reply",
    partial: "Earlier steps of this turn are not loaded.", earlier: "Show {0} earlier steps", calls: "{0} calls",
    menuActivity: "Show activity", menuThinking: "Show thinking",
    quiet: "no new record for {0}",
    ph_waiting: "Waiting for the model…", ph_reasoning: "Reasoning…", ph_tool: "Running a tool…", ph_permission: "Waiting for permission…", ph_text: "Writing the reply…",
    statusOnly: "This agent's steps are not shown in the chat; this line only says it is working.",
    waiting: "Nothing written yet. The agent records each thought and tool call as it finishes, so they show up here one by one.",
  },
  "zh-TW": {
    working: "處理中…", history: "工具歷程", activity: "活動歷程", usedTools: "用了 {0} 個工具", usedTool: "用了 1 個工具",
    tools: "{0} 個工具", tool: "1 個工具", stepsN: "{0} 個步驟", stepN: "1 個步驟", noteInferred: "這一組是推論對應的：{0}",
    lvl_text: "依回覆的文字對應", lvl_time: "依時間對應", lvl_turn: "顯示在這一輪最後一則回覆上方", lvl_none: "沒有對應到回覆",
    partial: "這一輪較早的步驟尚未載入。", earlier: "顯示更早的 {0} 個步驟", calls: "{0} 次呼叫",
    menuActivity: "顯示活動", menuThinking: "顯示思考",
    quiet: "{0} 沒有新紀錄",
    ph_waiting: "等待模型回應…", ph_reasoning: "推理中…", ph_tool: "執行工具中…", ph_permission: "等待權限確認…", ph_text: "撰寫回覆中…",
    statusOnly: "這個 Agent 的步驟不會顯示在對話裡；這一行只表示它正在處理。",
    waiting: "目前還沒有紀錄。Agent 會在每個思考或工具呼叫完成時才寫入，完成後會一個一個出現在這裡。",
  },
});
const ta = (key, ...a) => t(`act.${key}`, ...a);

/** A live group whose newest step is this old (and nothing is running) says so: still thinking, not stuck. */
export const QUIET_MS = 15000;
/** The phases the server may name (grok's `events.jsonl`): the closed set it sends, each with a word above. Any other is not shown. */
const PHASES = new Set(["waiting", "reasoning", "tool", "permission", "text"]);
/** A group shows this many rows, the newest; "Show N earlier steps" adds EARLIER_STEP more each time. */
export const SHOWN_MAX = 30;
/** This many consecutive calls of one tool (Read, Grep…) are folded into one line that opens to them (Multica's rule: two are worth two lines, five are one act). */
export const GROUP_MIN = 3;
/** A call that is a step on its own: a command, a message, a sub-agent, a plan, and anything that went wrong or is still going. */
const foldable = (x) => x.kind === "tool" && !!x.tool && x.status === "done" && !(typeof x.exitCode === "number" && x.exitCode !== 0)
  && !["run", "message", "agent", "plan"].includes(x.cat || "other");
/** `items` with each run of GROUP_MIN+ foldable calls of one tool as { group, items }; `keep(item)` keeps a step out of a run (the newest of a live block). */
export function foldRuns(items, keep = () => false) {
  const out = [];
  let run = [];
  const flush = () => {
    if (run.length >= GROUP_MIN) out.push({ group: true, tool: run[0].tool, cat: run[0].cat || "other", items: run });
    else out.push(...run);
    run = [];
  };
  for (const x of items) {
    if (foldable(x) && !keep(x) && (!run.length || run[0].tool === x.tool)) { run.push(x); continue; }
    flush();
    if (foldable(x) && !keep(x)) run.push(x); else out.push(x);
  }
  flush();
  return out;
}

/** A folded run: one line "Read · 5 calls" that opens to its calls (each a line of its own). */
function StepGroup({ g, paths }) {
  const [open, setOpen] = useKept(`group:${g.items[0].id}`);
  const n = countOf(g.items);
  return html`<li class="log-item k-group compact"><button type="button" class="log-head log-fold log-toggle" aria-expanded=${open ? "true" : "false"} onClick=${() => setOpen(!open)}>
    <span class="log-icon" aria-hidden="true"><${Icon} name=${CAT_ICON[g.cat] || CAT_ICON.other} size=${14} /></span>
    <span class="log-sum"><span class="log-subject">${tl(`cat_${g.cat}`)} · ${ta("calls", n)}</span></span><span class="grow"></span>
    <span class="log-cat">${g.tool}</span><span class="log-chev" aria-hidden="true"><${Icon} name="chevron" size=${12} /></span></button>
    ${open ? html`<ol class="log-list log-sub" role="list">${g.items.map((x) => html`<${LogRow} key=${`${x.kind}:${x.id}`} x=${x} paths=${paths} chat=${true} compact=${true} />`)}</ol>` : null}</li>`;
}
export const EARLIER_STEP = 12;
/** The steps this page keeps for an instance (the oldest are let go; the group of a reply they led to stays unfolded). */
export const STEPS_MAX = 800;
export const POLL_MS = 4000;
export const RENEW_MS = 30_000;
/**
 * M-4381: a tab shown again asked for the steps once for being shown, then once per batch of messages its catch-up
 * brought (the poll, the history after a gap) — four reads of the same window within a third of a second. Being shown
 * now reads this long after, and a message that comes meanwhile rides on that read; a message otherwise reads at once.
 */
export const SETTLE_MS = 250;

// ── this browser's choices (the chat's ⋯ menu) ─────────────────────────────────────────────────────────────
const ACT_KEY = "agend_chat_activity", THINK_KEY = "agend_chat_thinking";
const off = (k) => { try { return localStorage.getItem(k) === "off"; } catch { return false; } };
const keep = (k, on) => { try { if (on) localStorage.removeItem(k); else localStorage.setItem(k, "off"); } catch { /* this page only */ } };
export const activityPrefs = createStore({ on: !off(ACT_KEY), thinking: !off(THINK_KEY) });
export const setActivityOn = (on) => { keep(ACT_KEY, on); activityPrefs.set((s) => ({ ...s, on })); };
export const setActivityThinking = (on) => { keep(THINK_KEY, on); activityPrefs.set((s) => ({ ...s, thinking: on })); };
/**
 * The page may ask for the block when this is an admin session (M-3278: the public link's too) (the server says so in the body, and
 * refuses everyone else); each agent's tool_progress then decides whether it has one (its answer's `level`). Thinking is
 * asked for only when `web.log_thinking` is on (the server still checks who asks).
 */
export const activityOffered = () => globalThis.document?.body?.dataset?.chatActivity === "1";
const thinkingOffered = () => globalThis.document?.body?.dataset?.logThinking === "1";

// ── the block ─────────────────────────────────────────────────────────────────────────────────────────────

function elapsed(ms) {
  if (!(ms >= 1000)) return "";
  const s = Math.round(ms / 1000);
  return s < 60 ? unitText(s, "s") : `${unitText(Math.floor(s / 60), "m")} ${unitText(s % 60, "s")}`;
}
const countOf = (rows) => rows.reduce((n, x) => n + (x.repeat || 1), 0);
/** Tool calls in `rows` (a repeated call counts each time): thinking and "said" lines are steps, not tools. */
const toolsOf = (rows) => countOf(rows.filter((x) => x.kind === "tool"));

/** A once-a-second clock for a block that is running (its elapsed time moves; nothing else redraws). */
function useNow(live) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!live) return undefined;
    setNow(Date.now());
    return everyShown(() => setNow(Date.now()), 1000);
  }, [live]);
  return now;
}

/**
 * One group, as #3648's mockups draw it. `ctx`: { paths: { cwd, home }, thinking: boolean }.
 * Running: shut by default, ONE line — spinner, the current step, "N tools · elapsed" — and opened, the steps, the newest
 * in bold. Finished: shut, "Tool history · used N tools" and its duration, above the reply; opened, the same steps.
 * What a step holds (its command, arguments, output) is what the server sent for the agent's tool_progress: the block has
 * nothing to hide at `standard` because `standard` never received it.
 */
export function ActivityBlock({ group, ctx, now: clock }) {
  const [user, setUser] = useState(null);          // the reader's own open/closed, once they chose
  // #5501: while it closes, the body stays for --t-reveal so its height can collapse (chat-motion.css); 0 under reduced motion.
  const [closing, setClosing] = useState(false);
  const closeTimer = useRef(0);
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  const [more, setMore] = useState(0);             // extra rows shown above the newest SHOWN_MAX
  const kept = useRef(new Map());                  // M-4381: the rows' own choices, kept while the block is shut
  const hide = !ctx.thinking;
  const live = !group.ended;
  const tick = useNow(live);
  const now = clock ?? tick;
  // The reply's own steps, then what the agent said after sending it (the turn's close-out): one run, in order.
  const rows = collapse([...group.items, ...group.trailing].filter((s) => !(hide && s.kind === "thinking")));
  // A permission request waiting for a person opens the block (until they choose otherwise): its buttons are the one thing in here to act on.
  const waiting = live && rows.some((s) => s.kind === "permission" && s.status === "running");
  const open = user ?? waiting;
  const all = rows.length;
  const limit = SHOWN_MAX + more;
  const skipped = Math.max(0, all - limit);
  const shown = skipped ? rows.slice(skipped) : rows;
  const tools = toolsOf(rows);
  const last = rows[rows.length - 1];
  const start = group.from || (rows[0] && rows[0].ts) || 0;
  const end = group.to || (last && last.ts) || 0;
  const span = live ? (start ? now - start : 0) : (start && end ? end - start : 0);
  const dur = elapsed(span);
  const inferred = group.level !== "id" && group.level !== "live" ? ta(`lvl_${group.level}`) : "";
  // (Paperclip's "no output for 40s - still running"): the newest step is old and no call is running — the agent is
  // still thinking (the CLIs write a thought only when it ends), not stuck. Said, so a long silence does not look like a hang.
  const quiet = live && last && last.ts && !(last.kind === "tool" && last.status === "running") ? now - last.ts : 0;
  // grok's own phase (its events.jsonl, the server's `phase`): where it is now — Reasoning…, Running a tool… — in the
  // place of the plain "Working…", and of the newest step while no call is running (that step is over; the phase is now). A phase
  // not known (the server sends none) is the line it was. A running call keeps its own, more exact line.
  const phased = live && group.phase && PHASES.has(group.phase) && !(last && last.kind === "tool" && last.status === "running") ? ta(`ph_${group.phase}`) : "";
  const finished = last?.kind === "tool" && last.status === "done" && !last.background && !last.exitCode;
  const summary = live
    ? { icon: null, title: phased || (last ? stepLine(last, ctx.paths) : ta("working")), meta: [tools ? ta(tools === 1 ? "tool" : "tools", tools) : "", dur, quiet >= QUIET_MS ? ta("quiet", elapsed(quiet)) : ""].filter(Boolean).join(" · ") }
    : { icon: "tasks", title: tools ? `${ta("history")} · ${tools === 1 ? ta("usedTool") : ta("usedTools", tools)}` : `${ta("activity")} · ${rows.length === 1 ? ta("stepN") : ta("stepsN", countOf(rows))}`, meta: dur };
  const list = (items) => {
    const newest = live ? rows[all - 1] : null;
    const folded = foldRuns(items, (x) => x === newest);
    return html`<ol class="log-list" role="list">${folded.map((x, i) => (x.group
      ? html`<${StepGroup} key=${`g:${x.items[0].id}`} g=${x} paths=${ctx.paths} />`
      : html`<${LogRow} key=${`${x.kind}:${x.id}`} x=${x} prev=${folded[i - 1]} paths=${ctx.paths} chat=${true} compact=${true} latest=${x === newest} instance=${ctx.instance} />`))}</ol>`;
  };
  const icon = live && last ? (last.kind === "tool" ? CAT_ICON[last.cat || "other"] : KIND_ICON[last.kind]) : null;
  return html`<details class=${`card act-block${live ? " live" : " done"}`} open=${open}>
    <summary class="act-sum" onClick=${(e) => {
      e.preventDefault();
      clearTimeout(closeTimer.current);
      const ms = open ? revealMs(e.currentTarget) : 0;
      setClosing(ms > 0);
      if (ms > 0) closeTimer.current = setTimeout(() => setClosing(false), ms);
      setUser(!open);
    }} aria-expanded=${open ? "true" : "false"}>
      <span class="act-chev" aria-hidden="true"><${Icon} name="chevron" size=${14} /></span>
      ${live ? html`<span class="spinner act-spin" aria-hidden="true"></span>` : html`<span class="act-ic" aria-hidden="true"><${Icon} name=${summary.icon} size=${14} /></span>`}
      ${live && icon ? html`<span class="act-ic" aria-hidden="true" data-tool-done=${!open && finished ? last.id : null}><${Icon} name=${finished ? "check" : icon} size=${14} /></span>` : null}
      <span class=${`act-title${live ? " act-now" : ""}`}>${summary.title}</span>
      ${summary.meta ? html`<span class="act-meta">${summary.meta}</span>` : null}</summary>
    ${open || closing ? html`<${KeptChoices.Provider} value=${kept.current}><div class="act-body">
      ${group.partial ? html`<p class="note act-partial">${ta("partial")}</p>` : null}
      ${inferred ? html`<p class="note act-lvl">${ta("noteInferred", inferred)}</p>` : null}
      ${skipped ? html`<button type="button" class="btn btn-sm act-earlier" onClick=${() => setMore(more + EARLIER_STEP)}>${ta("earlier", Math.min(skipped, EARLIER_STEP))}</button>` : null}
      ${shown.length ? list(shown) : live ? html`<p class="note act-waiting">${ta(group.statusOnly ? "statusOnly" : "waiting")}</p>` : null}
    </div></${KeptChoices.Provider}>` : null}</details>`;
}

/** Nothing worth a block: no row of the kinds shown once thinking is hidden (a turn with no step shows no block). */
export function isEmptyGroup(group, ctx) {
  if (group.busy && !group.ended) return false;   // the agent is working: the live line ("Working…") is shown, even with no step to show yet
  const shown = (s) => ctx.thinking || s.kind !== "thinking";
  return !group.items.some(shown) && !group.trailing.some(shown);
}

/**
 * M-4381: the same group and drawing context as the block already shows. The thread composes new group objects on every
 * redraw (a message, a delivery tick, a steps read), so every block of the chat was drawn again each time: hundreds after
 * a long stay (a live chat holds up to 500 messages; F5 starts from 200), and typing waited behind them. A group holds
 * the feed's own step objects (mergeSteps keeps those that did not change): the same steps are the same objects.
 */
const sameSteps = (a, b) => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]));
export function sameGroup(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => (k === "items" || k === "trailing" ? sameSteps(a[k], b[k]) : Object.is(a[k], b[k])));
}
const sameCtx = (a, b) => !!a && !!b && a.thinking === b.thinking && (a.paths === b.paths || (!!a.paths && !!b.paths && a.paths.cwd === b.paths.cwd && a.paths.home === b.paths.home));

/** #5501: the reveal token in ms on this element (0 under reduced motion, and on a tab whose tokens.css predates it). */
function revealMs(el) {
  try {
    const v = (el.ownerDocument?.defaultView || globalThis).getComputedStyle(el).getPropertyValue("--t-reveal").trim(), n = parseFloat(v);
    return Number.isFinite(n) ? (/ms$/.test(v) ? n : n * 1000) : 0;
  } catch { return 0; }
}
/** #5501: the live step's loops (its pulse and shimmer) pause while its block is off screen: `act-off` on its row. */
let offscreen = null;
function watchOffscreen(node) {
  try {
    offscreen ??= new IntersectionObserver((entries) => { for (const e of entries) e.target.classList.toggle("act-off", !e.isIntersecting); });
    offscreen.observe(node);
  } catch { /* no IntersectionObserver: the loops run on */ }
}

/** Tests only: how many times a block was drawn. */
export const activityDraws = { n: 0 };
/** Put a group into `node` (a node of the chat's thread) as a Preact island; update it in place — only when it changed. */
export function mountActivity(node, group, ctx) {
  let cur = group, drawn = null;
  const draw = () => {
    const c = ctx();
    drawn = c; activityDraws.n++;
    node.hidden = isEmptyGroup(cur, c);
    render(html`<${ActivityBlock} group=${cur} ctx=${c} />`, node);
  };
  draw();
  watchOffscreen(node);
  return {
    update(g, liveSteps) {
      if (sameGroup(cur, g) && sameCtx(drawn, ctx())) { cur = g; return; }
      // Only an incremental feed read can finish a visible step. Restoring a
      // cached chat, opening details and re-reading the window are snapshots.
      const before = cur;
      cur = g; draw();
      if (!liveSteps || globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
      const running = new Map([...before.items, ...before.trailing]
        .filter(x => x.kind === "tool" && x.status === "running")
        .map(x => [String(x.id), x.cat || "other"]));
      if (!running.size) return;
      for (const slot of node.querySelectorAll("[data-tool-done]")) {
        const cat = running.get(slot.dataset.toolDone);
        const check = slot.firstElementChild;
        if (!cat || !check?.animate) continue;
        const timing = { duration: 150, easing: "ease-out" };
        const previous = node.ownerDocument.createElement("span");
        previous.className = "act-previous";
        render(html`<${Icon} name=${CAT_ICON[cat] || CAT_ICON.other} size=${14} />`, previous);
        slot.append(previous);
        // Keep the old glyph invisible between the last frame and the finish callback.
        const fade = previous.animate([{ opacity: 1 }, { opacity: 0 }], { ...timing, fill: "forwards" });
        fade.onfinish = fade.oncancel = () => previous.remove();
        check.animate([{ opacity: 0 }, { opacity: 1 }], timing);
      }
    },
    unmount() { offscreen?.unobserve(node); render(null, node); },
  };
}

// ── the feed: the steps of one instance, read as the Log reads them ─────────────────────────────────────────────

/** What each instance's feed knew when it was last shown: a chat shown again starts from it (and reads what is new). */
const memory = new Map();
/** Tests only. */
export function forgetActivity() { memory.clear(); }
/** Bumped when an answer first tells whether thinking is sent (the ⋯ menu offers Show thinking only then). */
export const activityInfoStore = createStore({ v: 0 });
/** What the last answer for `name` said (level, cwd, home, whether thinking is sent, backend), or null: none read yet. */
export const activityInfo = (name) => memory.get(name)?.info ?? null;
/**
 * What a block of `name` needs to draw: its paths to shorten, and whether thinking is shown (the reader asked for it AND
 * the server sends it). The chat's blocks and a task card's draw with the same.
 */
export const activityDrawCtx = (name) => {
  const info = activityInfo(name);
  return { instance: name, paths: info ? { cwd: info.cwd, home: info.home } : null, thinking: activityPrefs.get().thinking && !!info && info.thinking === true };
};
/**
 * What `name`'s feed holds now, read-only — for a task card's page, which draws a group of these steps beside
 * the card: { steps (in file order), info (the last answer's level, backend…), dead (the server offers nothing for good),
 * phase (grok's), complete (the steps reach back to the transcript's start) }, or null when nothing was read yet.
 */
export function activitySnapshot(name) {
  const s = memory.get(name);
  return s ? { steps: s.steps, info: s.info, dead: s.dead, phase: s.phase || null, complete: s.complete } : null;
}
/**
 * The thread's rows with each turn's group put in, from what this page already knows of `name` — also for a chat shown
 * again from memory, before its feed reads anything. No steps (or a server that does not offer them): the rows as they are.
 */
export function composeActivity(name, rows, now = Date.now(), opts = {}) {
  const s = memory.get(name);
  if (!s || s.info.level === "off") return rows;
  const busy = opts.busy === true, detached = opts.detached === true;   // M-6005: `detached` — see heldGroups
  // a backend whose steps are not shown in the chat (the server said `supported: false`: muse, opencode, kiro — a backend with
  // no transcript parser), or a transcript with no step yet, still has the "Working…" line while the agent is working.
  // It comes from the page's busy state alone — nothing is read from a transcript or the pane. Not busy, or the first answer not
  // in yet (`supported` null): nothing.
  if (s.info.supported === false || (s.info.supported !== null && !s.dead && !s.steps.length)) return busy && !detached ? statusRows(rows, opts.since, s.info.supported === false, s.phase) : rows;
  if (s.dead || !s.steps.length) return rows;
  // M-4321: `stale` — held from an earlier showing, not yet read again: an unfinished turn in it is live only if the page
  // knows the agent is busy (else it may have ended since: a switch back drew a finished turn as working until the read).
  return composeRows(rows, heldGroups(rows, groupSteps(rows, s.steps, { now, complete: s.complete, busy, phase: s.phase, stale: s.stale === true }), { detached }));
}

/**
 * M-4381 run 6b: the groups the chat still has a place for. A chat open for long keeps up to STEPS_MAX steps while its
 * messages go back to what a reload holds; a turn whose reply it no longer holds is grouped with no row to stand above
 * (rowKey null) and was drawn at the chat's top, laid out on every redraw — 184 blocks against a reload's 34. Such a loose
 * group that ended before the oldest held message is left out. A group tied to a held row stays, whatever its steps' times
 * (a reply's steps come before it; #5135 review). The same group objects; `grouped` itself when nothing is left out.
 * `detached` (M-6005): scrolled back past an unloaded newest end (chat-store.js loadOlder) — the same at that end: a loose group
 * from after the newest held message, and the live one, are left out, not drawn in a heap under it.
 */
export function heldGroups(rows, grouped, { detached = false } = {}) {
  const first = rows.length ? Date.parse(String(rows[0].ts || "")) : NaN;
  if (!Number.isFinite(first)) return grouped;
  const end = detached ? Date.parse(String(rows[rows.length - 1].ts || "")) : NaN, last = Number.isFinite(end) ? end : Infinity;
  const groups = grouped.groups.filter((g) => g.rowKey || ((g.to || g.ts || first) >= first && (g.ts || g.to || 0) <= last));
  const live = detached ? null : grouped.live;
  return groups.length === grouped.groups.length && live === grouped.live ? grouped : { ...grouped, groups, live };
}

/**
 * The thread's rows with ONE live group that holds no step: the "Working…" line and how long, for an agent whose steps the chat
 * does not show (`statusOnly`) or whose transcript has none yet. `since`: epoch ms the agent began working, as this page saw it
 * (the working bar's own clock), else the last prompt's time; none known: no elapsed time.
 */
function statusRows(rows, since, statusOnly, phase) {
  let from = Number.isFinite(since) ? since : 0;
  if (!from) { for (let i = rows.length - 1; i >= 0; i--) if (rows[i].role === "user") { const t = Date.parse(rows[i].ts); if (Number.isFinite(t)) from = t; break; } }
  // atEnd: the "Working…" line stays under the newest row (#3756 moves a turn's live group above a reply that came
  // before its steps; this line never becomes a reply's block, and the agent may still be working after a reply)
  const live = { key: "act:status", turn: "status", n: 0, level: "live", rowKey: null, items: [], trailing: [], ts: from, from, to: 0, ended: false, turnEnded: false, busy: true, atEnd: true, ...(statusOnly ? { statusOnly: true } : {}), ...(phase ? { phase } : {}) };
  return composeRows(rows, { groups: [], live });
}

/**
 * Read an instance's steps for its chat. `changed()` is called when the composed rows may differ. Returns
 * { start, stop, nudge, compose(rows), info() }: nothing is read until start(); stop() ends every timer, stream listener
 * and read (the chat left); nudge() reads what is new now (a message came or went). A server that does not offer the block
 * (a 403/404, `enabled: false`, a backend with no transcript) ends it for good for this page; an agent whose tool_progress
 * is off answers `level: "off"` and no steps — not for good: the setting may be turned on, and the next read sees it.
 *
 * `working()`: the page knows the agent is working now — a turn with nothing to show yet then has its "Working…" line.
 *
 * Live: the stream's `steps_tick`; and a poll of POLL_MS while `polling()` — the public link's, AND a page whose stream has
 * fallen back to polling (SSE silent behind a relay or tunnel): the poll answers carry no `steps_tick`, so without this the
 * block only caught up on the renewal, after the reply.
 */
export function observeActivity(name, opts) {
  const { fetcher = (u, o) => fetch(u, o), changed, streamOn, polling: pollingOpt = false, wantThinking = () => true, working = () => false, setTimer = setInterval, clearTimer = clearInterval, defer = (fn, ms) => setTimeout(fn, ms), undefer = clearTimeout, shown = () => !globalThis.document?.hidden, now = Date.now } = opts;
  let s = memory.get(name);
  if (!s) memory.set(name, s = { steps: [], key: null, after: null, skip: false, before: null, ev: 0, complete: false, asked: null, info: { supported: null, thinking: false }, dead: false, stale: false, watchers: 0 });
  let running = false, busy = false, again = false, soon = null;
  const offs = [];
  const polling = () => (typeof pollingOpt === "function" ? !!pollingOpt() : !!pollingOpt);
  const q = (params) => `/ui/steps?${new URLSearchParams({ instance: name, chat: "1", ...params })}`;
  const askThinking = () => (wantThinking() && thinkingOffered() ? "1" : "0");

  const take = (j, replace) => {
    s.stale = false;   // M-4321: read since this showing — what it holds is now
    if (!j || !j.enabled) { s.dead = true; return; }
    const was = s.info.thinking;
    const wasLevel = s.info.level;
    // where grok is in its turn (absent: not grok, no turn open, or a phase the server does not name). Every answer says it afresh.
    s.phase = j.phase && PHASES.has(j.phase) ? j.phase : null;
    s.info = { supported: j.supported !== false, reason: j.reason || null, level: j.level || "standard", thinking: j.thinking === true, cwd: j.cwd, home: j.home, backend: j.backend };
    if (was !== s.info.thinking || wasLevel !== s.info.level) activityInfoStore.set((x) => ({ v: x.v + 1 }));
    // tool_progress off: nothing to hold, no cursor (the next read opens again, and sees the setting turned on).
    if (s.info.level === "off") { s.steps = []; s.key = null; s.after = null; s.before = null; s.complete = false; return; }
    // The level moved between standard and verbose (AGEND-210): the steps held were cut for the old one — a verbose step
    // read at standard has no output, a standard one at verbose has none yet — and this answer only brings what is new.
    // Drop them and the cursor: the next read opens the window again at the new level (a `replace` answer already is one).
    if (!replace && wasLevel && wasLevel !== "off" && wasLevel !== s.info.level && s.steps.length) {
      s.steps = []; s.key = null; s.after = null; s.before = null; s.complete = false; s.skip = false; return;
    }
    if (j.key) s.key = j.key;
    if (j.after !== null && j.after !== undefined) { s.after = j.after; s.skip = !!j.skip; }
    if (replace) { s.before = j.before ?? null; s.complete = (j.before ?? null) === null; }
    if (typeof j.ev === "number") s.ev = Math.max(s.ev, j.ev);
    const merged = mergeSteps(replace ? [] : s.steps, j.steps || []);
    if (merged.length > STEPS_MAX) { s.steps = merged.slice(merged.length - STEPS_MAX); s.complete = false; }
    else s.steps = merged;
    if (j.supported === false) s.dead = true;
  };
  async function read(params, replace) {
    const r = await fetcher(q(params), { cache: "no-store", credentials: "same-origin" });
    if (!running) return null;
    if (r.status === 401 || r.status === 403 || r.status === 404) { s.dead = true; return null; }
    if (!r.ok) throw new Error(String(r.status));
    const j = await r.json();
    if (!running) return null;
    take(j, replace);
    return j;
  }
  /** The newest window (and the watch): once per showing of the chat, and again when thinking is asked for anew. */
  async function open() {
    busy = true;
    try {
      const asked = askThinking();
      const j = await read({ watch: "1", thinking: asked }, true);
      if (j) { s.asked = asked; changed(); }
    } catch { /* the next tick or poll tries again */ }
    finally { busy = false; if (again && running) { again = false; void pull(); } }
  }
  /** What came after the cursor: one read at a time, and once more if asked meanwhile. */
  async function pull() {
    if (!running || s.dead) return;
    if (busy) { again = true; return; }
    if (s.after === null && s.key === null) return void open();
    if (s.asked !== askThinking()) return void open();       // thinking was switched: read the window again
    busy = true;
    try {
      const params = { watch: "1", thinking: s.asked, ev: String(s.ev) };
      if (s.after !== null) params.after = String(s.after);
      if (s.key) params.key = s.key;
      if (s.skip) params.skip = "1";
      const restoring = s.stale;   // read clears this on success, even for a retained cursor
      const j = await read(params, false);
      if (j && j.reset) { take(j, true); }
      if (j) changed(!restoring && !j.reset);
      if (j && s.after === null && s.key === null && s.info.level !== "off") again = true;     // dropped for a level change: read the window now
    } catch { /* the next tick or poll tries again */ }
    finally { busy = false; if (again && running && !s.dead) { again = false; void pull(); } }
  }
  function start() {
    if (running || s.dead) return;
    running = true;
    // M-4321: steps held from an earlier showing, while no other feed kept them current, are stale until the first read.
    if (s.watchers++ === 0 && s.steps.length) s.stale = true;
    // #5157 review: a tick or an overdue timer inside a showing's settle window rides on its read (nudge), never a second one.
    if (streamOn) offs.push(streamOn("steps_tick", (d) => { if (d && d.instance === name) nudge(); }));
    { const h = setTimer(() => { if (polling() && shown()) nudge(); }, POLL_MS); offs.push(() => clearTimer(h)); }
    const r = setTimer(() => { if (shown()) nudge(); }, RENEW_MS); offs.push(() => clearTimer(r));
    const doc = globalThis.document;
    if (doc && doc.addEventListener) { const v = () => { if (shown()) settled(); }; doc.addEventListener("visibilitychange", v); offs.push(() => doc.removeEventListener("visibilitychange", v)); }
    offs.push(() => { if (soon !== null) { undefer(soon); soon = null; } });
    void (s.steps.length ? pull() : open());
  }
  function stop() { if (running) s.watchers = Math.max(0, (s.watchers || 0) - 1); running = false; while (offs.length) offs.pop()(); }
  /** The thread's rows with each turn's group put in (the rows themselves untouched). */
  const compose = (rows) => composeActivity(name, rows, now(), { busy: !!working() });
  /** Shown again: one read SETTLE_MS from now, which the catch-up's messages ride on (M-4381). */
  function settled() {
    if (!running || s.dead || soon !== null) return;
    soon = defer(() => { soon = null; void pull(); }, SETTLE_MS);
  }
  /** Read what is new now (a message came or went): once, serialized with every other read — or with the read a showing has due. */
  const nudge = () => { if (running && !s.dead && soon === null) void pull(); };
  return { start, stop, nudge, compose, info: () => s.info, dead: () => s.dead };
}
