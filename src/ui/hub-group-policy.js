// #3298 S-89: Administration → Group permissions, on the Hub's own listener, for the Hub's configured directory administrator.
// Experimental and off by default. The page is a presentation of the server's control (S-88): every list is read fresh, the
// group is looked up by the server (its GUID is the server's, never typed here), the effect of a change is the server's own
// preview, and Save applies exactly that preview (its digest) — one click on the preview already on screen, no extra dialog
// (721ca0c3 addendum 2). Nothing here decides who may do what. Shared components: PageHead, card, s-row, field, btn, tag, note,
// Empty/ErrorState/Skeleton.
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { PageHead } from "/assets/page-head.js";
import { ErrorState, Skeleton } from "/assets/ui-states.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { navigate } from "/assets/app-nav.js";
import { Icon } from "/assets/ui-icons.js";
import { setTitle } from "/assets/app-shell.js";
import { hubClient } from "./hub-client.js";
import { register, t } from "/assets/app-i18n.js";
import { hg } from "./hub-group-strings.js";
import { policyRows, draftPolicySubjects, pickedPolicyRow, subjectKind, subjectId, subjectKey, useAllowedTeams, PolicySubjectLabel, NestedMembershipCheckbox, NestedMembershipImpact, NestedPreviewUnavailable } from "./hub-policy-subjects.js";
import { SubjectPicker, subjectText } from "./hub-subject-picker.js";

import { hr } from "./hub-read-strings.js";
import { pasteText } from "./hub-people-paste.js";
import { AdGroupsNote } from "./hub-ad-groups-note.js";

export const CAPS = [["ask_agents", "capAsk"], ["publish_agents", "capPublish"], ["pair_fleet", "capPair"]];
// S-299 (S-293 §9, leader Q1): every new entry starts with chat and connect, one Fleet each — what most people are added
// for; the administrator sees the row before Save and can change both. Saved rows are never changed.
export const NEW_ROW = Object.freeze(["ask_agents", "pair_fleet"]);
const PREVIEW_DELAY_MS = 400;
const READ_BUSY = "busy";
// M-2724: the step that failed, when the Hub says which (an older Hub doesn't: the plain "didn't answer").
const FAILURE = { unreachable: "failUnreachable", certificate: "failCertificate", "service-sign-in": "failServiceSignIn", lookup: "failLookup" };
// S-296: where This Hub offers Edit AD connection, the certificate and service-account failures name it. The words live
// with this consumer, not in hub-group-strings.js, so a tab that kept the release dictionary still has them (and without
// the editor the release sentences stand).
register("hubGroupDirectoryFix", {
  en: {
    failCertificate: "The Hub didn't trust the directory server's certificate, so it didn't connect. If the server's certificate was renewed or replaced, the Hub's directory settings need the new one: update it under This Hub → Edit AD connection.",
    failServiceSignIn: "The directory refused the Hub's service account. Its password may have changed, or the account may be locked or disabled: check it under This Hub → Edit AD connection.",
  },
  "zh-TW": {
    failCertificate: "Hub 不信任目錄伺服器的憑證，所以沒有連接。如果伺服器的憑證已更新或更換，Hub 的目錄設定需要新的憑證：請到「這個 Hub」分頁按「編輯 AD 連線」更新。",
    failServiceSignIn: "目錄拒絕了 Hub 的服務帳號。可能是密碼已變更，或帳號被鎖定或停用：請到「這個 Hub」分頁按「編輯 AD 連線」檢查。",
  },
});
// S-299 (leader): saving the first time turns the list on, which limits everyone, not only who the preview names. Said
// once in the preview, only for never-on → on. When on, a person is allowed by a list entry or a current role assignment
// with that permission (src/hub/roles/evaluate.ts), hence the role clause.
register("hubGroupTurnOn", {
  en: { everyone: "After you save, people who match no entry, and have no role that allows it, can no longer chat with agents, share agents or connect a Fleet." },
  "zh-TW": { everyone: "儲存後，不符合任何項目、也沒有角色允許的人，將不能再和 Agent 聊天、分享 Agent 或連接 Fleet。" },
});
// S-299 (Prism): a saved change tells Permissions' "Who can do what" to read again (same tab, no reload).
const permissionsChanged = () => { try { globalThis.window?.dispatchEvent(new Event("agend:hub-permissions-changed")); } catch { /* no window */ } };
const failureText = (key, directory) => directory && (key === "failCertificate" || key === "failServiceSignIn") ? t(`hubGroupDirectoryFix.${key}`) : hg(key);
const RESOLVE_REASON = { "not-found": "notFound", "not-security-group": "notSecurity", invalid: "invalidDn", unsupported: "unsupported", unknown: "unknownGroup" };

/** The draft as the server receives it: the saved policy with this page's state and groups, its revision as the compare-and-set. */
export function draftPolicy(saved, state, groups) {
  return draftPolicySubjects(saved, state, groups);
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** #3298 S-89: the prominent entry to Group permissions at the top of Administration (discovery without docs). */
export function GroupPermissionsCard() {
  const go = (e) => { e.preventDefault(); navigate("/ui/hub/admin?view=groups"); };
  return html`<section class="card hub-groups-entry" data-entry="group-permissions"><h3>${hg("entryTitle")} <span class="tag warn">${hg("experimental")}</span></h3>
    <p class="note">${hg("entryHint")}</p>
    <div class="hub-groups-actions"><a class="btn btn-primary" href="/ui/hub/admin?view=groups" onClick=${go}>${hg("entryOpen")}</a></div></section>`;
}

export function HubGroupPolicyPage({roleShortcut=false,directory=false,ownTitle=true}={}) {
  // S-297 (Lumen): under Administration's Permissions tab (ownTitle false) the page is "Allowed list" in both role modes,
  // and the tab bar is the way back, so it draws no crumb of its own.
  const title=hg(roleShortcut||!ownTitle?"allowedListTitle":"title");
  const c = hubClient();
  const teamSummaries = useAllowedTeams(c);
  // The tab names this page (Argon #17); under Administration's tabs (S-297) the page title stays "Administration".
  useEffect(() => { if (ownTitle) setTitle(title); }, [title, ownTitle]);
  const [view, setView] = useState(null), [error, setError] = useState(""), [msg, setMsg] = useState(null);
  const [state, setState] = useState("never-enabled"), [groups, setGroups] = useState([]);
  const [dn, setDn] = useState(""), [adding, setAdding] = useState(false), [addError, setAddError] = useState("");
  const [preview, setPreview] = useState(null), [saving, setSaving] = useState(false), [again, setAgain] = useState(0);
  const live = useRef(true), seq = useRef(0), readSeq = useRef(0), retry = useRef(null);
  useEffect(() => { live.current = true; return () => { live.current = false; readSeq.current++; clearTimeout(retry.current); }; }, []);
  const load = async () => {
    if (!live.current) return;
    clearTimeout(retry.current); retry.current = null;
    const mine = ++readSeq.current;
    setError("");
    const r = await c.groupPolicy();
    if (!live.current || mine !== readSeq.current) return;
    if (!r.ok && r.code === "backpressure") {
      setError(READ_BUSY); const seconds = Number(r.retryAfter);
      retry.current = setTimeout(() => { if (live.current && mine === readSeq.current) void load(); },
        (Number.isFinite(seconds) && seconds > 0 ? Math.max(1, Math.min(300, seconds)) : 10) * 1000);
      return;
    }
    if (!r.ok) { setError(r.code === "denied" ? hg("contactAdmin") : hg("failed")); return; }
    setView(r);
    if (r.policy) { setState(r.policy.state); setGroups(policyRows(r.policy)); }
    setPreview(null);
  };
  useEffect(() => { void load(); }, []);
  const policy = view && view.policy;
  const editable = !!policy && view.supported === true && view.binding === "ready";
  const draft = policy ? draftPolicy(policy, state, groups) : null;
  const changed = !!draft && !same(draft, draftPolicy(policy, policy.state, policyRows(policy)));
  // The server's preview of the draft, refreshed as it changes. A stale answer (an older draft) is dropped.
  useEffect(() => {
    if (!editable || !changed) { setPreview(null); return undefined; }
    const mine = ++seq.current;
    setPreview({ loading: true });
    const timer = setTimeout(async () => {
      const r = await c.previewGroupPolicy(draft);
      if (!live.current || mine !== seq.current) return;
      setPreview(r.ok ? { ok: true, ...r } : { ok: false, code: r.code });
    }, PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [editable, JSON.stringify(draft), again]);
  const add = async (e, selectedDn = dn) => {
    e?.preventDefault?.();
    const text = selectedDn.trim();
    if (!text || adding) return;
    setAdding(true); setAddError("");
    const r = await c.resolveGroup(text);
    if (!live.current) return;
    setAdding(false);
    if (!r.ok) { setAddError(hg(r.code === "unsupported" ? "unsupported" : "unknownGroup")); return; }
    if (r.ok && r.reason) { setAddError(r.reason === "unknown" && Object.hasOwn(FAILURE, r.failure ?? "") ? failureText(FAILURE[r.failure], directory) : hg(RESOLVE_REASON[r.reason] || "unknownGroup")); return; }
    const key = { realm: r.realm, objectId: r.objectId };
    if (groups.some((g) => subjectKind(g) === "group" && subjectId(g) === key.objectId)) { setAddError(hg("duplicate")); return; }
    addRow({ group: key, dn: r.dn, allow: [...NEW_ROW], maxFleets: 1 }); setDn("");
  };
  const addPicked = async (kind, value) => {
    if (kind === "group") return add(null, value.dn);
    const row = pickedPolicyRow(kind, value, [...NEW_ROW]);
    if (groups.some(old => subjectKey(old) === subjectKey(row))) { setAddError(hg("duplicate")); return; }
    setAddError(""); addRow(row);
  };
  // S-299: a list that was never on starts limiting with its first entry (shown as "Turns on when you save" until Save);
  // removing that entry again before Save leaves it off.
  const addRow = (row) => { setGroups(old => [...old, row]); if (policy?.state === "never-enabled") setState("enabled"); };
  const removeRow = (i) => { const rest = groups.filter((_, j) => j !== i); setGroups(rest); if (policy?.state === "never-enabled" && !rest.length) setState("never-enabled"); };
  const setCap = (i, cap, on) => setGroups(groups.map((g, j) => j !== i ? g : { ...g, allow: on ? [...g.allow, cap] : g.allow.filter((x) => x !== cap),
    // Connecting a fleet needs at least one slot.
    maxFleets: on && cap === "pair_fleet" && g.maxFleets === 0 ? 1 : g.maxFleets }));
  const setFleets = (i, n) => setGroups(groups.map((g, j) => j !== i ? g : { ...g, maxFleets: Math.max(0, Math.min(8, Number(n) || 0)) }));
  // M-2724: on, with no group, gates every person (a failed group add left exactly that saved on a pilot Hub). Allowed, as
  // removing the last group is, but said plainly in the preview and asked once at Save.
  const gatesEveryone = state === "enabled" && groups.length === 0;
  const save = async () => {
    if (!preview || !preview.ok || saving) return;
    if (gatesEveryone && !(await confirmDialog({ title: hg("noGroupsAsk"), message: hg("noGroupsOn"), confirmLabel: hg("noGroupsGo"), danger: true }))) return;
    if (!live.current) return;
    setSaving(true); setMsg(null);
    const r = await c.saveGroupPolicy(draft, preview.previewDigest);
    if (!live.current) return;
    setSaving(false);
    if (r.ok) { setMsg({ ok: true, text: hg("saved") }); permissionsChanged(); await load(); return; }
    setMsg({ ok: false, text: hg(r.code === "conflict" ? "conflict" : r.code === "stale-preview" ? "previewStale" : r.code === "expired" ? "previewExpired" : "failed") });
    // A preview the server no longer holds is checked again (the person sees the fresh effect before saving).
    if (r.code === "stale-preview" || r.code === "expired") setAgain((n) => n + 1);
  };
  const resume = async (row) => {
    setMsg(null);
    const r = await c.resumeGroupResource(row.resource, policy.revision, row.lifecycleRevision);      // the resource carries its own revision
    if (!live.current) return;
    setMsg(r.ok ? { ok: true, text: hg("resumed") } : { ok: false, text: hg(r.code === "conflict" ? "conflict" : "failed") });
    if (r.ok) permissionsChanged();
    await load();
  };
  // Back to Administration first, as a sub-page's crumb (My shared agents → an agent draws it the same way), then the page's
  // head (Argon #14: the link sat below the head, a raw "←").
  const head = html`${ownTitle ? html`<a class="hub-crumb" href="/ui/hub/admin" onClick=${(e) => { e.preventDefault(); navigate("/ui/hub/admin"); }}><${Icon} name="back" size=${14} />${hg("back")}</a>` : null}
    <${PageHead} title=${title} scope=${hg("experimental")} lead=${hg("lead")} />`;
  if (error) return html`<div class="col hub-owner hub-groups">${head}<div class="s-section-layout">${error === READ_BUSY
    ? html`<p class="note" role="status" data-groups="busy">${hr("busy")}</p>`
    : html`<${ErrorState} message=${error} onRetry=${load} />`}</div></div>`;
  if (!view) return html`<div class="col hub-owner hub-groups">${head}<div class="s-section-layout"><section class="card"><${Skeleton} variant="rows" lines=${4} /></section></div></div>`;
  // The card names the SAVED state; a turn on/off not saved yet is shown as pending, never as already on (Cairn #3372).
  const saved = policy ? policy.state : "never-enabled";
  const stateKey = saved === "enabled" ? "Enabled" : saved === "suspended" ? "Suspended" : "Never";
  const pending = !!policy && state !== saved;
  const paused = Array.isArray(view.paused) ? view.paused : [];
  const pv = preview && preview.ok ? preview.impact || {} : null;
  const list = (rows, label) => rows && rows.length ? html`<div class="hub-groups-impact"><b>${label}</b><ul>${rows.map((r, i) => html`<li key=${i}>${r.name || r.label || r.dn || r.personId || r.id}${r.login ? html` <small class="note"><code>${r.login}</code></small>` : null}</li>`)}</ul></div>` : null;
  return html`<div class="col hub-owner hub-groups">${head}
    <div class="s-section-layout">
      ${view.supported !== true ? html`<p class="note" role="status" data-reason="unsupported">${hg("unsupported")}</p>` : null}
      ${view.binding === "repair-required" ? html`<p class="err" role="alert" data-reason="repair">${hg("repair")}</p>` : null}
      ${msg ? html`<p class=${msg.ok ? "note" : "err"} role=${msg.ok ? "status" : "alert"}>${msg.text}</p>` : null}
      ${!policy ? null : html`<section class="card hub-groups-state"><h3>${hg(`state${stateKey}`)}</h3><p class="note">${hg(`state${stateKey}Hint`)}</p>
        ${pending ? html`<p class="note" role="status" data-pending=${state === "enabled" ? "on" : "off"}><span class="tag warn">${hg("notSaved")}</span> ${hg(state === "enabled" ? "pendingOn" : "pendingOff")}</p>` : null}
        ${editable ? html`<div class="hub-groups-actions">${pending
          ? html`<button type="button" class="btn btn-sm" onClick=${() => setState(saved)}>${hg("undo")}</button>`
          : state === "enabled"
          ? html`<button type="button" class="btn btn-sm" onClick=${() => setState("suspended")}>${hg("turnOff")}</button>`
          : html`<button type="button" class="btn btn-sm" onClick=${() => setState("enabled")}>${hg("turnOn")}</button>`}</div>` : null}
      </section>
      <section class="card hub-groups-list"><h3>${hg("groupsTitle")}</h3>${view.supported ? html`<${AdGroupsNote} />` : null}
        ${groups.length ? html`<div class="hub-rows">${groups.map((g, i) => html`<div key=${subjectKey(g)} class="s-row hub-row hub-group-row" data-group=${subjectKind(g) === "group" ? subjectId(g) : undefined} data-subject=${subjectKey(g)}>
          <span class="hub-row-text"><${PolicySubjectLabel} row=${g} teams=${teamSummaries} /></span>
          ${CAPS.map(([cap, word]) => html`<label key=${cap} class="hub-group-cap"><input type="checkbox" checked=${g.allow.includes(cap)} disabled=${!editable} onChange=${(e) => setCap(i, cap, e.target.checked)} /> ${hg(word)}</label>`)}
          ${subjectKind(g) === "group" && view.supported ? html`<${NestedMembershipCheckbox} checked=${g.includeNested} disabled=${!editable} onChange=${includeNested =>
            setGroups(rows => rows.map((row, j) => j === i ? { ...row, includeNested } : row))} />` : null}
          <label class="field hub-group-fleets" title=${hg("fleetsHint")}><span>${hg("fleets")}</span><input type="number" min="0" max="8" value=${String(g.maxFleets)} disabled=${!editable || !g.allow.includes("pair_fleet")} onInput=${(e) => setFleets(i, e.target.value)} /></label>
          ${editable ? html`<button type="button" class="btn btn-sm btn-ghost" onClick=${() => removeRow(i)}>${hg("remove")}</button>` : null}
        </div>`)}</div>` : html`<p class="note">${hg("noGroups")}</p>`}
        ${editable ? html`<${SubjectPicker} client=${c} disabled=${adding || saving} exclude=${groups.filter(g => subjectKind(g) === "group").map(subjectId)} onPick=${addPicked}
          already=${row => groups.some(old => subjectKey(old) === subjectKey(pickedPolicyRow("person", row, [])))} afterAdd=${pasteText("saveToFinish")}
          onUseDn=${() => document.getElementById("hubGroupsDn")?.focus()} />` : null}
        ${editable ? html`<form class="hub-step-form" onSubmit=${add}><label class="field"><span class="sr-only">${hg("addLabel")}</span>
          <input id="hubGroupsDn" placeholder=${hg("addPlaceholder")} aria-label=${hg("addLabel")} autocomplete="off" spellcheck=${false} autocapitalize="none" value=${dn} onInput=${(e) => { setDn(e.target.value); setAddError(""); }} /></label>
          <button type="submit" class="btn btn-sm" disabled=${!dn.trim() || adding}>${adding ? hg("resolving") : hg("add")}</button></form>` : null}
        ${addError ? html`<p class="err" role="alert">${addError}</p>` : null}
      </section>
      ${policy && policy.denies && policy.denies.length ? html`<section class="card"><h3>${hg("deniesTitle")}</h3><p class="note">${hg("deniesHint")}</p>
        <div class="hub-rows">${policy.denies.map((d) => html`<div key=${d.person.objectId} class="s-row hub-row"><span class="hub-row-text">${d.name || d.person.objectId}</span>
          ${d.deny.map((cap) => html`<span key=${cap} class="tag warn">${hg((CAPS.find(([c]) => c === cap) || [0, cap])[1])}</span>`)}</div>`)}</div></section>` : null}
      ${changed ? html`<section class="card hub-groups-preview" aria-live="polite"><h3>${hg("previewTitle")}</h3>
        ${!preview || preview.loading ? html`<p class="note" aria-busy="true"><span class="out-spin" aria-hidden="true"></span> ${hg("previewing")}</p>`
          : !preview.ok && preview.code !== "conflict" && (draft.groups.some(row => row.includeNested) || policy.groups.some(row => row.includeNested))
            ? html`<${NestedPreviewUnavailable} retry=${() => setAgain(n => n + 1)} />`
          : !preview.ok ? html`<p class="note" role="status">${preview.code === "unavailable" || preview.code === "not-found" ? hg("enableLater") : preview.code === "conflict" ? hg("conflict") : hg("failed")}</p>`
          : html`${state === "enabled" && policy.state === "never-enabled" ? html`<p class="note" data-reason="turns-on">${t("hubGroupTurnOn.everyone")}</p>` : null}${gatesEveryone ? html`<p class="err" role="alert" data-reason="no-groups">${hg("noGroupsOn")}</p>` : null}${pv.adminLosesChat ? html`<p class="err" role="alert">${hg("adminLosesChat")}</p>` : null}
            <${NestedMembershipImpact} value=${pv.nestedMembership} />
            ${pv.teamMembers !== undefined ? html`<p class="note">${subjectText("teamChecked", pv.teamMembers)}</p>` : null}
            ${list(pv.losingActions, hg("losingActions"))}${pv.held && pv.held.length ? html`<div class="hub-groups-impact hub-groups-held" data-held=${pv.held.length}><b>${hg("held", pv.held.length)}</b><p class="note">${hg("heldHint")}</p>
              <ul>${pv.held.map((r, i) => html`<li key=${i}>${r.name || r.personId}${r.login ? html` <small class="note"><code>${r.login}</code></small>` : null}</li>`)}</ul></div>` : null}${list(pv.losingPublication, hg("losingPublication"))}${list(pv.grandfathered, hg("grandfathered"))}${list(pv.suspendedOnSave || pv.suspended, hg("suspended"))}
            ${!pv.nestedMembership && !(pv.losingActions || []).length && !(pv.losingPublication || []).length && !(pv.suspendedOnSave || pv.suspended || []).length && !pv.adminLosesChat ? html`<p class="note">${hg("noImpact")}</p>` : null}
            <div class="hub-groups-actions"><button type="button" class="btn btn-primary" disabled=${saving} onClick=${save}>${state === "enabled" && policy.state !== "enabled" ? hg("saveOn") : hg("save")}</button></div>`}
      </section>` : null}
      ${paused.length ? html`<section class="card hub-groups-paused"><h3>${hg("pausedTitle")}</h3><p class="note">${hg("pausedHint")}</p>
        <div class="hub-rows">${paused.map((row) => html`<div key=${`${row.resource.kind}:${row.resource.id}`} class="s-row hub-row" data-paused=${row.resource.id}>
          <span class="tag">${hg(row.resource.kind === "fleet" ? "kindFleet" : row.resource.kind === "exposure" ? "kindExposure" : "kindAsker")}</span>
          <span class="hub-row-text"><strong>${row.label || row.resource.id}</strong>${row.owner ? html`<small class="note">${row.owner.name || ""}</small>` : null}</span>
          <button type="button" class="btn btn-sm" onClick=${() => resume(row)}>${hg("resume")}</button></div>`)}</div></section>` : null}`}
    </div></div>`;
}
