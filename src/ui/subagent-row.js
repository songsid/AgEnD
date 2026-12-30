// Optional admin-only observation. No entries in the chat ledger; no child execution/approval controls.
import { html, useEffect, useLayoutEffect, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { ErrorState } from "/assets/ui-states.js";
import { assetUrl } from "/assets/asset-url.js";
import { dateTimeText } from "/assets/clock-text.js";
import { everyShown } from "/assets/idle-work.js";
register("subagents", {
  en: { title: "Subagents", completed: "{0} finished", running: "{0} running", unknown: "{0} unconfirmed", parent: "Main Agent task: {0}", turn: "Main Agent task turn: {0}", done: "Finished", live: "Running", unsure: "Unconfirmed", seconds: "{0} s", elapsed: "{0} s elapsed", note: "A subagent's report is not the main Agent's final answer.", gap: "Some records are missing or no longer current. Their state is unconfirmed.", failed: "Subagent status could not be checked.", fallback: "Subagent", scroll: "Scroll to see all child runs.", bound: "Up to 16 recent child runs are shown." },
  "zh-TW": { title: "子 Agent", completed: "{0} 已完成", running: "{0} 執行中", unknown: "{0} 待確認", parent: "主 Agent 工作：{0}", turn: "主 Agent 工作回合：{0}", done: "已完成", live: "執行中", unsure: "待確認", seconds: "{0} 秒", elapsed: "已經過 {0} 秒", note: "子 Agent 的回報不是主 Agent 的最終答覆。", gap: "部分紀錄缺漏或已不再是目前的紀錄，狀態待確認。", failed: "暫時無法確認子 Agent 的狀態。", fallback: "子 Agent", scroll: "捲動檢視所有子工作回合。", bound: "最多顯示最近 16 個子工作回合。" },
});
const copy = (key, ...args) => t("subagents." + key, ...args);
const uncertain = rows => rows.map(({ summary, durationMs, ...row }) => ({ ...row, state: "unknown" }));
// New servers supply immutable evidence deadlines. An old cached server must also stay bounded:
// use the original launch time, never a client arrival/retry/page-open time.
const visible = (rows, now) => rows.filter(r => {
  const deadline = Number.isFinite(r.expiresAt) ? r.expiresAt : Number.isFinite(r.startedAt) ? r.startedAt + 120000 : 0;
  return now < deadline;
});
const nothing = (v) => !v.runs.length && !v.error;                      // two of these in a row: nothing to draw again
/** One physical fetch at a time; unmount/name changes retire the continuation, not just the timer. */
export function observeSubagents(name, { fetcher = fetch, changed, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let live = true, busy = false, waiting = false, timer = null, abort = null, state = { owner: null, runs: [], error: false };
  const publish = value => { if (live) { state = value; changed(value); } };
  const schedule = () => { if (live) timer = setTimer(read, 6000); };
  async function read() {
    if (!live || busy) return;
    if (timer !== null) { clearTimer(timer); timer = null; }
    waiting = hidden(); if (waiting) return;          // M-5936: nobody looks: the next read is due when the page is shown again
    busy = true; abort = typeof AbortController === "function" ? new AbortController() : null;
    let denied = false;
    try {
      const res = await fetcher("/ui/subagents?instance=" + encodeURIComponent(name), { credentials: "same-origin", signal: abort?.signal });
      if (!live) return;
      if ([401, 403, 404].includes(res.status)) { denied = true; publish({ owner: null, runs: [], error: false }); return; }
      if (!res.ok) throw Error("unavailable");
      const body = await res.json(); if (!live) return;
      if (body?.subagents !== 1 || !Array.isArray(body.runs) || body.runs.length > 16) throw Error("incompatible");
      if (!body.owner) publish({ owner: null, runs: [], error: false });
      else if (body.status !== "ok") {
        const prior = body.owner === state.owner && state.runs.length > 0;
        // Optional evidence is often absent on mature/unsupported transcripts. Do not invent a failure row
        // before this owner has any proved child work; previously observed work still becomes unconfirmed.
        publish({ owner: body.owner, runs: prior ? uncertain(state.runs) : [], error: prior });
      }
      else publish({ owner: body.owner, runs: body.runs, error: false });
    } catch { if (live) publish({ ...state, runs: uncertain(state.runs), error: true }); }
    finally { busy = false; abort = null; if (!denied) schedule(); }
  }
  const doc = typeof document === "undefined" ? null : document, hidden = () => doc?.hidden === true, shown = () => { if (waiting && !hidden()) void read(); };
  doc?.addEventListener?.("visibilitychange", shown);
  void read();
  return { retry: read, stop() { live = false; doc?.removeEventListener?.("visibilitychange", shown); if (timer !== null) clearTimer(timer); abort?.abort(); } };
}
function styles() {
  if (document.querySelector(`link[href="${assetUrl("/assets/subagent-row.css")}"]`)) return;
  const link = document.createElement("link"); link.rel = "stylesheet"; link.href = assetUrl("/assets/subagent-row.css"); document.head.appendChild(link);
}
/** M-5473: whether the counts stand beside the title, whole. Where they don't (chat-work-bar.css wraps them out of sight), they
 *  take no room either, so the chip is as wide as its name. Asked with them shown, so the answer is the row's alone. */
export function fitCounts(chip) {
  const [title, note] = ["summary > span", "summary > .note"].map((q) => chip.querySelector(q));
  chip.removeAttribute("data-counts");
  if (title && note && note.offsetTop > title.offsetTop + 4) chip.setAttribute("data-counts", "off");
}
export function SubagentRow({ name }) {
  const chip = useRef(null);
  useLayoutEffect(() => {
    const row = chip.current?.closest?.(".composer-shortcuts");
    if (!row || typeof ResizeObserver !== "function") return undefined;
    const fit = () => { if (chip.current) fitCounts(chip.current); }, watch = new ResizeObserver(fit);
    fit(); watch.observe(row);
    return () => watch.disconnect();
  });
  const [value, setValue] = useState({ owner: null, runs: [], error: false }), [tick, setTick] = useState(Date.now());
  const observer = useRef(null);
  useEffect(() => { styles(); setValue({ owner: null, runs: [], error: false }); const o = observeSubagents(name, { changed: (next) => setValue((was) => (nothing(was) && nothing(next) && was.owner === next.owner ? was : next)) }); observer.current = o; return () => { o.stop(); observer.current = null; }; }, [name]);
  const runs = visible(value.runs, Date.now());
  useEffect(() => { if (!runs.length) return; return everyShown(() => setTick(Date.now()), 1000); }, [value, runs.length]);
  // An error cannot keep expired work alive. The next ordinary poll can reveal newly proved work.
  if (!runs.length) return null;
  const counts = ["completed", "running", "unknown"].map(s => { const n = runs.filter(r => r.state === s).length; return n ? copy(s, n) : null; }).filter(Boolean);
  const groups = new Map();
  for (const row of runs) { if (!groups.has(row.parentTurn)) groups.set(row.parentTurn, []); groups.get(row.parentTurn).push(row); }
  return html`<details class="subagent-progress" ref=${chip} data-trust="subagent-observation"><summary title=${`${copy("title")} · ${counts.join(" · ")}`}><span>${copy("title")}</span><span class="subagent-count">${runs.length}</span><span class="note">${counts.join(" · ")}</span></summary><div class="subagent-panel"><p class="note subagent-scroll-hint">${copy("scroll")}</p><div class="subagent-scroll">
    ${value.error ? html`<${ErrorState} message=${copy("failed")} onRetry=${() => observer.current?.retry()} />` : null}
    ${[...groups].map(([turn, rows]) => html`<section key=${turn} class="subagent-group"><p class="note subagent-parent">${rows[0].parentTask ? copy("parent", rows[0].parentTask) : copy("turn", dateTimeText(Math.min(...rows.map(r => r.parentStartedAt))))}</p>
      ${rows.map(r => html`<article key=${r.key} class="subagent-item"><div class="subagent-head"><strong>${r.name || copy("fallback")}</strong>${r.type ? html`<span class="note">${r.type}</span>` : null}<span class="tag">${copy(r.state === "completed" ? "done" : r.state === "running" ? "live" : "unsure")}</span></div>
        <p>${r.task}</p>${r.state === "completed" && Number.isFinite(r.durationMs) ? html`<p class="note">${copy("seconds", (r.durationMs / 1000).toFixed(1).replace(/\.0$/, ""))}</p>` : r.state === "running" ? html`<p class="note">${copy("elapsed", Math.max(0, Math.floor((tick - r.startedAt) / 1000)))}</p>` : null}
        ${r.state === "completed" && r.summary ? html`<p class="subagent-report">${r.summary}</p>` : null}</article>`)}
    </section>`)}
    ${runs.some(r => r.state === "unknown") ? html`<p class="note">${copy("gap")}</p>` : null}<p class="note">${copy("note")}</p>${runs.length >= 16 ? html`<p class="note">${copy("bound")}</p>` : null}
  </div></div></details>`;
}
