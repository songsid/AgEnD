/** Teams share one roster editor between Administration and the lead's My teams page. */
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { Icon } from "/assets/ui-icons.js";
import { navigate } from "/assets/app-nav.js";
import { register, t } from "/assets/app-i18n.js";
import { ht } from "./hub-teams-strings.js";
// S-296: the list separator lives with its consumer, so a tab that kept the release hub-teams-strings.js still has it.
// S-302: so does a one-member team's count ("1 member", not "1 members").
register("hubTeamsList", { en: { sep: ", ", one: "1 member" }, "zh-TW": { sep: "、", one: "1 位成員" } });
// S-305: the label colon and the space between two sentences follow the language (zh: full-width colon, no space).
register("hubTeamsJoin", { en: { colon: ": ", gap: " " }, "zh-TW": { colon: "：", gap: "" } });
const memberCount = (n) => n === 1 ? t("hubTeamsList.one") : ht("count", n);
// S-303: each part after the lead names starts with "·" and a no-break space, so the separator stays with the next word: a
// wrapped line starts with "· 3 members" instead of ending in a dangling " ·". The part itself still wraps (a department
// name can be 256 characters).
const TEAM_SEP = "·\u00a0";
// S-297: one team's button says "Manage", not "Manage teams" (registered here, with its consumer).
register("hubTeamsRow", { en: { manage: "Manage" }, "zh-TW": { manage: "管理" } });
import { assetUrl } from "/assets/asset-url.js";
import { searchablePeopleQuery } from "./hub-people-query.js";
import { PeoplePaste, pasteText } from "./hub-people-paste.js";

const changes = new Set();
const changed = () => { for (const fn of changes) fn(); };
// Only a fallback for older/fixture servers without isLead; real sessions omit person.
const personId = person => typeof person === "string" ? person : person?.realm && person?.objectId ? `${person.realm}/${person.objectId}` : person?.id || "";
const leadIds = row => row?.leads || (row?.lead ? [row.lead] : []);
const leads = (row, me) => row.isLead === true || row.isLead === undefined && !!me && leadIds(row).includes(me);
const errorText = (out, writing = false) => out?.status === 429 ? ht("busy") : out?.status === 401 || out?.status === 403 ? ht("denied") : ht(writing ? "saveFailed" : "failed");
const date = value => new Date(value).toLocaleDateString();
const cssLoads = new WeakMap();
/** No new editor controls draw before their fresh feature stylesheet has loaded. */
export function linkHubTeamsCss(doc = typeof document === "undefined" ? null : document) {
  if (!doc?.head) return Promise.resolve(false);
  if (cssLoads.has(doc)) return cssLoads.get(doc);
  const promise = new Promise(resolve => {
    const link = doc.createElement("link"); link.setAttribute("rel", "stylesheet"); link.setAttribute("href", assetUrl("/assets/hub-teams.css"));
    link.setAttribute("data-hub-teams-css", "1");
    link.addEventListener("load", () => resolve(true), { once: true });
    link.addEventListener("error", () => { link.remove(); cssLoads.delete(doc); resolve(false); }, { once: true });
    doc.head.appendChild(link);
  });
  cssLoads.set(doc, promise); return promise;
}
function useStyle() {
  const [ready, setReady] = useState(null), [retry, setRetry] = useState(0);
  useEffect(() => { let live = true; linkHubTeamsCss().then(value => { if (live) setReady(value); }); return () => { live = false; }; }, [retry]);
  return [ready, () => { setReady(null); setRetry(n => n + 1); }];
}
function StyleWait({ ready, retry }) {
  return html`<p role="status">${ht(ready === false ? "styleFailed" : "styleLoading")}</p>${ready === false ? html`<button type="button" class="btn" onClick=${retry}>${ht("retry")}</button>` : null}`;
}
const isShedSection = (sec) => !!sec && !sec.ok && ((sec.status === 413 && sec.code === "size-limit") || (sec.status === 429 && sec.code === "backpressure"));
function useTeams(client, { includeSettings = true, takeInitialSeed = null } = {}) {
  const [settings, setSettings] = useState(null);
  const [rows, setRows] = useState(null), [error, setError] = useState(null), [revision, setRevision] = useState(0), epoch = useRef(0);
  useEffect(() => {
    let live = true; const mine = ++epoch.current;
    const seed = revision === 0 && typeof takeInitialSeed === "function" ? takeInitialSeed() : null;
    if (seed?.teams && !isShedSection(seed.teams)) {
      if (seed.teams.ok) { setRows(Array.isArray(seed.teams.teams) ? seed.teams.teams : []); setError(null); }
      else setError(errorText(seed.teams));
    } else {
      Promise.resolve().then(() => client.teams()).then(out => { if (!live || mine !== epoch.current) return;
        if (out.ok) { setRows(Array.isArray(out.teams) ? out.teams : []); setError(null); } else setError(errorText(out));
      }, () => { if (live && mine === epoch.current) setError(ht("failed")); });
    }
    if (includeSettings && client.teamSettings) {
      if (seed?.teamSettings && !isShedSection(seed.teamSettings)) {
        if (seed.teamSettings.ok) setSettings(seed.teamSettings.settings);
      } else {
        Promise.resolve().then(() => client.teamSettings()).then(out => { if (live && mine === epoch.current && out.ok) setSettings(out.settings); }, () => {});
      }
    }
    const end = client.onSignedOut?.(() => { epoch.current++; setSettings(null); setRows([]); setError(ht("denied")); });
    const refresh = () => setRevision(n => n + 1); changes.add(refresh);
    return () => { live = false; epoch.current++; changes.delete(refresh); end?.(); };
  }, [client, revision, includeSettings]);
  return { rows, settings, error, refresh: () => setRevision(n => n + 1) };
}
export function HubMyTeamsEntry({ client, person, active, onPick, takeInitialSeed = null }) {
  const { rows, error } = useTeams(client, { includeSettings: false, takeInitialSeed });
  if (rows === null || error) return null;
  const href = "/ui/hub?view=teams";
  return html`<a class=${`side-row${active ? " active" : ""}`} href=${href} aria-current=${active ? "page" : undefined}
    onClick=${e => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); onPick?.(); navigate(href); }}><${Icon} name="user" /><span class="grow">${ht("title")}</span></a>`;
}

/** Feedback is cancellable and never applies a result from a previous query or team. */
/** M-3975: with `onPickMany` (people only), a "Paste a list" box resolves many through POST /hub/v1/teams/candidates. */
export function TeamSuggestions({ client, kind = "person", teamId, disabled, onPick, policy = false, onPickMany, already }) {
  const [query, setQuery] = useState(""), [answer, setAnswer] = useState(null), [busy, setBusy] = useState(false), epoch = useRef(0), controller = useRef(null);
  useEffect(() => { epoch.current++; controller.current?.abort(); setAnswer(null); setBusy(false);
    return () => { epoch.current++; controller.current?.abort(); }; }, [client, kind, teamId]);
  const search = async () => {
    const q = query.trim(); if (disabled || !searchablePeopleQuery(q)) return;
    const mine = ++epoch.current; controller.current?.abort(); const current = controller.current = new AbortController(); setBusy(true); setAnswer(null);
    let out; try { out = await client.teamSuggestions(kind, q, teamId, current.signal); } catch { out = { ok: false }; }
    if (mine !== epoch.current || current.signal.aborted) return;
    setBusy(false); setAnswer(out);
  };
  const hits = answer?.ok && Array.isArray(answer.candidates) ? answer.candidates.slice(0, 20).filter(row => row.kind === kind) : [];
  return html`<div class="hub-team-search">
    <div class="hub-team-search-line"><label class="field grow"><span>${ht(kind === "group" ? policy ? "groupKind" : "department" : "members")}</span><input type="search" maxlength="64" autocomplete="off" spellcheck=${false}
      placeholder=${ht(kind === "group" ? policy ? "groupQuery" : "departmentQuery" : "personQuery")} value=${query} disabled=${disabled}
      onInput=${e => { epoch.current++; controller.current?.abort(); setQuery(e.target.value); setAnswer(null); setBusy(false); }}
      onKeyDown=${e => { if (e.key === "Enter") { e.preventDefault(); void search(); } }} /></label>
      <button type="button" class="btn hub-team-button" disabled=${disabled || busy || !searchablePeopleQuery(query)} onClick=${search}>${ht("search")}</button></div>
    <p class="note" role="status">${busy ? ht("searching") : !answer ? ht(kind === "group" ? "groupHint" : "searchHint") : !answer.ok ? answer.status === 429 ? ht("busy") : ht("searchFailed") : answer.accountUnavailable ? pasteText("unavailable") : hits.length ? "" : ht("noMatches")}</p>
    ${hits.length ? html`<ul class="hub-team-hits">${hits.map(row => html`<li key=${row.id}><span class="grow"><strong>${row.name}</strong>${row.fromDirectory ? html`<small class="note"> · ${pasteText("directory")}</small>` : null}${row.login ? html`<small class="note"> · ${row.login}</small>` : null}</span>
      <button type="button" class="btn hub-team-button" disabled=${disabled} aria-label=${ht("choose", row.name)} onClick=${() => { epoch.current++; controller.current?.abort(); onPick(row); setQuery(""); setAnswer(null); }}>${ht("pick")}</button></li>`)}</ul>` : null}
    ${kind === "person" && onPickMany && typeof client.teamResolve === "function" ? html`<${PeoplePaste} resolve=${(entries) => client.teamResolve(entries, teamId)}
      view=${(c) => ({ id: c?.id || "", name: c?.name || "", detail: [c?.login, c?.department].filter(Boolean).join(" · ") })}
      already=${already || (() => null)} disabled=${disabled} onAdd=${onPickMany} closable=${false} addWord="join" afterAdd=${pasteText("saveToFinish")} />` : null}
  </div>`;
}
const draftFrom = team => ({ name: team?.name || "", department: team?.department || "", departmentName: team?.departmentName || "", lead: team?.lead || "", leads: leadIds(team),
  members: (team?.memberInfo || (team?.members || []).map(id => ({ id, name: id }))).map(row => ({ ...row })) });
const editableImage = draft => JSON.stringify([draft.name.trim(), draft.department, draft.leads, draft.members.map(row => row.id).sort()]);
function TeamEditor({ client, id, mode, onSaved, onBack, departments = true }) {
  const [view, setView] = useState(null), [draft, setDraft] = useState(draftFrom(null)), [error, setError] = useState(null), [busy, setBusy] = useState(false), [picker, setPicker] = useState(null), [deleting, setDeleting] = useState(false), [reload, setReload] = useState(0), [saved, setSaved] = useState(false);
  const epoch = useRef(0), writing = useRef(false), admin = mode === "admin";
  useEffect(() => {
    let live = true; const mine = ++epoch.current;
    if (id) Promise.resolve().then(() => client.team(id)).then(out => {
      if (!live || mine !== epoch.current) return;
      if (out.ok && out.team) { setView(out.team); setDraft(draftFrom(out.team)); setError(null); setPicker(null); }
      else setError(errorText(out));
    }, () => { if (live && mine === epoch.current) setError(ht("failed")); });
    const end = client.onSignedOut?.(() => { epoch.current++; setView(null); setError(ht("denied")); });
    return () => { live = false; epoch.current++; end?.(); };
  }, [client, id, reload]);
  const allowed = !id || view?.canManage === true;
  const dirty = editableImage(draft) !== editableImage(draftFrom(view));
  const save = async e => {
    e?.preventDefault?.(); if (writing.current || !allowed || (id && !draft.leads.length) || !draft.name.trim()) return;
    writing.current = true; setBusy(true); setError(null); setSaved(false); const mine = ++epoch.current;
    const members = [...new Set([...draft.members.map(row => row.id), ...draft.leads])];
    const value = { name: draft.name.trim(), department: draft.department || null, ...(id ? {leads:draft.leads} : {}), members };
    let out; try { out = id ? await client.updateTeam(id, { ...value, revision: view.revision }) : await client.createTeam(value); } catch { out = { ok: false }; }
    if (mine !== epoch.current) return;
    writing.current = false; setBusy(false);
    if (out.ok && out.team) {
      // Writes may return only the stored Team. Keep known display metadata until
      // the fenced detail read supplies current names, permissions and status.
      const detailed = Array.isArray(out.team.memberInfo);
      const next = detailed ? out.team : { ...view, ...out.team, departmentName: draft.departmentName,
        memberInfo: out.team.members.map(id => draft.members.find(row => row.id === id) || { id, name: id }) };
      setView(next); setDraft(draftFrom(next)); setSaved(true); setPicker(null); changed(); onSaved(out.team);
      if (id && !detailed) setReload(n => n + 1);
    }
    else setError(errorText(out, true));
  };
  const remove = async () => {
    if (writing.current || !allowed || !id) return;
    writing.current = true; setBusy(true); setError(null); const mine = ++epoch.current;
    let out; try { out = await client.deleteTeam(id); } catch { out = { ok: false }; }
    if (mine !== epoch.current) return; writing.current = false; setBusy(false);
    if (out.ok) { changed(); onBack(); } else setError(errorText(out, true));
  };
  // M-3975: a pasted list joins the members draft (up to the 200-person limit); nothing is saved until Save.
  const pickMany = rows => {
    const room = Math.max(0, 200 - draft.members.length), fresh = rows.filter(row => !draft.members.some(member => member.id === row.id));
    setSaved(false); setDraft(old => ({ ...old, members: [...old.members, ...fresh.slice(0, room).filter(row => !old.members.some(m => m.id === row.id))] }));
    // The picker stays open: the paste box says who was added and keeps the rest (Lumen, #4652).
    return { notAdded: fresh.slice(room).map(row => ({ id: row.id, reason: ht("limit") })) };
  };
  const pick = row => {
    setSaved(false);
    if (picker === "department") setDraft(old => ({ ...old, department: row.id, departmentName: row.name }));
    else setDraft(old => ({ ...old, ...(picker === "lead" ? { leads: [...new Set([...old.leads,row.id])].slice(0,5) } : {}), members: old.members.some(member => member.id === row.id) ? old.members : [...old.members, row] }));
    setPicker(null);
  };
  const used = [view?.impact?.grants?.length ? ht("usedAgents",new Set(view.impact.grants.map(g => g.exposureId)).size) : null, view?.impact?.roomCreator ? ht("usedRooms") : null, view?.impact?.allowedList ? ht("usedList") : null].filter(Boolean);
  return html`<section class="card hub-team-editor"><div class="hub-team-head"><h3>${ht(id ? "edit" : "create", view?.name || draft.name)}</h3><button type="button" class="btn hub-team-button" disabled=${busy} onClick=${onBack}>${ht("back")}</button></div>
    ${error ? html`<p class="err" role="alert">${error}</p><button type="button" class="btn hub-team-button" disabled=${busy} onClick=${() => setReload(n => n + 1)}>${ht("refresh")}</button>` : null}
    ${id && view ? html`<p class="note hub-team-usage">${used.length ? ht("usedFor",used.join(" · ")) : ht("unused")}</p><p class="note">${ht("snapshot")}</p>` : null}
    ${id && !view ? html`<p role="status">${ht("loading")}</p>` : html`<form class="form" onSubmit=${save}>
      ${html`<label class="field"><span>${ht("name")}</span><input data-team-name maxlength="100" required value=${draft.name} disabled=${busy || !allowed} onInput=${e => { setDraft(old => ({ ...old, name: e.target.value })); setSaved(false); }} /></label>`}
      ${departments || draft.department ? html`<div class="hub-team-head"><p class="note">${ht("departmentLine", draft.departmentName || ht("chooseDepartment"))}</p>${html`${departments ? html`<button type="button" class="btn hub-team-button" disabled=${busy || !allowed} onClick=${() => setPicker("department")}>${ht("change")}</button>` : null}${draft.department ? html`<button type="button" class="btn hub-team-button" disabled=${busy || !allowed} onClick=${() => setDraft(old => ({...old,department:"",departmentName:""}))}>${ht("clearDepartment")}</button>` : null}`}</div>` : null}
      ${view?.leadEligible === false ? html`<p class="warn" role="status">${ht("disabledLead")}</p>` : null}
      <div class="hub-team-head"><p>${ht("leadPerson")}${t("hubTeamsJoin.colon")}<strong>${draft.leads.map(id => draft.members.find(row => row.id === id)?.name || id).join(t("hubTeamsList.sep")) || ht("creatorLead")}</strong></p>${id ? html`<button type="button" class="btn hub-team-button" disabled=${busy || !allowed || draft.leads.length >= 5} onClick=${() => setPicker("lead")}>${ht("chooseLead")}</button>` : null}</div>
      ${picker ? html`<div class="hub-team-picker"><${TeamSuggestions} key=${picker} client=${client} kind=${picker === "department" ? "group" : "person"} teamId=${id || undefined} disabled=${busy || !allowed} onPick=${pick}
        onPickMany=${picker === "member" ? pickMany : undefined} already=${row => draft.members.some(member => member.id === row.id) ? pasteText("alreadyTeam") : null} /><button type="button" class="btn hub-team-button" onClick=${() => setPicker(null)}>${ht("cancel")}</button></div>` : null}
      <div class="hub-team-head"><h4>${ht("members")} · ${draft.members.length}</h4><button type="button" class="btn hub-team-button" disabled=${busy || !allowed || draft.members.length >= 200} onClick=${() => setPicker("member")}>${ht("add")}</button></div>
      <p class="note">${ht("limit")}${t("hubTeamsJoin.gap")}${ht("leadRequired")}</p>
      <div class="hub-team-table-wrap"><table class="hub-team-table"><thead><tr><th>${ht("members")}</th><th>${ht("role")}</th><th>${ht("signedIn")}</th><th>${ht("agents")}</th><th><span class="sr-only">${ht("remove")}</span></th></tr></thead><tbody>
        ${draft.members.map(row => html`<tr key=${row.id}><td><strong>${row.name}</strong>${row.login ? html`<small class="note hub-team-detail">${row.login}</small>` : null}${row.department ? html`<small class="note hub-team-detail">${row.department}</small>` : null}</td><td data-label=${ht("role")}>${ht(draft.leads.includes(row.id) ? "roleLead" : "roleMember")}</td>
          <td data-label=${ht("signedIn")}>${row.signedIn === true ? ht("yes") : row.signedIn === false ? ht("notYet") : ht("unobserved")}</td><td data-label=${ht("agents")}>${row.agents?.length ? row.agents.map(agent => agent.name).join(", ") : ht("none")}</td><td>${id ? html`<button type="button" class="btn hub-team-button" disabled=${busy || !allowed || (draft.leads.includes(row.id) ? draft.leads.length === 1 : draft.leads.length >= 5)}
          aria-label=${ht(draft.leads.includes(row.id) ? "removeLead" : "makeLead",row.name)} onClick=${() => {setDraft(old => ({...old,leads:old.leads.includes(row.id) ? old.leads.filter(id => id !== row.id) : [...old.leads,row.id]})); setSaved(false);}}>${ht(draft.leads.includes(row.id) ? "demote" : "promote")}</button>` : null}
          <button type="button" class="btn hub-team-button" disabled=${busy || !allowed || draft.leads.includes(row.id)} aria-label=${`${ht("remove")} ${row.name}`} onClick=${() => { setDraft(old => ({ ...old, members: old.members.filter(member => member.id !== row.id) })); setSaved(false); }}>${ht("remove")}</button></td></tr>`)}
      </tbody></table></div>
      <div class="hub-team-actions"><button type="submit" class="btn btn-primary hub-team-button" disabled=${busy || !allowed || !draft.name.trim() || (id && !draft.leads.length)}>${ht(busy ? "saving" : "save")}</button>${dirty || saved ? html`<span role="status">${ht(dirty ? "unsaved" : "saved")}</span>` : null}
        ${allowed && id ? html`<button type="button" class="btn btn-danger hub-team-button" disabled=${busy || !allowed} onClick=${() => setDeleting(true)}>${ht("delete")}</button>` : null}</div>
    </form>`}
    ${deleting ? html`<div class="hub-team-delete" role="region" aria-label=${ht("deleteTitle", view.name)}><h4>${ht("deleteTitle", view.name)}</h4><p>${ht("deleteLead")}</p>
      ${view.impact?.grants?.length || view.impact?.roomCreator ? html`<ul>${view.impact.grants.map(grant => html`<li>${ht("grantExpiry", grant.name, date(grant.expiresAt))}</li>`)}${view.impact.roomCreator ? html`<li>${ht("creators")}</li>` : null}</ul>` : html`<p class="note">${ht("noImpact")}</p>`}
      <div class="hub-team-actions"><button type="button" class="btn hub-team-button" disabled=${busy} onClick=${() => setDeleting(false)}>${ht("cancel")}</button><button type="button" class="btn btn-danger hub-team-button" disabled=${busy} onClick=${remove}>${ht("delete")}</button></div></div>` : null}
  </section>`;
}
export function HubTeamsPage({ client, mode = "lead", person, takeInitialSeed = null }) {
  const [ready, retry] = useStyle(), { rows, settings, error, refresh } = useTeams(client, { includeSettings: true, takeInitialSeed }), [selected, setSelected] = useState(null), me = personId(person);
  const shown = rows || [];
  return html`<div class="hub-teams"><p class="s-page-lead hub-page-lead">${ht(mode === "admin" ? "pageLead" : "myLead")}</p>
    ${!ready ? html`<${StyleWait} ready=${ready} retry=${retry} />` : html`<div class="s-section-layout">
      ${mode === "admin" && settings?.canConfigure && selected === null ? html`<${CreationSettings} client=${client} settings=${settings} onSaved=${refresh} />` : null}
      ${selected !== null ? html`<${TeamEditor} key=${selected} client=${client} id=${selected || null} mode=${mode} departments=${settings?.departments !== false} onBack=${() => { setSelected(null); refresh(); }} onSaved=${team => { setSelected(team.id); refresh(); }} />`
        : html`<section class="card"><div class="hub-team-head"><h3>${ht("title")}</h3>${settings?.canCreate || mode === "admin" && !settings ? html`<button type="button" class="btn btn-primary hub-team-button" onClick=${() => setSelected("")}>${ht("create")}</button>` : null}</div>
          ${error ? html`<p class="err" role="alert">${error}</p><button type="button" class="btn hub-team-button" onClick=${refresh}>${ht("retry")}</button>` : null}
          ${rows === null ? html`<p role="status">${ht("loading")}</p>` : shown.length ? html`<ul class="hub-team-list">${shown.map(row => html`<li key=${row.id}><span class="grow"><strong>${row.name}</strong><small class="note hub-team-detail">${row.leadNames?.join(t("hubTeamsList.sep")) || row.leadName}${row.departmentName ? html` <span class="hub-team-part">${TEAM_SEP}${ht("departmentLine", row.departmentName)}</span>` : null} <span class="hub-team-part">${TEAM_SEP}${memberCount(row.memberCount ?? row.members.length)}</span></small></span>${row.canManage || row.members?.length ? html`<button type="button" class="btn hub-team-button" aria-label=${ht("edit", row.name)} onClick=${() => setSelected(row.id)}>${row.canManage ? t("hubTeamsRow.manage") : ht("view")}</button>` : null}</li>`)}</ul>` : html`<p class="note">${ht(mode === "admin" ? "empty" : "noMine")}</p>`}
        </section>`}
    </div>`}</div>`;
}

/** Policy edits stay local until Save; server re-proves selected identities and admin authority. */
function CreationSettings({client,settings,onSaved}) {
  const [rows,setRows] = useState(settings.creators), [selected,setSelected] = useState(settings.creators.length > 0), [kind,setKind] = useState(null), [busy,setBusy] = useState(false), [error,setError] = useState(null);
  const epoch = useRef(0), writing = useRef(false);
  useEffect(() => {setRows(settings.creators);setSelected(settings.creators.length > 0); return () => {epoch.current++;};},[settings]);
  const save = async () => {
    if (writing.current) return; writing.current=true; setBusy(true); setError(null); const mine=++epoch.current;
    let out; try { out=await client.saveTeamSettings({revision:settings.revision,creators:selected ? rows.map(({kind,id}) => ({kind,id})) : []}); } catch {out={ok:false};}
    if (mine !== epoch.current) return; writing.current=false;setBusy(false);
    if (out.ok) {setKind(null); onSaved();} else setError(errorText(out,true));
  };
  return html`<section class="card hub-team-policy"><h3>${ht("creationTitle")}</h3>
    <label class="field"><span>${ht("creationTitle")}</span><select value=${selected ? "selected" : "admin"} disabled=${busy} onChange=${e => setSelected(e.target.value === "selected")}><option value="admin">${ht("adminOnly")}</option><option value="selected">${ht("selectedCreators")}</option></select></label>
    ${selected ? html`<p class="note">${ht("adminSelected")}</p>` : null}
    ${selected ? html`<ul class="hub-team-list">${rows.map(row => html`<li key=${row.kind+row.id}><span class="grow">${row.name} · ${ht(row.kind === "person" ? "personKind" : "groupKind")}</span><button type="button" class="btn hub-team-button" disabled=${busy} aria-label=${ht("remove")+" "+row.name} onClick=${() => setRows(rows.filter(r => r !== row))}>${ht("remove")}</button></li>`)}</ul>
    <div class="hub-team-actions"><button type="button" class="btn hub-team-button" disabled=${busy || rows.length >= 100} onClick=${() => setKind("person")}>${ht("addPerson")}</button><button type="button" class="btn hub-team-button" disabled=${busy || rows.length >= 100} onClick=${() => setKind("group")}>${ht("addGroup")}</button></div>
    ${kind ? html`<${TeamSuggestions} client=${client} kind=${kind} policy=${true} disabled=${busy} onPick=${row => {setRows(old => old.some(r => r.kind === row.kind && r.id === row.id) ? old : [...old,row]);setKind(null);}}
      onPickMany=${rows_ => {setRows(old => [...old, ...rows_.filter(row => !old.some(r => r.kind === row.kind && r.id === row.id))]);setKind(null);}}
      already=${row => rows.some(r => r.kind === "person" && r.id === row.id)} />` : null}` : null}
    ${error ? html`<p class="err" role="alert">${error}</p>` : null}<button type="button" class="btn hub-team-button" disabled=${busy} onClick=${save}>${ht(busy ? "saving" : "save")}</button></section>`;
}
