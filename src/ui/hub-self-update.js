// M-3887 S2: Hub Administration → "AgEnD on this Hub". The Hub runs inside a fleet process, and that process's own update
// card (the one the host's dashboard and /update answer) is answered here, through /hub/v1/admin/hub-update. The server
// keeps every rule (pin, pause, pre-flight, the idle wait, the single launch); this card shows the versions, the pre-flight
// line in the dashboard's own words, the outage before any press, and the card's answers. Only the Hub's configured
// administrator presses (canPress); other Hub admins read it. Its own lazy module with its own words, so an older tab or
// server simply leaves it out. Shared pieces from the public update card module: the pre-flight words and Pick a time.
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { register, t, lang } from "/assets/app-i18n.js";
import { Skeleton } from "/assets/ui-states.js";
import { Icon } from "/assets/ui-icons.js";
import { toast } from "/assets/ui-toast.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { dateTimeText, timeText } from "/assets/clock-text.js";
import { checkRich, checkText, failedChecks, pressHere, canSchedule, pickTimeDialog, PickTimeHost, END_OF_DAY } from "/assets/update-card-ui.js";
import { hubClient } from "./hub-client.js";

register("hubSelfUpdate", {
  en: {
    title: "AgEnD on this Hub",
    current: "Current", available: "Available", recommended: "Recommended for Fleets", upToDate: "Up to date", notChecked: "Not checked yet",
    checked: "Last checked {0}", checkFailed: "The last check didn't finish.", check: "Check for updates", checking: "Checking…",
    channel_alpha: "alpha", channel_beta: "beta line", channel_stable: "stable", withChannel: "v{0} ({1})",
    canUpdate: "AgEnD can update itself here.", cantUpdate: "AgEnD can't update here until this is fixed:",
    outage: "Updating restarts the Hub. People signed in to the Hub and connected Fleets are disconnected for about a minute and reconnect by themselves. Agents' work on other Fleets is not affected.",
    updateNow: "Update now", whenIdle: "Update when idle", pickTime: "Pick a time", notNow: "Not now", cancel: "Cancel",
    pickTitle: "When should the Hub update?",
    pickNote: "The Hub updates at that time, once the agents on its computer are idle and outside any \"Don't update during\" window. If it can't start within the \"Longest wait for idle\" (24 hours by default), it asks again. Choose a time within the next 7 days.",
    confirmTitle: "Update the Hub to v{0}?", confirmGo: "Update the Hub",
    confirmNow: "The Hub restarts now. People signed in to the Hub and connected Fleets are disconnected for about a minute and reconnect by themselves. Agents' work on other Fleets is not affected.",
    confirmIdle: "The Hub restarts once the agents on its computer are idle. People signed in to the Hub and connected Fleets are then disconnected for about a minute and reconnect by themselves. Agents' work on other Fleets is not affected.",
    confirmAt: "The Hub restarts at {1}. People signed in to the Hub and connected Fleets are disconnected for about a minute and reconnect by themselves. Agents' work on other Fleets is not affected.",
    scheduled: "The Hub updates to v{0} at {1}.", waiting: "The Hub updates to v{0} once the agents on its computer are idle.", notNowUntil: "Hidden until {0}.",
    updating: "Updating to v{0}…", stage_downloading: "Downloading v{0}…", stage_installed: "v{0} installed. Restarting…", restarting: "The Hub is restarting. This page reconnects by itself.",
    updated: "Updated to v{0}.", rolledBack: "The update didn't finish. The Hub is still on v{0} (rolled back).", failed: "The update didn't finish. The Hub is still on v{0}.",
    readOnly: "Only the Hub's first administrator can update it.",
    goBack: "To go back to an earlier version, run {0} on the Hub's computer.", goBackCmd: "agend rollback <version>",
    pauseTitle: "Don't update during", pauseNone: "None", pauseWhere: "Change these times on the Hub's computer, in its own AgEnD Settings → Advanced.",
    days: "Sun,Mon,Tue,Wed,Thu,Fri,Sat", dayJoin: ", ", dayRange: "{0}–{1}", everyDay: "Every day", endOfDay: "End of day", toEndOfDay: "{0}–{1}",
    err_preflight: "AgEnD can't update here right now: {0}", err_pinned: "Updates are pinned to one version on this Hub's computer.",
    err_running: "An update is already running.", err_changed: "The offer changed. Here is the current one.", err_denied: "Only the Hub's first administrator can update it. Sign in again and retry.",
    err_failed: "That didn't work ({0}). Try again.",
  },
  "zh-TW": {
    title: "這個 Hub 上的 AgEnD",
    current: "目前版本", available: "可用版本", recommended: "建議 Fleet 使用", upToDate: "已是最新版本", notChecked: "尚未檢查",
    checked: "上次檢查：{0}", checkFailed: "上次檢查沒有完成。", check: "檢查更新", checking: "檢查中…",
    channel_alpha: "alpha", channel_beta: "beta 版本線", channel_stable: "穩定版", withChannel: "v{0}（{1}）",
    canUpdate: "AgEnD 可以在這裡自行更新。", cantUpdate: "AgEnD 要等這個問題處理後才能在這裡更新：",
    outage: "更新會讓 Hub 重新啟動。登入 Hub 的人和已連接的 Fleet 會中斷約一分鐘，之後自動重新連接。其他 Fleet 上 Agent 的工作不受影響。",
    updateNow: "立即更新", whenIdle: "閒置時更新", pickTime: "選擇時間", notNow: "稍後再說", cancel: "取消",
    pickTitle: "要在什麼時候更新？",   // the dashboard's own words: already neutral in zh-TW (leader, Lumen #4880)
    pickNote: "Hub 會在那個時間更新，但要等這台電腦上的 Agent 都閒置，且不在「這些時段不更新」內。如果超過「等 Agent 閒下來的上限」（預設 24 小時）還無法開始，會再詢問。請選擇 7 天內的時間。",
    confirmTitle: "要把 Hub 更新到 v{0} 嗎？", confirmGo: "更新 Hub",
    confirmNow: "Hub 會立即重新啟動。登入 Hub 的人和已連接的 Fleet 會中斷約一分鐘，之後自動重新連接。其他 Fleet 上 Agent 的工作不受影響。",
    confirmIdle: "等 Hub 這台電腦上的 Agent 都閒置後，Hub 會重新啟動。屆時登入 Hub 的人和已連接的 Fleet 會中斷約一分鐘，之後自動重新連接。其他 Fleet 上 Agent 的工作不受影響。",
    confirmAt: "Hub 會在 {1} 重新啟動。登入 Hub 的人和已連接的 Fleet 會中斷約一分鐘，之後自動重新連接。其他 Fleet 上 Agent 的工作不受影響。",
    scheduled: "Hub 會在 {1} 更新到 v{0}。", waiting: "等 Hub 這台電腦上的 Agent 都閒置後，Hub 會更新到 v{0}。", notNowUntil: "{0} 前不再顯示。",
    updating: "正在更新到 v{0}…", stage_downloading: "正在下載 v{0}…", stage_installed: "v{0} 已安裝，正在重新啟動…", restarting: "Hub 正在重新啟動，這個頁面會自動重新連接。",
    updated: "已更新到 v{0}。", rolledBack: "更新沒有完成，Hub 仍是 v{0}（已還原）。", failed: "更新沒有完成，Hub 仍是 v{0}。",
    readOnly: "只有 Hub 的第一位管理員可以更新。",
    goBack: "要回到較早的版本，請在 Hub 的電腦上執行 {0}。", goBackCmd: "agend rollback <版本>",
    pauseTitle: "這些時段不更新", pauseNone: "沒有", pauseWhere: "要修改這些時段，請到 Hub 這台電腦自己的 AgEnD「設定 → 進階」。",
    days: "週日,週一,週二,週三,週四,週五,週六", dayJoin: "、", dayRange: "{0}至{1}", everyDay: "每天", endOfDay: "一天結束", toEndOfDay: "{0} 到{1}",
    err_preflight: "AgEnD 目前無法在這裡更新：{0}", err_pinned: "這個 Hub 的電腦已把更新固定在某個版本。",
    err_running: "已有更新正在進行。", err_changed: "可用的更新有變動，以下是目前的內容。", err_denied: "只有 Hub 的第一位管理員可以更新。請重新登入後再試一次。",
    err_failed: "沒有成功（{0}），請再試一次。",
  },
});
const hu = (k, ...a) => t(`hubSelfUpdate.${k}`, ...a);
/** Hours and minutes, as Overview's own "Updated" line (no seconds); another day also names the day. */
const at = (ms) => {
  if (!Number.isFinite(ms)) return "";
  const loc = lang() === "zh-TW" ? "zh-TW" : "en", hm = { hour: "2-digit", minute: "2-digit" };
  return new Date(ms).toDateString() === new Date().toDateString() ? timeText(ms, hm, loc) : dateTimeText(ms, { month: "short", day: "numeric", ...hm }, loc);
};
/** One "Don't update during" window as a line: its days Monday first, a run of three or more as a range ("Mon–Fri",
 *  「週一至週五」), then its hours ("Mon–Fri 09:00–18:00", "Sat, Sun 22:00–06:00", "Every day 00:00–End of day"). */
export function pauseLine(w) {
  const names = hu("days").split(","), week = [1, 2, 3, 4, 5, 6, 0];
  const set = new Set((Array.isArray(w?.days) ? w.days : []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6));
  const runs = [];
  for (const d of week) {
    if (!set.has(d)) continue;
    const last = runs.at(-1);
    if (last && week.indexOf(d) === week.indexOf(last.at(-1)) + 1) last.push(d); else runs.push([d]);
  }
  // M-4196: an end of 23:59 is the end of the day (#4884), shown as such ("Every day 00:00–End of day"). In zh-TW a dash
  // before words runs into them (「00:00–一天結束」 reads as 「00:00——天結束」), so it joins with 到 (Lumen #4888 note 1).
  const hours = w?.to === END_OF_DAY ? hu("toEndOfDay", w?.from ?? "", hu("endOfDay")) : `${w?.from ?? ""}–${w?.to ?? ""}`;
  if (set.size === 7) return `${hu("everyDay")} ${hours}`;
  const parts = runs.flatMap((r) => (r.length >= 3 ? [hu("dayRange", names[r[0]], names[r.at(-1)])] : r.map((d) => names[d])));
  return `${parts.join(hu("dayJoin"))} ${hours}`;
}
/** A sentence with one slot filled by an element (the slot's words are never parsed as markup). */
function withSlot(text, node) {
  const [before, after = ""] = String(text).split("\u0001");
  return html`${before}${node}${after}`;
}
/** The where-to-set line, its quoted menu path kept on one line (「設定 → 進階」, Settings → Advanced). */
function keepPath(text) {
  const m = /「[^」]+」|Settings → Advanced/.exec(text);
  return m ? html`${text.slice(0, m.index)}<span class="hub-self-update-path">${m[0]}</span>${text.slice(m.index + m[0].length)}` : text;
}
const key = () => `hu-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const RESTARTING = new Set(["installed", "stopping", "starting"]);

/** What a refused answer tells the person (the card's own refusals, passed through by the Hub). */
export function refusalText(r, version) {
  if (r.status === 412 && r.preflight) { const first = failedChecks(r.preflight)[0]; return hu("err_preflight", first ? checkText(first, version) : ""); }
  if (r.code === "card_changed" && r.error === "pinned") return hu("err_pinned");
  if (r.code === "update_running") return hu("err_running");
  if (r.code === "card_changed") return hu("err_changed");
  if (r.status === 403) return hu("err_denied");
  return hu("err_failed", r.code || r.error || String(r.status || "network"));
}

export function HubSelfUpdateCard({ client: given = null } = {}) {
  const client = given ?? hubClient();
  const [info, setInfo] = useState(undefined);             // undefined: reading; null: not offered here
  const [busy, setBusy] = useState(false);
  const [restart, setRestart] = useState(null);           // { target, from } while the Hub restarts for an update
  const [result, setResult] = useState(null);             // the line after it came back
  const live = useRef(true);
  const read = async () => {
    const r = await client.hubUpdate();
    if (!live.current) return null;
    if (r.ok) { setInfo(r); return r; }
    if (r.code === "unreachable" || r.status === 0 || r.status >= 500) return { unreachable: true };
    setInfo(null); return null;
  };
  useEffect(() => {
    live.current = true;
    if (!client || client.hubSelfUpdateV1 !== true) { setInfo(null); return () => { live.current = false; }; }
    void read();
    return () => { live.current = false; };
  }, []);
  // While an update runs: follow its progress; once the Hub goes away, wait for it to come back and say how it went.
  const stage = info?.progress?.stage, running = info?.card?.state === "updating" || (stage && !["complete", "failed"].includes(stage));
  useEffect(() => {
    if (!info || !(running || restart)) return undefined;
    const target = restart?.target ?? info.card?.version ?? info.progress?.version, from = restart?.from ?? info.current;
    if (!restart && RESTARTING.has(stage)) setRestart({ target, from });
    const timer = setInterval(async () => {
      const r = await read();
      if (!live.current || !r) return;
      if (r.unreachable) { setRestart((s) => s ?? { target, from }); return; }
      if (restart || RESTARTING.has(r.progress?.stage)) {
        if (r.progress && !["complete", "failed"].includes(r.progress.stage) && r.current === from) return;
        setRestart(null);
        const done = target && String(r.current).replace(/^v/, "") === String(target).replace(/^v/, "");
        setResult(done ? hu("updated", r.current) : r.card?.failed?.rolledBack ? hu("rolledBack", r.current) : hu("failed", r.current));
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [info && running, restart]);

  if (info === null) return null;
  // Overview's own section shape (a heading over the card), as its other sections.
  if (info === undefined) return html`<section class="hub-ov-section hub-self-update"><h3>${hu("title")}</h3><div class="card"><${Skeleton} variant="form" lines=${3} /></div></section>`;
  const c = info.card, offer = info.offer, version = c?.version ?? offer?.version ?? "";
  const fails = failedChecks(info.preflight), press = info.canPress === true;
  const answer = async (body, ask) => {
    if (ask) {
      const idle = body.action === "when-idle" && !info.hubOnly;
      // Update when idle confirms with its own button words; Update now and Pick a time keep "Update the Hub" (Lumen, #4867).
      const yes = await confirmDialog({ title: hu("confirmTitle", version), confirmLabel: idle ? hu("whenIdle") : hu("confirmGo"),
        // Update when idle waits for the agents (its own words); on a Hub-only host it is the "Update now" press and starts at once.
        message: body.at ? hu("confirmAt", version, at(body.at)) : idle ? hu("confirmIdle") : hu("confirmNow") });
      if (!yes) return;
    }
    setBusy(true); setResult(null);
    const r = await client.answerHubUpdate({ ...body, key: key() });
    setBusy(false);
    if (!live.current) return;
    if (r.ok) setInfo((s) => (s ? { ...s, card: r.card } : s));
    else { toast(refusalText(r, version), false); if (r.status === 412 && r.preflight) setInfo((s) => (s ? { ...s, preflight: r.preflight } : s)); }
    void read();
  };
  const check = async () => {
    setBusy(true);
    const r = await client.checkHubUpdate();
    setBusy(false);
    if (!live.current) return;
    if (r.ok) setInfo(r); else toast(refusalText(r, version), false);
  };
  const pick = async () => { const when = await pickTimeDialog({ title: hu("pickTitle"), note: hu("pickNote"), plan: { pause: info.pause, maxIdleWait: info.maxIdleWait, timeZone: info.timeZone } }); if (when) await answer({ action: "pick-time", at: when }, true); };
  // Nothing to wait for on a Hub-only host: the card's Update when idle starts at once, so it is offered as "Update now".
  const nowAction = info.hubOnly ? { action: "when-idle" } : { action: "now", confirm: "update-agend" };
  const btn = (label, run, primary = false, off = false) => html`<button type="button" class=${`btn btn-sm${primary ? " btn-primary" : ""}`} disabled=${busy || off} onClick=${() => { void run(); }}>${label}</button>`;
  const actions = !press || !c || restart ? [] : c.state === "offered" || c.state === "not-now"
    ? [pressHere(info) && btn(hu("updateNow"), () => answer(nowAction, true), true), pressHere(info) && !info.hubOnly && btn(hu("whenIdle"), () => answer({ action: "when-idle" }, true)),
      canSchedule(info) && btn(hu("pickTime"), pick), c.state === "offered" && btn(hu("notNow"), () => answer({ action: "not-now" }))]
    : c.state === "waiting-idle" || c.state === "scheduled" ? [pressHere(info) && btn(hu("updateNow"), () => answer(nowAction, true), true), btn(hu("cancel"), () => answer({ action: "cancel" }))] : [];
  const status = restart ? hu("restarting")
    : running ? (stage === "downloading" ? hu("stage_downloading", version) : RESTARTING.has(stage) ? hu("stage_installed", version) : hu("updating", version))
    : c?.state === "scheduled" ? hu("scheduled", version, at(c.scheduledAt))
    : c?.state === "waiting-idle" ? hu("waiting", version)
    : c?.state === "not-now" && c.notNowUntil ? hu("notNowUntil", at(c.notNowUntil)) : null;
  const channel = offer?.channel ? hu(`channel_${offer.channel}`) : "";
  // Nothing to decide (no offer, nothing running or just finished): one line and an expander, so Overview's own
  // figures are not pushed below the fold (leader, M-3887 S2 capture review).
  const pending = !!(c || offer || running || restart || result || fails.length);
  const checkedRow = html`<div class="field-row hub-self-update-checked"><span class="note">${info.checkFailed ? hu("checkFailed") : info.checkedAt ? hu("checked", at(info.checkedAt)) : ""}</span>
      ${press ? btn(busy ? hu("checking") : hu("check"), check, false, !!(running || restart)) : null}</div>`;
  // A reader (not the first administrator) is not told "AgEnD can update itself here": they cannot press (leader, #4867).
  const preflightLine = info.preflight && (press || fails.length) ? html`<div class=${`hub-self-update-preflight ${fails.length ? "warn" : "ok"}`} role="status">${fails.length
      ? html`<p><span class="hub-self-update-mark" aria-hidden="true"><${Icon} name="alert" size=${14} /></span>${hu("cantUpdate")}</p>${fails.map((f) => html`<p>${checkRich(f, version)}</p>`)}`
      : html`<p><span class="hub-self-update-mark" aria-hidden="true"><${Icon} name="check" size=${14} /></span>${hu("canUpdate")}</p>`}</div>` : null;
  // Where the buttons would be, for someone who cannot press (Lumen, #4867).
  const readerLine = press ? null : html`<p class="note hub-self-update-readonly">${hu("readOnly")}</p>`;
  const tail = html`
    ${Array.isArray(info.pause) ? html`<div class="hub-self-update-pause">
      <p class="hub-self-update-pause-title">${hu("pauseTitle")}</p>
      ${info.pause.length ? html`<ul class="note hub-self-update-pause-list">${info.pause.map((w, i) => html`<li key=${i}>${pauseLine(w)}</li>`)}</ul>` : html`<p class="note hub-self-update-pause-none">${hu("pauseNone")}</p>`}
      <p class="note muted hub-self-update-pause-where">${keepPath(hu("pauseWhere"))}</p></div>` : null}
    <p class="note muted hub-self-update-help">${withSlot(hu("goBack", "\u0001"), html`<code>${hu("goBackCmd")}</code>`)}</p>`;
  const versions = html`<div class="grid2 hub-self-update-versions">
      <div class="field"><span>${hu("current")}</span><strong>${info.current ? `v${info.current}` : "—"}</strong></div>
      <div class="field"><span>${hu("available")}</span><strong>${offer ? (channel ? hu("withChannel", offer.version, channel) : `v${offer.version}`) : info.checkedAt ? hu("upToDate") : hu("notChecked")}</strong></div>
      ${info.recommended ? html`<div class="field"><span>${hu("recommended")}</span><strong>v${info.recommended}</strong></div>` : null}
    </div>`;
  return html`<section class="hub-ov-section hub-self-update" aria-labelledby="hubSelfUpdateTitle" data-pending=${pending ? "yes" : "no"}>
    <h3 id="hubSelfUpdateTitle">${hu("title")}</h3>
    <div class="card hub-self-update-card">
    ${pending ? html`${versions}${checkedRow}${preflightLine}
      ${c || restart ? html`<p class="note hub-self-update-outage">${hu("outage")}</p>` : null}
      ${status ? html`<p class="hub-self-update-status" role="status">${status}</p>` : null}
      ${result ? html`<p class="hub-self-update-result" role="status">${result}</p>` : null}
      ${actions.filter(Boolean).length ? html`<div class="field-row hub-self-update-actions">${actions.filter(Boolean)}</div>` : null}
      ${readerLine}${tail}`
    : html`<details class="hub-self-update-compact"><summary><span class="hub-self-update-chevron" aria-hidden="true"><${Icon} name="chevron" size=${14} /></span><span class="hub-self-update-summary">${info.current ? `v${info.current}` : "—"} · ${info.checkedAt ? hu("upToDate") : hu("notChecked")}</span></summary>
      ${versions}${checkedRow}${preflightLine}${readerLine}${tail}</details>`}
    ${press ? html`<${PickTimeHost} />` : null}
    </div>
  </section>`;
}
