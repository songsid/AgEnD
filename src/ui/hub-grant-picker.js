/** Exact owner/exposure suggestions; the server re-resolves the selected immutable identity at commit. */
import { html, useEffect, useMemo, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { Dialog } from "/assets/ui-dialog.js";
import { SubjectPicker } from "./hub-subject-picker.js";
import { MemberSubjectPicker, groupsOffered } from "./hub-people-choices.js";
import { hubClient } from "./hub-client.js";
import { assetUrl } from "/assets/asset-url.js";
register("hubGrantPicker", {
  en: {
    self: "{0} (you)", title: "Allow access to {0}", kind: "Allow", person: "A person", group: "An AD security group", team: "A team", teamPick: "Choose a team", teamHint: "The team's current members may ask. Removing someone from the team ends that permission. The grant's expiry keeps running.", findPerson: "Find a person", query: "Name or login", hint: "Type 2 to 64 characters.",
    searching: "Searching…", none: "No matching people. Try more of their name or login.", more: "More people match. Type more of the name.", pick: "Choose {0}", choose: "Choose", change: "Choose someone else",
    failed: "The directory could not be searched just now. Try again.", unsupported: "This directory does not support that search.", limited: "Too many searches. Try again shortly.", retry: "Search again",
    days: "Access lasts", day: "{0} days", oneDay: "1 day", expiry: "Choose up to 90 days. Access expires automatically. Removing the grant also ends access to its chats.",
    nested: "Include nested groups", impact: "What this change does", policyHint: "Hub group permissions still apply.", gained: "Gain access ({0})", lost: "Lose access ({0})",
    unavailable: "The membership preview is unavailable.", check: "Check again", nestedHint: "Members of this group and its nested groups are checked again for every action. Primary groups are excluded.",
    groupHint: "Direct members are checked again for every action. Nested and primary groups are not included. Whoever manages this AD group can change who may ask. Each person has a private chat.",
    saved: "Saved", save: "Allow", cancel: "Cancel", remove: "Remove {0}", manyNote: "How long access lasts applies to everyone listed.", notAllowed: "Not allowed: {0}. They stay listed. Check them and try again.", refused: "The selected person or group changed or is no longer available. Search and choose again.", saveFailed: "Access could not be saved. Check the current agent and try again.",
  },
  "zh-TW": {
    self: "{0}（你）", title: "允許向 {0} 提問", kind: "允許對象", person: "人員", group: "AD 安全性群組", team: "團隊", teamPick: "選擇團隊", teamHint: "依團隊目前的成員允許提問。成員離開團隊後就不再適用這份權限，授權的到期時間照常計算。", findPerson: "尋找人員", query: "姓名或帳號", hint: "請輸入 2 到 64 個字。",
    searching: "搜尋中…", none: "找不到符合的成員。請多輸入幾個姓名或帳號的字。", more: "還有更多成員符合，請多輸入幾個字。", pick: "選擇 {0}", choose: "選擇", change: "重新選擇對象",
    failed: "目前無法搜尋目錄，請再試一次。", unsupported: "這個目錄不支援這項搜尋。", limited: "搜尋太多次了，請稍後再試。", retry: "重新搜尋",
    days: "允許多久", day: "{0} 天", oneDay: "1 天", expiry: "最長 90 天，到期自動失效。移除授權也會結束其聊天存取權。",
    nested: "包含子群組", impact: "這項變更的影響", policyHint: "提問仍須符合 Hub 群組權限。", gained: "取得權限（{0}）", lost: "失去權限（{0}）",
    unavailable: "目前無法預覽成員變更。", check: "重新檢查", nestedHint: "每次操作都會重新檢查這個群組及其子群組的成員，不含主要群組。",
    groupHint: "每次操作都會重新檢查直接成員，不含巢狀或主要群組。能管理這個 AD 群組的人，也能改變誰可以提問。每個人都有自己的私人對話。",
    saved: "已儲存", save: "允許提問", cancel: "取消", remove: "移除 {0}", manyNote: "允許多久，適用於清單上的每個人。", notAllowed: "沒有允許：{0}。他們仍留在清單上，請確認後再試一次。", refused: "選取的成員或群組已變更或無法使用，請重新搜尋選擇。", saveFailed: "無法儲存授權，請確認目前的 Agent 後再試。",
  },
});
const g = (key, ...args) => t(`hubGrantPicker.${key}`, ...args);
/** Fresh lazy picker rules must not depend on the shell's retained app.css. */
export function linkHubGrantPickerCss(doc = typeof document !== "undefined" ? document : null) {
  try {
    if (!doc?.head || doc.querySelector('link[data-hub-grant-picker-css="1"]')) return;
    const link = doc.createElement("link");
    link.setAttribute("rel", "stylesheet"); link.setAttribute("href", assetUrl("/assets/hub-grant-picker.css")); link.setAttribute("data-hub-grant-picker-css", "1");
    doc.head.appendChild(link);
  } catch { /* The form's existing controls still work if the stylesheet cannot be linked. */ }
}
export function HubGrantPicker({ x, client, act, onClose, targets, grant, onResults, extra, legacy = false, onSettled }) {
  const [login, setLogin] = useState("");
  const [kind, setKind] = useState("person"), [selected, setSelected] = useState(null), [days, setDays] = useState(7), [busy, setBusy] = useState(false), [error, setError] = useState(null), [unsupported, setUnsupported] = useState(false);
  const [targetResults, setTargetResults] = useState({});
  // M-3975: people from a pasted list, allowed together by the one Allow button (each through the existing grant route).
  const [many, setMany] = useState([]);
  const pid = (row) => `${row?.person?.realm}/${row?.person?.objectId}`;
  const personLabel = row => {
    const name = row.displayName || row.login;
    return x.owner?.objectId && row.person?.objectId === x.owner.objectId && row.person.realm === x.owner.realm
      ? g("self", name) : name;
  };
  const life = useRef(0), writing = useRef(false), controllers = useRef(new Set());
  const search = useMemo(() => async (kind, q) => {
    const controller = new AbortController(); for (const old of controllers.current) old.abort(); controllers.current.add(controller);
    const timer = setTimeout(() => controller.abort(), 10_000);
    try { return await client.searchGrantSubjects(x.id, x.revision, kind, q, controller.signal); }
    finally { clearTimeout(timer); controllers.current.delete(controller); }
  }, [client, x.id, x.revision]);
  useEffect(() => {
    linkHubGrantPickerCss();
    const mine = life.current;
    const end = client.onSignedOut?.(() => { if (life.current === mine) { life.current++; onClose(); } });
    return () => { life.current++; end?.(); for (const c of controllers.current) c.abort(); controllers.current.clear(); };
  }, [client, x.id, x.revision]);
  const [nested, setNested] = useState(false), [impact, setImpact] = useState(null), [attempt, setAttempt] = useState(0);
  const subjects = targets && grant ? targets : [x];
  const groupSelected = !legacy && kind === "group" && selected;
  const requiresPreview = !!groupSelected && (nested || subjects.some(target => target.grants?.some(prior =>
    prior.state === "active" && prior.subject?.kind === "group" && prior.subject.group.objectId === selected.objectId && prior.subject.includeNested)));
  const groupSubject = row => ({ kind: "group", group: { realm: row.realm, objectId: row.objectId }, dn: row.dn, ...(nested ? { includeNested: true } : {}) });
  const impactKey = requiresPreview ? JSON.stringify([subjects.map(target => [target.id, target.revision]), selected, nested, days, attempt]) : "";
  const ready = !requiresPreview || (impact?.key === impactKey && !!impact.byTarget);
  useEffect(() => {
    if (!impactKey) return;
    let current = true;
    const controller = new AbortController();
    let timer;
    (async () => {
      const byTarget = {};
      for (const target of subjects) {
        if (!current) return;
        timer = setTimeout(() => controller.abort(), 10_000);
        const view = await client.previewGroupGrant({ exposureId: target.id, exposureRevision: target.revision, days, subject: groupSubject(selected) }, controller.signal);
        clearTimeout(timer);
        if (!view?.ok || !view.digest || !Array.isArray(view.gained) || !Array.isArray(view.lost)) throw Error();
        byTarget[target.id] = view;
      }
      if (current) setImpact({ key: impactKey, byTarget });
    })().catch(() => { if (current) setImpact({ key: impactKey }); }).finally(() => clearTimeout(timer));
    return () => { current = false; clearTimeout(timer); controller.abort(); };
  }, [client, impactKey]);
  const forTarget = (input, target) => ({ ...input, exposureId: target.id, exposureRevision: target.revision,
    ...(input.subject?.kind === "group" && requiresPreview ? { previewDigest: impact.byTarget[target.id].digest } : {}) });
  const change = () => { setNested(false); setImpact(null); setSelected(null); setError(null); setUnsupported(false); };
  const submit = async event => {
    event?.preventDefault?.(); if (writing.current || !ready || (legacy ? !login.trim() : !selected && !many.length) || client !== hubClient()) return;
    // Pasted chips and a later search pick are one list (Prism, #4652): a person picked while chips exist joins them.
    if (!legacy && many.length) return submitMany();
    writing.current = true; setBusy(true); setError(null); const mine = life.current;
    const subject = legacy ? null : kind === "team" ? { kind: "team", teamId: selected.id } : kind === "group" ? groupSubject(selected)
      : { kind: "person", person: { ...selected.person } };
    const input = { exposureId: x.id, exposureRevision: x.revision, days, ...(legacy ? { login: login.trim() } : { subject, ...(kind === "person" ? { login: selected.login } : {}) }) };
    try {
      if (targets && grant) {
        const results = {}; let failed = false;
        for (const target of targets) {
          if (mine !== life.current || client !== hubClient()) return;
          const out = await grant(forTarget(input, target));
          results[target.id] = out?.ok ? g("saved") : g("saveFailed"); failed ||= !out?.ok;
        }
        if (mine === life.current && client === hubClient()) { setTargetResults(results); onResults?.(results); if (!failed) onClose(); else { setError(g("saveFailed")); if (requiresPreview) setImpact({ key: impactKey }); } }
      } else {
        const out = await act(() => client.grant(forTarget(input, x)), undefined, () => { if (mine === life.current) setError(g("refused")); });
        if (mine === life.current && client === hubClient()) { if (out?.ok) onClose(); else { setError(g("refused")); if (requiresPreview) setImpact({ key: impactKey }); } }
      }
    } catch { if (mine === life.current) setError(g("saveFailed")); }
    finally { if (mine === life.current) { writing.current = false; setBusy(false); } }
  };
  // Every pending subject is allowed: the pasted people and a group, team or person selected afterwards (Prism, #4652).
  const subjectOf = (k, row) => k === "team" ? { subject: { kind: "team", teamId: row.id } }
    : k === "group" ? { subject: groupSubject(row) }
    : { subject: { kind: "person", person: { ...row.person } }, login: row.login };
  const submitMany = async () => {
    writing.current = true; setBusy(true); setError(null); const mine = life.current, left = [];
    const people = many.map(row => ({ k: "person", row }));
    const picked = selected ? [{ k: kind, row: selected, single: true }] : [];
    // Apply the preview before unrelated writes in this form change the grant set it describes.
    const pending = requiresPreview ? [...picked, ...people] : [...people, ...picked];
    let selectedFailed = false;
    try {
      for (const { k, row, single } of pending) {
        const input = { exposureId: x.id, exposureRevision: x.revision, days, ...subjectOf(k, row) };
        let ok = true;
        for (const target of targets && grant ? targets : [null]) {
          if (mine !== life.current || client !== hubClient()) return;
          const out = target ? await grant(forTarget(input, target)) : await client.grant(forTarget(input, x));
          ok &&= !!out?.ok;
        }
        if (!ok) { if (single) selectedFailed = true; else left.push(row); }
      }
      if (mine !== life.current || client !== hubClient()) return;
      onSettled?.();                                 // M-4225: these writes bypass `act`; the page reads the list again
      setMany(left); if (!selectedFailed) setSelected(null);
      const names = [...left.map(row => row.displayName || row.login), ...(selectedFailed ? [selected.name || selected.displayName || selected.cn || selected.login] : [])];
      if (!names.length) onClose(); else { setError(g("notAllowed", names.join("、"))); if (selectedFailed && requiresPreview) setImpact({ key: impactKey }); }
    } catch { if (mine === life.current) setError(g("saveFailed")); }
    finally { if (mine === life.current) { writing.current = false; setBusy(false); } }
  };
  return html`<${Dialog} title=${g("title", x.displayName)} onClose=${onClose} actions=${html`<button type="button" class="btn" onClick=${onClose}>${g("cancel")}</button><button type="button" class="btn btn-primary" disabled=${busy || !ready || (legacy ? !login.trim() : !selected && !many.length)} onClick=${submit}>${g("save")}</button>`}>
    <form class="form hub-grant" data-grant-picker onSubmit=${submit}>
      ${extra || null}
      ${targets?.length > 1 ? html`<ul>${targets.map(target => html`<li>${target.displayName}${targetResults[target.id] ? ` · ${targetResults[target.id]}` : ""}</li>`)}</ul>` : null}
      ${error ? html`<p class="err" role="alert">${error}</p>` : null}
      ${legacy ? html`<label class="field"><span>${g("query")}</span><input data-grant-login autocomplete="off" spellcheck=${false} disabled=${busy} value=${login} onInput=${e => setLogin(e.target.value)} /></label>` : html`<${groupsOffered(client) ? SubjectPicker : MemberSubjectPicker} personLabel=${personLabel} client=${client} search=${search} kind=${kind} onKind=${next => { change(); setKind(next); }} selected=${selected} onClear=${change}
        disabled=${busy} id="hubGrant" label=${g("kind")} onUnsupported=${() => setUnsupported(true)} onPick=${(type, row) => type === "person" && many.length ? setMany(old => old.some(o => pid(o) === pid(row)) ? old : [...old, row]) : setSelected(type === "group" ? { ...row, realm: x.owner?.realm || "" } : row)}
        resolve=${kind === "person" && typeof client.resolveGrantSubjects === "function" ? (entries) => client.resolveGrantSubjects(x.id, x.revision, entries) : undefined}
        onPickMany=${(rows) => { const first = kind === "person" && selected ? [selected] : []; setSelected(null);
          setMany(old => [...old, ...first, ...rows].filter((r, i, all) => all.findIndex(o => pid(o) === pid(r)) === i)); }} already=${(row) => many.some(o => pid(o) === pid(row))} />`}
      ${!legacy && many.length ? html`<ul class="chips hub-grant-many" aria-label=${g("kind")}>${many.map(row => html`<li class="tag" key=${pid(row)}>${personLabel(row)}
        <button type="button" class="chip-btn" disabled=${busy} aria-label=${g("remove", personLabel(row))} onClick=${() => setMany(old => old.filter(o => pid(o) !== pid(row)))}>×</button></li>`)}</ul>
        <p class="note">${g("manyNote")}</p>` : null}
      ${unsupported ? html`<p class="err" role="status">${g("unsupported")}</p>` : null}
      ${groupSelected && typeof client.previewGroupGrant === "function" ? html`<label><input type="checkbox" data-grant-nested checked=${nested} disabled=${busy} onChange=${event => setNested(event.target.checked)} /> ${g("nested")}</label>` : null}
      ${kind === "group" ? html`<p class="note">${g(nested ? "nestedHint" : "groupHint")}</p>` : null}
      ${requiresPreview && impact?.key === impactKey ? impact.byTarget ? subjects.map(target => html`<section key=${target.id}>
        <strong>${g("impact")}${subjects.length > 1 ? " · " + target.displayName : ""}</strong>
        <p class="note">${g("policyHint")}</p>
        ${["gained","lost"].map(field => html`<p>${g(field, impact.byTarget[target.id][field].length)} ${impact.byTarget[target.id][field].map(p => p.name).join("、")}</p>`)}
      </section>`) : html`<p role="status">${g("unavailable")} <button type="button" class="btn" onClick=${() => setAttempt(n => n + 1)}>${g("check")}</button></p>` : null}
      ${kind === "team" ? html`<p class="note">${g("teamHint")}</p>` : null}
      <label class="field"><span>${g("days")}</span><select data-grant-days value=${String(days)} disabled=${busy} onChange=${e => setDays(Number(e.target.value))}>${[1, 7, 30, 90].map(d => html`<option value=${String(d)}>${d === 1 ? g("oneDay") : g("day", d)}</option>`)}</select></label>
      <p class="note">${g("expiry")}</p>
    </form>
  </${Dialog}>`;
}
