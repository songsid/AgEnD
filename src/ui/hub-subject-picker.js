/** Selection only. Each consumer keeps its own current authority, preview and mutation flow. */
import { html, useEffect, useMemo, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { GroupSearch } from "./hub-group-search.js";
import { searchablePeopleQuery } from "./hub-people-query.js";
import { PeoplePaste, pasteText } from "./hub-people-paste.js";
register("hubSubjectPicker", {
 en: { kind:"Add a group, team or person", group:"AD group", team:"Team", person:"Person", teamPick:"Choose a team", findPerson:"Find a person", query:"Name or login", hint:"Type 2 to 64 characters.", peopleHint:"Type a name or login: 2 letters or more, or 1 Chinese character.", searching:"Searching…", pickOne:"Choose a person from the list.", none:"No matching people. Try more of their name or login.", more:"More people match. Type more of the name.", pick:"Choose {0}", choose:"Choose", failed:"The directory could not be searched just now. Try again.", limited:"Too many searches. Try again shortly.", retry:"Search again", change:"Choose someone else", teamRow:"{0} · Team · {1} members · Lead: {2}", teamRowOne:"{0} · Team · 1 member · Lead: {2}", teamHint:"Its leads decide who is on this team.", personRow:"{0} · Person", teamChecked:"Team members checked: {0}" },
 "zh-TW": { kind:"新增群組、團隊或人員", group:"AD 群組", team:"團隊", person:"人員", teamPick:"選擇團隊", findPerson:"尋找人員", query:"姓名或帳號", hint:"請輸入 2 到 64 個字。", peopleHint:"輸入姓名或帳號：至少 2 個英文字母，或 1 個中文字。", searching:"搜尋中…", pickOne:"請從清單中選擇一位人員。", none:"找不到符合的人員，請多輸入幾個姓名或帳號的字。", more:"還有更多人員符合，請多輸入幾個字。", pick:"選擇 {0}", choose:"選擇", failed:"目前無法搜尋目錄，請再試一次。", limited:"搜尋太多次了，請稍後再試。", retry:"重新搜尋", change:"重新選擇對象", teamRow:"{0} · 團隊 · {1} 位成員 · 負責人：{2}", teamRowOne:"{0} · 團隊 · 1 位成員 · 負責人：{2}", teamHint:"團隊成員由負責人決定。", personRow:"{0} · 人員", teamChecked:"已檢查的團隊成員：{0}" }
});
export const subjectText = (key, ...args) => t(`hubSubjectPicker.${key}`, ...args);
const g = subjectText;
let sequence = 0;
/** Rows are { person, login, displayName }. M-3975: with `resolve`, a "Paste a list" box resolves many; `onPickMany` takes
 * the picked rows (default: onPick each); `already(row)` names a person the place already has. */
const defaultPersonLabel = p => p.displayName || p.login || "";
const personView = (p, label) => ({ id: p?.person ? `${p.person.realm}/${p.person.objectId}` : "", name: label(p), detail: p?.login && p.login !== p.displayName ? p.login : "" });
export function PeopleSearch({ personLabel = defaultPersonLabel, search, disabled, onPick, id = "hubGrantPerson", resolve, onPickMany, already, afterAdd = "" }) {
  const [query, setQuery] = useState(""), [answer, setAnswer] = useState(null), [busy, setBusy] = useState(false), [retry, setRetry] = useState(0);
  const sequence = useRef(0);
  useEffect(() => {
    const mine = ++sequence.current, q = query.trim(); setAnswer(null);
    if (!searchablePeopleQuery(q)) { setBusy(false); return; }
    setBusy(true); const timer = setTimeout(async () => {
      let out; try { out = await search("person", q); } catch { out = { ok: false }; }
      if (mine !== sequence.current) return;
      setBusy(false); setAnswer(out);
    }, 300);
    return () => { clearTimeout(timer); sequence.current++; };
  }, [query, search, retry]);
  const hits = answer?.ok && Array.isArray(answer.people) ? answer.people.slice(0, 20) : [];
  return html`<div class="hub-group-search">
    <label class="field" for=${id}><span>${g("findPerson")}</span><input id=${id} type="search" autocomplete="off" spellcheck=${false}
      disabled=${disabled} value=${query} placeholder=${g("query")} aria-describedby=${`${id}Note`} onInput=${e => setQuery(e.target.value)} /></label>
    <p id=${`${id}Note`} class="note" role="status">${busy ? g("searching") : !answer ? g("peopleHint") : answer.ok ? answer.accountUnavailable ? pasteText("unavailable") : hits.length ? answer.truncated ? g("more") : g("pickOne") : g("none") : answer.status === 429 ? g("limited") : g("failed")}</p>
    ${answer && !answer.ok && !busy ? html`<button type="button" class="btn btn-sm" disabled=${disabled} onClick=${() => setRetry(n => n + 1)}>${g("retry")}</button>` : null}
    ${hits.length ? html`<ul class="hub-group-hits" role="list">${/* M-5075: anywhere on the row chooses the person; the button stays for the keyboard, and its press reaches the row. */ hits.map(p => html`<li key=${`${p.person?.realm}/${p.person?.objectId}`} class="s-row hub-hit" onClick=${() => { if (!disabled) onPick(p); }}><span class="hub-row-text"><strong>${personLabel(p)}</strong><small class="note"><code>${p.login}</code>${p.fromDirectory ? " · " + pasteText("directory") : ""}</small></span>
      <button type="button" class="btn btn-sm" disabled=${disabled} aria-label=${g("pick", personLabel(p))}>${g("choose")}</button></li>`)}</ul>` : null}
    ${resolve ? html`<${PeoplePaste} resolve=${resolve} view=${p => personView(p, personLabel)} disabled=${disabled} already=${already || (() => null)} afterAdd=${afterAdd}
      onAdd=${(rows) => onPickMany ? onPickMany(rows) : rows.forEach(row => onPick(row))} />` : null}
  </div>`;
}
export function TeamPick({ client, disabled, onPick }) {
  const [answer, setAnswer] = useState(null), [retry, setRetry] = useState(0);
  useEffect(() => { let live = true; Promise.resolve().then(() => client.teams()).then(out => { if (live) setAnswer(out); }, () => { if (live) setAnswer({ ok: false }); }); return () => { live = false; }; }, [client, retry]);
  if (!answer) return html`<p class="note" role="status">${g("searching")}</p>`;
  if (!answer.ok) return html`<p class="err" role="status">${g("failed")}</p><button type="button" class="btn btn-sm" disabled=${disabled} onClick=${() => setRetry(n => n + 1)}>${g("retry")}</button>`;
  return html`<label class="field"><span>${g("teamPick")}</span><select data-grant-team value="" disabled=${disabled} onChange=${e => { const row = answer.teams?.find(row => row.id === e.target.value); if (row) onPick(row); }}><option value="">${g("teamPick")}</option>${(answer.teams || []).map(row => html`<option value=${row.id}>${row.name}</option>`)}</select></label>`;
}

// groups (M-4147): offer "AD group" — false for a picker a non-admin uses (only a Hub admin adds a whole AD group).
export function SubjectPicker({ personLabel = defaultPersonLabel, client, search, kind: controlled, onKind, onPick, selected, onClear, disabled = false, id: inputId, exclude = [], onUnsupported, label, groupId, resolve, onPickMany, already, afterAdd, groups: offerGroups = true, onUseDn }) {
 const [local, setLocal] = useState(offerGroups ? "group" : "person"), id = useMemo(() => inputId || `hubSubject${++sequence}`, [inputId]);
 const kind = controlled || local;
 const query = useMemo(() => search || ((kind, q) => (kind === "group" ? client.searchGroups?.(q) : client.searchAllowedPeople?.(q)) || { ok: false, reason: "unsupported" }), [client, search]);
 const groups = useMemo(() => ({ searchGroups: q => query("group", q) }), [query]);
 const teamLive = typeof client.teams === "function" && (typeof client.teamsLive !== "function" || client.teamsLive());
 const picked = row => onPick?.(kind, row);
 // M-4147: a single choice (people only — no AD groups for a non-admin and no Teams) is no choice: no selector, the person search directly.
 return html`<div class="hub-subject-picker">
  ${!offerGroups && !teamLive ? null : html`<label class="field"><span>${label || g("kind")}</span><select data-subject-kind data-grant-kind=${inputId === "hubGrant" ? true : undefined} value=${kind} disabled=${disabled} onChange=${e => { setLocal(e.target.value); onKind?.(e.target.value); }}>
   ${offerGroups ? html`<option value="group">${g("group")}</option>` : null}${teamLive ? html`<option value="team">${g("team")}</option>` : null}<option value="person">${g("person")}</option></select></label>`}
  ${selected ? html`<div class="s-row"><span class="hub-row-text"><strong>${kind === "person" ? personLabel(selected) : selected.name || selected.displayName || selected.cn || selected.login}${kind === "group" ? html` <small class="note hub-kind-tag">${g("group")}</small>` : null}</strong><small class="note"><code>${selected.login || selected.dn || ""}</code></small></span><button type="button" class="btn btn-sm" disabled=${disabled} onClick=${onClear}>${g("change")}</button></div>`
   : kind === "person" ? html`<${PeopleSearch} personLabel=${personLabel} search=${query} disabled=${disabled} id=${`${id}Person`} onPick=${picked}
       resolve=${resolve === undefined && !search && typeof client.resolveAllowedPeople === "function" ? (entries) => client.resolveAllowedPeople(entries) : resolve || undefined}
       onPickMany=${onPickMany} already=${already} afterAdd=${afterAdd} />`
   : kind === "team" ? html`<${TeamPick} client=${client} disabled=${disabled} onPick=${picked} />`
   : !offerGroups ? null
   : html`<${GroupSearch} client=${groups} id=${groupId || `${id}Group`} disabled=${disabled} exclude=${exclude} unknownHint=${g("failed")} onUnsupported=${onUnsupported} onPick=${picked} onUseDn=${onUseDn} />`}
 </div>`;
}
