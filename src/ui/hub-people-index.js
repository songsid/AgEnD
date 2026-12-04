/**
 * M-3975: Administration → People search — the Hub's people list for search (GET/PUT /hub/v1/admin/people-index,
 * POST …/refresh). Off by default. While it is on, every place that adds people finds them by any part of the name,
 * account or email; adding someone still checks the directory.
 */
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { dateTimeText, zhClock } from "/assets/clock-text.js";

register("hubPeopleIndex", {
  en: {
    title: "People search",
    lead: "When this is on, people are found by any part of their name, account or email everywhere people are added in the Hub. For this, the Hub keeps a search index: a snapshot of eligible people and of people already active on the Hub. It keeps only names, accounts, emails, departments and directory IDs, and uses them only to find people. Matches are suggestions. The Hub checks eligibility before adding someone.",
    toggle: "Keep a people list for search",
    ready: "Last refreshed {0} · {1} people", refreshing: "Refreshing…", empty: "Not refreshed yet.",
    failedKept: "The last refresh failed: {0}. Searches still use the list from {1}.", failed: "The refresh failed: {0}.",
    off: "Off: searches ask the directory directly and match only the start of a name or account.",
    tooMany: "the search list would hold more than {0} people. Allow smaller groups", unsupported: "this directory can't list group members", unknown: "the directory couldn't be read",
    missing: "{0} of the allowed groups are no longer in the directory.",
    note: "The list refreshes every night, and when the allowed groups change. Turning this off deletes it.",
    refresh: "Refresh now", saving: "Saving…", saveFailed: "Couldn't save. Try again.", refreshFailed: "Couldn't start a refresh. Try again.",
  },
  "zh-TW": {
    title: "人員搜尋",
    lead: "開啟後，在 Hub 裡任何新增人員的地方，都能用姓名、帳號或 Email 的任何一部分找人。為此，Hub 會保存一份搜尋索引，收錄符合資格的人員，以及已在 Hub 活動的人員。索引只保存姓名、帳號、Email、部門和目錄 ID，只用來找人。搜尋結果僅供選擇，Hub 會在新增前確認對方是否符合資格。",
    toggle: "儲存人員名單以便搜尋",
    ready: "上次更新：{0} · {1} 人", refreshing: "更新中…", empty: "尚未更新。",
    failedKept: "上次更新失敗：{0}。搜尋仍使用 {1} 的名單。", failed: "更新失敗：{0}。",
    off: "已關閉：搜尋會直接查詢目錄，只比對姓名或帳號的開頭。",
    tooMany: "搜尋名單會超過 {0} 人，請改用較小的群組", unsupported: "這個目錄無法列出群組成員", unknown: "無法讀取目錄",
    missing: "有 {0} 個允許的群組已不在目錄裡。",
    note: "名單每晚自動更新，允許的群組有異動時也會更新。關閉後會刪除這份名單。",
    refresh: "立即更新", saving: "儲存中…", saveFailed: "無法儲存，請再試一次。", refreshFailed: "無法開始更新，請再試一次。",
  },
});
const tp = (key, ...a) => t(`hubPeopleIndex.${key}`, ...a);
const STALE = Symbol("stale");
// The page's own clock words (zh-TW or the English choice), never the browser's locale (Prism, #4650).
const when = (ms) => dateTimeText(ms);
const num = (n) => Number(n).toLocaleString(zhClock() ? "zh-TW" : "en-US");
const reason = (s) => s.failure === "too-many" ? tp("tooMany", num(s.cap ?? 20000)) : s.failure === "unsupported" ? tp("unsupported") : tp("unknown");

/** The card; nothing from a Hub without the index (the read fails, or the feature is absent). */
export function HubPeopleIndexCard({ client }) {
  const [status, setStatus] = useState(null), [busy, setBusy] = useState(false), [msg, setMsg] = useState("");
  const live = useRef(true), poll = useRef(0), seq = useRef(0), last = useRef(null);
  // Every read and change takes a number. An answer that is no longer the newest is STALE and has no effect at all: it
  // neither sets the status nor touches the poll timer, so a slow read started before a change can't put the old state
  // back or cancel the newer operation's poll (Prism, #4650).
  const read = async () => {
    const mine = ++seq.current;
    const r = typeof client?.peopleIndex === "function" ? await client.peopleIndex().catch(() => null) : null;
    if (!live.current || mine !== seq.current) return STALE;
    const ok = r && r.ok !== false && typeof r.enabled === "boolean";
    if (ok) last.current = r;
    setStatus((before) => ok ? r : before && !before.missing ? before : { missing: true });
    return ok ? r : null;
  };
  /** Poll while refreshing. Only the newest operation's answer arms (or stops) the timer. */
  const follow = (s) => {
    clearTimeout(poll.current);
    if (s?.state === "refreshing") poll.current = setTimeout(recheck, 3000);
  };
  // A failed read keeps polling while the last known state is refreshing, so the card recovers by itself (Prism, #4650).
  const recheck = async () => { const r = await read(); if (r !== STALE) follow(r ?? last.current); };
  useEffect(() => { live.current = true; void recheck(); return () => { live.current = false; seq.current++; clearTimeout(poll.current); }; }, [client]);
  if (!status || status.missing) return null;
  const change = async (send, failed) => {
    if (busy) return;
    setBusy(true); setMsg(""); clearTimeout(poll.current);
    const mine = ++seq.current;
    const r = await send().catch(() => null);
    if (!live.current || mine !== seq.current) return;
    setBusy(false);
    if (r && r.ok !== false && typeof r.enabled === "boolean") { last.current = r; setStatus(r); follow(r); return; }
    // A change that failed leaves the Hub as it was: read it again, which resumes polling if it is still refreshing.
    setMsg(failed); void recheck();
  };
  const toggle = (on) => change(() => client.savePeopleIndex({ enabled: on }), tp("saveFailed"));
  const refresh = () => change(() => client.refreshPeopleIndex(), tp("refreshFailed"));
  const s = status;
  const line = !s.enabled ? tp("off")
    : s.state === "refreshing" ? tp("refreshing")
    : s.failure ? (s.refreshedAt ? tp("failedKept", reason(s), when(s.refreshedAt)) : tp("failed", reason(s)))
    : s.refreshedAt ? tp("ready", when(s.refreshedAt), num(s.count ?? 0)) : tp("empty");
  return html`<section class="card hub-people-index" id="hub-admin-people-search"><h3>${tp("title")}</h3>
    <p class="hub-people-index-lead">${tp("lead")}</p>
    ${/* The shared switch style (leader's capture check: the plain unchecked box was nearly invisible in dark mode). */ ""}
    <label class="check"><input type="checkbox" role="switch" class="s-ui-toggle hub-people-index-toggle" checked=${s.enabled} disabled=${busy} onChange=${(e) => toggle(e.target.checked)} /><span>${tp("toggle")}</span></label>
    <p class=${s.enabled && s.failure ? "err hub-people-index-status" : "hub-people-index-status"} role="status" aria-live="polite">${line}</p>
    ${s.enabled && s.missingGroups > 0 ? html`<p class="note">${tp("missing", s.missingGroups)}</p>` : null}
    ${s.enabled ? html`<p class="note">${tp("note")}</p>
      <button type="button" class="btn hub-people-index-refresh" disabled=${busy || s.state === "refreshing"} onClick=${refresh}>${tp("refresh")}</button>` : null}
    ${msg ? html`<p class="err" role="alert">${msg}</p>` : null}
  </section>`;
}
