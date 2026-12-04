/**
 * Hub UX U2 (spec 1.2 / 2.6): the administrator's 「讓同仁加入」 card — three steps, each done from server state.
 * This module so far holds step 3 and the join-code slot that B2 (Ridge) mounts into; steps 1–2 follow in this PR.
 *
 * Slot contract (agreed with Ridge, hub-b2-mount-contract / hub-b2-create-gate):
 *   <div id="hubEnrolmentCodeSlot"> mounts `HubEnrolmentCode` from ./hub-enrolment-code.js, lazily, only when the session
 *   advertises "enrolment-code-v1" (an implementation capability, independent of the on/off switch) and the module exports
 *   `enrolmentCodeV1 === true`. A missing module, a failed import or a missing flag leaves the slot empty (upgrade skew).
 *   Props: { client, enabled, host, onChanged } — `enabled` = step 1 done (code creation needs only company join on; a live
 *   code then satisfies step 2), `host` = the display host of step 3's sentence, `onChanged()` after create/revoke so this
 *   card reads its steps again. Revoking stays the component's own (it lists retained codes even with creation off).
 */
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { policyRows, draftPolicySubjects, pickedPolicyRow, subjectKind, subjectId, subjectKey, useAllowedTeams, PolicySubjectLabel, NestedMembershipCheckbox, NestedMembershipImpact, NestedPreviewUnavailable } from "./hub-policy-subjects.js";
import { SubjectPicker, subjectText } from "./hub-subject-picker.js";

import { register, t } from "/assets/app-i18n.js";
import { hubClient } from "./hub-client.js";
import { navigate } from "/assets/app-nav.js";
import { pasteText } from "./hub-people-paste.js";
export const joinStepsV1 = true;
// S-294: this copy takes `admitted` (no read before admission) and `groupScope`. A tab's older copy ignores both, so
// hub-company-join.js mounts it only for the Hub administrator and gives anyone else its own card.
export const joinAdmissionV1 = true;
register("hubJoinSteps", {
  en: {
    // S-295: the step-3 slot beside a tab's older join-code copy that cannot hide the AD-group scope (same line as the card's).
    codesReload: "Reload this page to create join codes.",
    step3: "Tell members how to connect", sentence: "In AgEnD, open Settings → Hub, enter {0}, then sign in with the organization account.",
    // M-3190: 我分享的 Agent → My fleets — the same step, its address in a copyable chip under this line.
    pasteLead: "In AgEnD, open Settings → Hub, paste this address, then sign in with the organization account:",
    copy: "Copy these instructions", copied: "Copied", copyFailed: "Copy failed. Select the sentence and copy it.",
    step3Off: "Finish steps 1 and 2 first.", reading: "Checking the saved Hub settings…", readFailed: "Could not refresh the Hub settings. Try again.", retry: "Try again",
    title: "Let members connect Fleets", lead: "Three steps. Each one is checked against what the Hub has saved.", done: "Done",
    step1: "Let members connect Fleets with their organization account", step1Switch: "Allow organization-account Fleet connections",
    step2: "Who can connect a Fleet", step2Hint: "Add an AD group, team or person who may connect a Fleet, then save.",
    step2Code: " A live join code also completes this step.", step2Admin: "Hub administrators set who can connect a Fleet. A live join code you make in step 3 counts for this step.", step2ByCode: "Done because a join code is live: anyone it covers can connect.", byDn: "Add by distinguished name", dnLabel: "Distinguished name", dnAdd: "Add",
    perPerson: "Each person up to", fleetsUnit: "Fleets", capAsk: "Chat with agents", capPublish: "Share agents", remove: "Remove",
    noGroups: "No group, team or person yet.", previewing: "Checking what this changes…", noImpact: "Nobody loses anything.",
    losing: "These people lose an action", suspended: "These are paused when you save", adminLosesChat: "You would no longer be able to chat with agents.",
    save: "Save", saving: "Saving…", saved: "Saved.", conflict: "Someone else changed this. The page now shows the saved version.",
    stale: "The check is out of date. It has been run again; look at it and save again.", failed: "Could not save. Try again.",
    unsupported: "This directory can't list groups for permissions: that needs Active Directory over LDAPS. Check it under This Hub → Edit AD connection, or send individual invitations instead.", unsupportedNoEditor: "This directory can't list groups for permissions: that needs Active Directory over LDAPS. Send individual invitations instead.", repair: "The saved permissions need repair on the Group permissions page.",
    duplicate: "That group is already on the list.", notFound: "No such group.", notSecurity: "That is not a security group.", invalidDn: "That is not a distinguished name.", unknownGroup: "The group could not be checked. Try again.",
    groupsPage: "Edit the allowed list", advanced: "Link with key fingerprint (Advanced)", advancedHint: "Only for a member who must check the key fingerprint by hand.",
    exceptions: "Individual invitations", otherWays: "Other ways",
  },
  "zh-TW": {
    codesReload: "重新整理這個頁面後才能建立加入碼。",
    step3: "告訴成員怎麼連接", sentence: "在 AgEnD 的「設定 → Hub」輸入 {0}，再用組織帳號登入。",
    pasteLead: "在 AgEnD 的「設定 → Hub」貼上這個位址，再用組織帳號登入：",
    copy: "複製這段說明", copied: "已複製", copyFailed: "複製失敗。請選取這段說明再複製。",
    step3Off: "請先完成步驟 1 和 2。", reading: "正在確認 Hub 已儲存的設定…", readFailed: "目前無法更新 Hub 設定，請再試一次。", retry: "再試一次",
    title: "讓成員連接 Fleet", lead: "三個步驟，每一步都依 Hub 已儲存的設定判斷是否完成。", done: "已完成",
    step1: "允許成員用組織帳號連接 Fleet", step1Switch: "允許以組織帳號連接 Fleet",
    step2: "誰可以連接 Fleet", step2Hint: "新增可以連接 Fleet 的 AD 群組、團隊或人員，然後儲存。",
    step2Code: "有一組有效的加入碼，這一步就算完成。", step2Admin: "誰可以連接 Fleet 由 Hub 管理員設定。你在步驟 3 建立的有效加入碼也算完成這一步。", step2ByCode: "這一步已完成，因為有一組有效的加入碼：加入碼涵蓋的人都可以連接。", byDn: "用辨別名稱新增", dnLabel: "辨別名稱", dnAdd: "新增",
    perPerson: "每人最多", fleetsUnit: "台", capAsk: "和 Agent 聊天", capPublish: "分享 Agent", remove: "移除",
    noGroups: "還沒有群組、團隊或人員。", previewing: "正在檢查這次變更的影響…", noImpact: "沒有人會失去任何權限。",
    losing: "這些人會失去權限", suspended: "儲存後會暫停這些項目", adminLosesChat: "你將無法再和 Agent 聊天。",
    save: "儲存", saving: "儲存中…", saved: "已儲存。", conflict: "有人剛改過這裡。頁面已顯示目前儲存的版本。",
    stale: "檢查結果已過期，已重新檢查。請看過後再儲存一次。", failed: "無法儲存，請再試一次。",
    unsupported: "這個目錄無法列出群組來設定權限：需要 Active Directory 並使用 LDAPS。請到「這個 Hub」分頁的「編輯 AD 連線」檢查，或改用個別邀請。", unsupportedNoEditor: "這個目錄無法列出群組來設定權限：需要 Active Directory 並使用 LDAPS。請改用個別邀請。", repair: "已儲存的權限需要在「群組權限」頁修復。",
    duplicate: "這個群組已經在清單裡。", notFound: "找不到這個群組。", notSecurity: "這不是安全性群組。", invalidDn: "這不是辨別名稱。", unknownGroup: "目前無法確認這個群組，請再試一次。",
    groupsPage: "編輯允許清單", advanced: "含金鑰指紋的連結（進階）", advancedHint: "只給需要自己核對金鑰指紋的成員。",
    exceptions: "個別邀請", otherWays: "其他方式",
  },
});
const sw = (key, ...args) => t(`hubJoinSteps.${key}`, ...args);
/** The web origin as people see it (spec 1.2): no https://, no :443. */
/** S-296: This Hub → Edit AD connection exists only when the Hub offers the directory editor and this tab's client has it. */
export const directoryEditorOffered = (features, client) => Array.isArray(features) && features.includes("directory-editor-v1") && client?.directoryEditorV1 === true;
export function displayHost(webOrigin) {
  try { const u = new URL(String(webOrigin || "")); return u.protocol === "https:" ? u.host.replace(/:443$/, "") : ""; } catch { return ""; }
}
/** The one sentence colleagues need (step 3's), for this Hub. */
export const joinSentence = (webOrigin) => { const host = displayHost(webOrigin); return host ? sw("sentence", host) : ""; };
export const otherWaysLabel = () => sw("otherWays");
export const pasteLeadLabel = () => sw("pasteLead");
/** B2's join-code component in its slot, or nothing (see the contract above). */
// B2 ships the module; until then (and on a Hub that does not serve it) the import fails and the slot stays empty.
const CODE_MODULE = "./hub-enrolment-code.js";
const loadCode = () => import(/* @vite-ignore */ CODE_MODULE);
export function EnrolmentCodeSlot({ features = [], client = hubClient(), enabled = false, host = "", onChanged, load = loadCode, groupScope = true } = {}) {
  const offered = Array.isArray(features) && features.includes("enrolment-code-v1");
  const [Code, setCode] = useState(null), [stale, setStale] = useState(false);
  useEffect(() => {
    let live = true; setCode(null); setStale(false);
    if (offered) Promise.resolve().then(load).then(m => { if (!live || !m || m.enrolmentCodeV1 !== true || typeof m.HubEnrolmentCode !== "function") return;
      // S-295: an older copy offers the administrator's AD-group scope; for anyone else it is not mounted, and the slot says
      // why (step 2 points here), instead of staying empty.
      if (groupScope === true || m.enrolmentScopeGateV1 === true) setCode(() => m.HubEnrolmentCode); else setStale(true); }, () => {});
    return () => { live = false; };
  }, [offered, groupScope]);
  return html`<div id="hubEnrolmentCodeSlot">${offered && Code ? html`<${Code} client=${client} enabled=${enabled} host=${host} onChanged=${onChanged} groupScope=${groupScope} />`
    : offered && stale ? html`<p class="note" data-join-reload>${sw("codesReload")}</p>` : null}</div>`;
}
/** Step 3: the one sentence colleagues need, its copy button (only once steps 1 and 2 are done), and the join-code slot. */
export function JoinStep3({ webOrigin, step1 = false, step2 = false, features = [], client = hubClient(), onChanged, load, pending = false, groupScope = true } = {}) {
  const host = displayHost(webOrigin), ready = step1 && step2 && !!host, [copied, setCopied] = useState(null);
  const copy = async () => { try { await navigator.clipboard.writeText(sw("sentence", host)); setCopied("copied"); } catch { setCopied("copyFailed"); } };
  return html`<li class=${ready ? "now" : ""} data-step="3"><div class="hub-step-body"><span><b>${sw("step3")}</b>
      ${ready ? html`<small class="note hub-join-sentence">${sw("sentence", host)}</small>` : html`<small class="note" id="hubJoinStep3Off">${sw(pending ? "reading" : "step3Off")}</small>`}</span>
    <button type="button" class="btn btn-sm" disabled=${!ready} aria-describedby=${ready ? undefined : "hubJoinStep3Off"} onClick=${copy}>${copied === "copied" ? sw("copied") : sw("copy")}</button>
    ${copied === "copyFailed" ? html`<p class="note" role="alert">${sw("copyFailed")}</p>` : null}
    <${EnrolmentCodeSlot} features=${features} client=${client} enabled=${step1} host=${host} onChanged=${onChanged} groupScope=${groupScope} ...${load ? { load } : {}} />
  </div></li>`;
}

const RESOLVE = { "not-found": "notFound", "not-security-group": "notSecurity", invalid: "invalidDn", unsupported: "unsupported", unknown: "unknownGroup" };
const CAP_ORDER = ["ask_agents", "publish_agents", "pair_fleet"];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** A group lets its members join: connect is allowed with at least one Fleet each. */
export const groupLetsJoin = (g) => !!g && Array.isArray(g.allow) && g.allow.includes("pair_fleet") && g.maxFleets >= 1;
/** Step 2 is done from saved state: the policy is on and a group lets members join — or a join code is live (B2). */
export function step2Done(policy, codes) {
  return !!policy && policy.state === "enabled" && policyRows(policy).some(groupLetsJoin) || Array.isArray(codes) && codes.some((c) => c && c.state === "live");
}
/** The proposed policy: saved fields, these groups, switched on once it has a group (one 儲存, spec 1.2). */
export function proposedPolicy(saved, groups) {
  return draftPolicySubjects(saved, groups.length ? "enabled" : saved.state, groups);
}

/** Step 2: who can join — search, chips, each person's Fleet limit and the two other permissions; the server's check; one 儲存. */
export function JoinStep2({ client = hubClient(), features = [], byCode = false, onSaved } = {}) {
  // S-296: "Edit AD connection" is named only where This Hub offers it.
  const unsupported = directoryEditorOffered(features, client) ? "unsupported" : "unsupportedNoEditor";
  const teamSummaries = useAllowedTeams(client);
  const [view, setView] = useState(null), [groups, setGroups] = useState([]), [preview, setPreview] = useState(null);
  const [msg, setMsg] = useState(null), [saving, setSaving] = useState(false), [dn, setDn] = useState(""), [dnOpen, setDnOpen] = useState(false), [again, setAgain] = useState(0);
  const live = useRef(true), seq = useRef(0);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const load = async () => {
    if (typeof client.groupPolicy !== "function") { setView({ supported: false, binding: "ready", policy: null }); return; }   // an older client
    let r; try { r = await client.groupPolicy(); } catch { r = { ok: false }; }
    if (!live.current) return;
    if (!r.ok) { setView(old => ({ ...old, failed: true })); return; }
    setView(r); setGroups(r.policy ? policyRows(r.policy) : []); setPreview(null);
  };
  useEffect(() => { void load(); }, []);
  const policy = view && view.policy, editable = !!policy && view.supported === true && view.binding === "ready";
  const draft = policy ? proposedPolicy(policy, groups) : null, changed = !!draft && !same(draft, proposedPolicy(policy, policyRows(policy))) || !!policy && !!groups.length && policy.state !== "enabled";
  useEffect(() => {
    if (!editable || !changed) { setPreview(null); return undefined; }
    const mine = ++seq.current; setPreview({ loading: true });
    const timer = setTimeout(async () => {
      let r;
      try { r = await client.previewGroupPolicy(draft); } catch { r = { ok: false }; }
      if (live.current && mine === seq.current) setPreview(r.ok ? { ok: true, ...r } : { ok: false, code: r.code });
    }, 400);
    return () => { clearTimeout(timer); ++seq.current; };
  }, [editable, JSON.stringify(draft), changed, again]);
  const addResolved = async (text) => {
    setMsg(null);
    const r = await client.resolveGroup(text);
    if (!live.current) return false;
    if (!r.ok || r.reason) { setMsg({ err: true, text: sw(r.ok ? (r.reason === "unsupported" ? unsupported : RESOLVE[r.reason] || "unknownGroup") : r.code === "unsupported" ? unsupported : "unknownGroup") }); return false; }
    if (groups.some((g) => subjectKind(g) === "group" && subjectId(g) === r.objectId)) { setMsg({ err: true, text: sw("duplicate") }); return false; }
    // In this card a group is added to let its members join: chat and connect, one Fleet each (the admin can change both).
    setGroups((gs) => [...gs, { group: { realm: r.realm, objectId: r.objectId }, dn: r.dn, allow: ["ask_agents", "pair_fleet"], maxFleets: 1 }]);
    return true;
  };
  const addPicked = async (kind, value) => {
    if (kind === "group") return addResolved(value.dn);
    const row = pickedPolicyRow(kind, value, ["ask_agents", "pair_fleet"]);
    if (groups.some(old => subjectKey(old) === subjectKey(row))) { setMsg({ err: true, text: sw("duplicate") }); return; }
    setMsg(null); setGroups(old => [...old, row]);
  };
  const setCap = (i, cap, on) => setGroups(groups.map((g, j) => j !== i ? g : { ...g, allow: on ? [...new Set([...g.allow, cap])] : g.allow.filter((x) => x !== cap) }));
  const setNested = (i, includeNested) => setGroups(rows => rows.map((row, j) => i === j ? { ...row, includeNested } : row));
  const setFleets = (i, n) => setGroups(groups.map((g, j) => { if (j !== i) return g; const m = Math.max(0, Math.min(8, Math.floor(Number(n)) || 0));
    return { ...g, maxFleets: m, allow: m > 0 ? [...new Set([...g.allow, "pair_fleet"])] : g.allow.filter((x) => x !== "pair_fleet") }; }));
  const save = async () => {
    if (!preview || !preview.ok || saving) return;
    setSaving(true); setMsg(null);
    const r = await client.saveGroupPolicy(draft, preview.previewDigest);
    if (!live.current) return;
    setSaving(false);
    if (r.ok) { setMsg({ text: sw("saved") }); await load(); onSaved?.(); return; }
    setMsg({ err: true, text: sw(r.code === "conflict" ? "conflict" : r.code === "stale-preview" || r.code === "expired" ? "stale" : "failed") });
    if (r.code === "conflict") await load(); else if (r.code === "stale-preview" || r.code === "expired") setAgain((n) => n + 1);
  };
  if (!view) return html`<p class="note" aria-busy="true">${sw("previewing")}</p>`;
  if (view.failed) return html`<div class="hub-join-read-status"><p class="note" role="status">${sw("readFailed")}</p><button type="button" class="btn" onClick=${load}>${sw("retry")}</button></div>`;
  const pv = preview && preview.ok ? preview.impact || {} : null;
  return html`<div class="hub-join-step2">
    ${view.supported !== true ? html`<p class="note" role="status">${sw(unsupported)}</p>` : null}
    ${view.binding === "repair-required" ? html`<p class="err" role="alert">${sw("repair")}</p>` : null}
    ${editable ? html`<${SubjectPicker} client=${client} groupId="hubGroupSearch" disabled=${saving} exclude=${groups.filter(g => subjectKind(g) === "group").map(subjectId)} onPick=${addPicked} onUnsupported=${() => setDnOpen(true)}
      already=${row => groups.some(old => subjectKey(old) === subjectKey(pickedPolicyRow("person", row, [])))} afterAdd=${pasteText("saveToFinish")} />` : null}
    ${byCode ? html`<p class="note" role="status" data-step2-by-code="1">${sw("step2ByCode")}</p>` : null}
    ${groups.length ? html`<ul class="hub-join-groups" role="list">${groups.map((g, i) => html`<li key=${subjectKey(g)} class="s-row hub-row" data-group=${subjectKind(g) === "group" ? subjectId(g) : undefined} data-subject=${subjectKey(g)}>
      <span class="hub-row-text"><${PolicySubjectLabel} row=${g} teams=${teamSummaries} /></span>
      <label class="field hub-join-fleets"><span>${sw("perPerson")}</span><input type="number" min="0" max="8" value=${String(g.maxFleets)} disabled=${!editable} onInput=${(e) => setFleets(i, e.target.value)} /><span>${sw("fleetsUnit")}</span></label>
      <label class="check"><input type="checkbox" checked=${g.allow.includes("ask_agents")} disabled=${!editable} onChange=${(e) => setCap(i, "ask_agents", e.target.checked)} /> ${sw("capAsk")}</label>
      <label class="check"><input type="checkbox" checked=${g.allow.includes("publish_agents")} disabled=${!editable} onChange=${(e) => setCap(i, "publish_agents", e.target.checked)} /> ${sw("capPublish")}</label>
      ${subjectKind(g) === "group" && view.supported ? html`<${NestedMembershipCheckbox} checked=${g.includeNested === true} disabled=${!editable || saving} onChange=${checked => setNested(i, checked)} />` : null}
      ${editable ? html`<button type="button" class="btn btn-sm btn-ghost" onClick=${() => setGroups(groups.filter((_, j) => j !== i))}>${sw("remove")}</button>` : null}</li>`)}</ul>`
      : byCode ? null : html`<p class="note">${sw("noGroups")}</p>`}
    ${editable ? html`<details class="s-ui-disclosure hub-join-bydn" open=${dnOpen} onToggle=${(e) => setDnOpen(e.target.open)}><summary>${sw("byDn")}</summary>
      <form class="hub-step-form" onSubmit=${async (e) => { e.preventDefault(); if (dn.trim() && await addResolved(dn.trim())) setDn(""); }}>
        <label class="field"><span>${sw("dnLabel")}</span><input value=${dn} autocomplete="off" spellcheck=${false} onInput=${(e) => setDn(e.target.value)} /></label>
        <button type="submit" class="btn btn-sm" disabled=${!dn.trim()}>${sw("dnAdd")}</button></form></details>` : null}
    ${msg ? html`<p class=${msg.err ? "err" : "note"} role=${msg.err ? "alert" : "status"}>${msg.text}</p>` : null}
    ${changed && editable ? html`<div class="hub-join-preview" aria-live="polite">${!preview || preview.loading ? html`<p class="note" aria-busy="true">${sw("previewing")}</p>`
      : !preview.ok && preview.code !== "conflict" && (draft.groups.some(row => row.includeNested) || policy.groups.some(row => row.includeNested))
        ? html`<${NestedPreviewUnavailable} retry=${() => setAgain(n => n + 1)} />`
      : !preview.ok ? html`<p class="note" role="status">${sw(preview.code === "conflict" ? "conflict" : "failed")}</p>`
      : html`<${NestedMembershipImpact} value=${pv.nestedMembership} />${pv.teamMembers !== undefined ? html`<p class="note">${subjectText("teamChecked", pv.teamMembers)}</p>` : null}${pv.adminLosesChat ? html`<p class="err" role="alert">${sw("adminLosesChat")}</p>` : null}
        ${(pv.losingActions || []).length ? html`<p class="note"><b>${sw("losing")}</b>: ${pv.losingActions.map((r) => r.name || r.login || r.personId).join(", ")}</p>` : null}
        ${(pv.suspendedOnSave || []).length ? html`<p class="note"><b>${sw("suspended")}</b>: ${pv.suspendedOnSave.map((r) => r.label || r.id).join(", ")}</p>` : null}
        ${!pv.nestedMembership && !(pv.losingActions || []).length && !(pv.suspendedOnSave || []).length && !pv.adminLosesChat ? html`<p class="note">${sw("noImpact")}</p>` : null}
        <div class="field-row"><button type="button" class="btn btn-primary" disabled=${saving} onClick=${save}>${saving ? sw("saving") : sw("save")}</button></div>`}</div>` : null}
  </div>`;
}

/**
 * The card (spec 1.2): first on Administration. Step 1 is the existing switch (its state and writes stay the caller's);
 * step 2 is done from the saved policy or a live join code, read here again whenever step 2 or B2's slot changes something;
 * step 3 waits for both. `groups`: the session offers group permissions (else step 2 cannot be edited here).
 */
/**
 * S-294: `admitted` — the caller may use this card (null: not known yet; false: refused): nothing of the Hub's is read before
 * true. `listElsewhere` — the caller manages joining but not the allowed list (step 2 is the administrator's; "pending" while
 * unknown). `groupScope` — a join code may be limited to an AD group (its picker reads the allowed list's group search: the
 * administrator's). The defaults are the card as it was.
 */
export function HubJoinCard({ view, busy = false, error = null, onToggle, onRetry, groups = false, listElsewhere = false, admitted = true, groupScope = true, features = [], client = hubClient(), webOrigin, children } = {}) {
  const [policy, setPolicy] = useState(null), [codes, setCodes] = useState(null), [tick, setTick] = useState(0);
  const [reading, setReading] = useState(true), [readError, setReadError] = useState(false);
  useEffect(() => {
    let live = true;
    const off = client.onSignedOut?.(() => { live = false; setPolicy(null); setCodes(null); setReading(false); setReadError(true); });
    setReading(admitted !== false); setReadError(false);
    if (admitted !== true) return () => { live = false; off?.(); };
    const read = async () => {
      let failed = false;
      // These also work with a retained client that has no shared read queue.
      for (const [enabled, method, save] of [[groups, "groupPolicy", setPolicy], [true, "enrolmentCodes", setCodes]]) {
        if (!live) return;
        if (!enabled || typeof client[method] !== "function") continue;
        let r; try { r = await client[method](); } catch { r = { ok: false }; }
        if (!live) return;
        if (r?.ok) save(method === "groupPolicy" ? r.policy : Array.isArray(r.codes) ? r.codes : null);
        else { failed = true; if (r?.code !== "backpressure" && r?.timedOut !== true) save(null); }
      }
      if (live) { setReadError(failed); setReading(false); }
    };
    void read();
    return () => { live = false; off?.(); };
  }, [client, groups, tick, admitted]);
  const changed = () => setTick((n) => n + 1);
  const s1 = !!view && view.enabled === true, s2 = step2Done(policy, codes);
  // S-296: done by a live join code alone (no saved row lets anyone connect): the reason replaces step 2's empty-list line.
  const byCode = s2 && !(policy && policy.state === "enabled" && policyRows(policy).some(groupLetsJoin));
  const origin = webOrigin || (typeof location !== "undefined" ? location.origin : "");
  const mark = (done) => done ? html` <span class="tag ok">${sw("done")}</span>` : null;
  return html`<section class="card hub-company-join hub-join-card" data-entry="let-colleagues-join"><h3>${sw("title")}</h3>
    <p class="note">${sw("lead")}</p>
    ${error ? html`<p class="err" role="alert">${error}${onRetry ? html` <button type="button" class="btn btn-sm btn-ghost" onClick=${onRetry}>${sw("retry")}</button>` : null}</p>` : null}
    ${reading || readError ? html`<div class="hub-join-read-status"><p class="note" role="status" aria-busy=${reading}>${sw(reading ? "reading" : "readFailed")}</p>
      ${readError ? html`<button type="button" class="btn" onClick=${changed}>${sw("retry")}</button>` : null}</div>` : null}
    <ol class="hub-steps hub-join-steps">
      <li class=${s1 ? "done" : "now"} data-step="1"><div class="hub-step-body"><span><b>${sw("step1")}${mark(s1)}</b></span>
        ${view ? html`<label class="check"><input type="checkbox" role="switch" class="s-ui-toggle" checked=${view.enabled} disabled=${busy || !!error} onChange=${(e) => onToggle?.(e.target.checked)} /><span>${sw("step1Switch")}</span></label>` : null}</div></li>
      <li class=${s2 ? "done" : s1 ? "now" : ""} data-step="2"><div class="hub-step-body"><span><b>${sw("step2")}${mark(s2)}</b><small class="note">${listElsewhere === true ? sw("step2Admin") : html`${sw("step2Hint")}${features.includes("enrolment-code-v1") ? sw("step2Code") : ""}`}</small>${byCode && !groups ? html`<small class="note" role="status" data-step2-by-code="1">${sw("step2ByCode")}</small>` : null}</span>
        ${groups ? html`<${JoinStep2} client=${client} features=${features} byCode=${byCode} onSaved=${changed} />
          <div class="field-row hub-join-groups-link"><a class="btn btn-sm" href="/ui/hub/admin?view=allowed-list"
            onClick=${(e) => { e.preventDefault(); navigate("/ui/hub/admin?view=allowed-list"); }}>${sw("groupsPage")}</a></div>`
          : listElsewhere === true ? null : html`<p class="note" role="status">${sw(listElsewhere === "pending" ? "reading" : directoryEditorOffered(features, client) ? "unsupported" : "unsupportedNoEditor")}</p>`}</div></li>
      <${JoinStep3} webOrigin=${origin} step1=${s1} step2=${s2} features=${admitted === true ? features : []} client=${client} onChanged=${changed} pending=${!view || reading || readError} groupScope=${groupScope} />
    </ol>
    ${view && view.enabled && view.companyLink ? html`<details class="s-ui-disclosure hub-join-advanced"><summary>${sw("advanced")}</summary><div class="s-disclosure-body"><p class="note">${sw("advancedHint")}</p>
      <label class="field"><span>${sw("advanced")}</span><textarea rows="4" readonly value=${view.companyLink} /></label></div></details>` : null}
    ${children}
  </section>`;
}

