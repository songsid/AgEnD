/** U2 slot only. Codes stay in this mounted view; every action uses the current same-origin Hub session. */
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { Dialog } from "/assets/ui-dialog.js";
import { Empty, ErrorState, Skeleton } from "/assets/ui-states.js";
import { hubClient } from "./hub-client.js";
import { register, t } from "/assets/app-i18n.js";
import { he } from "./hub-enrolment-code-strings.js";
// S-296: a code's scope line in its own words (full-width colon in zh-TW, "up to N Fleets per person"). They live with this
// consumer, so a tab that kept the release hub-enrolment-code-strings.js still has them.
register("hubCodeScopeLine", {
  en: { many: "{0}: {1} · up to {2} Fleets per person", one: "{0}: {1} · up to 1 Fleet per person" },
  "zh-TW": { many: "{0}：{1} · 每人最多 {2} 台", one: "{0}：{1} · 每人最多 1 台" },
});
// S-305 (Lumen, S-304 point 11): the create dialog's own lines, with their consumer.
register("hubCodeCreate", {
  en: { maxHint: "How many Fleets in total can connect with this code (1–200).",
    noGroups: "One AD group isn't available: this directory can't list groups (that needs Active Directory over LDAPS)." },
  "zh-TW": { maxHint: "這組碼總共可以連接幾台 Fleet（1–200）。",
    noGroups: "無法選「一個 AD 群組」：這個目錄無法列出群組（需要 Active Directory 並使用 LDAPS）。" },
});
const hc = key => t(`hubCodeCreate.${key}`);
// S-307: ended codes, grouped under their own collapsed heading. An ended code's text is wiped by the Hub (by design), so a
// row says when it was created and when it ended instead (leader: option A).
register("hubCodeEnded", {
  en: { heading: "Ended codes ({0})", created: "Created {0}", ended: "Ended {0}" },
  "zh-TW": { heading: "已結束的加入碼（{0}）", created: "建立於 {0}", ended: "結束於 {0}" },
});
const hx = (key, ...args) => t(`hubCodeEnded.${key}`, ...args);
// When it ended: the Hub's endedAt; an older Hub without it still knows an expired code ended at its expiry.
const endedAt = row => Number.isFinite(row.endedAt) ? row.endedAt : row.state === "expired" && Number.isFinite(row.expiresAt) ? row.expiresAt : null;
import { jf } from "./hub-joincode-flow-strings.js";
import { dateTimeText } from "/assets/clock-text.js";
import { AdGroupsNote } from "./hub-ad-groups-note.js";
export const enrolmentCodeV1 = true;
// S-294: this copy takes `groupScope` (no AD-group scope unless true). A tab's older copy does not: a caller that must not
// offer the group (a join.manage holder) mounts the slot only with this flag.
export const enrolmentScopeGateV1 = true;
const time = value => dateTimeText(value);
const supported = client => client?.enrolmentCodeV1 === true && ["enrolmentCodes", "createEnrolmentCode", "revokeEnrolmentCode"].every(key => typeof client[key] === "function");
const integer = (value, max) => Number.isSafeInteger(Number(value)) && Number(value) >= 1 && Number(value) <= max;
const errorText = (result, fallback) => result?.code === "backpressure" && result.reason === "live-code-limit" ? jf("liveLimit")
  : result?.code === "backpressure" && result.reason === "hourly-code-limit" ? jf("hourlyLimit")
  : he(result?.code === "backpressure" ? "limited" : result?.status === 403 ? "denied" : fallback);

function CreateCode({ client, busy, enabled, onCreate, onClose, groupScope = true }) {
  const [expires, setExpires] = useState("today"), [max, setMax] = useState("30"), [perPerson, setPerPerson] = useState("1");
  const [scope, setScope] = useState("directory"), [group, setGroup] = useState(null), [dn, setDn] = useState("");
  const [picker, setPicker] = useState(null), [resolving, setResolving] = useState(false), [error, setError] = useState(null);
  // S-305: a directory that cannot list groups (the allowed list's own answer) gets the group option disabled, with the reason.
  // Prism #4826: a late answer never widens a draft. A group draft stays blocked until the administrator picks Directory.
  const [noGroups, setNoGroups] = useState(false);
  useEffect(() => { let on = true; if (groupScope && typeof client.groupPolicy === "function")
    Promise.resolve().then(() => client.groupPolicy()).then(r => { if (on && r?.ok && r.supported === false) setNoGroups(true); }, () => {});
    return () => { on = false; }; }, [client, groupScope]);
  const live = useRef(true), epoch = useRef(0), reading = useRef(false), allowed = useRef(enabled);
  allowed.current = enabled;
  useEffect(() => {
    live.current = true;
    // An older U2 has no search module. The existing exact-DN resolver remains a safe fallback.
    void import("./hub-group-search.js").then(m => { if (live.current && m.groupSearchV1 === true && m.groupSearchIdV1 === true && typeof m.GroupSearch === "function") setPicker({ component: m.GroupSearch }); }, () => {});
    return () => { live.current = false; epoch.current++; };
  }, []);
  const resolve = async hit => {
    if (reading.current || busy || !allowed.current || typeof client.resolveGroup !== "function") return;
    const name = typeof hit?.dn === "string" ? hit.dn : dn.trim(); if (!name) return;
    reading.current = true; const mine = ++epoch.current; setResolving(true); setError(null); setGroup(null);
    let r; try { r = await client.resolveGroup(name); } catch { r = { ok: false }; }
    if (!live.current || mine !== epoch.current) return;
    reading.current = false; setResolving(false);
    if (!allowed.current || !r.ok || typeof r.realm !== "string" || typeof r.objectId !== "string" || typeof r.dn !== "string"
      || hit?.objectId && hit.objectId.toLowerCase() !== r.objectId.toLowerCase()) { setError(he("scopeFailed")); return; }
    setGroup({ kind: "group", realm: r.realm, objectId: r.objectId, dn: r.dn });
  };
  const chooseScope = value => { epoch.current++; reading.current = false; setResolving(false); setScope(value); setGroup(null); setError(null); };
  const valid = enabled && !busy && !resolving && integer(max, 200) && integer(perPerson, 8) && (scope === "directory" || group && !noGroups);
  const submit = event => { event.preventDefault(); if (!valid) return;
    onCreate({ expires, maxUses: Number(max), perPersonFleets: Number(perPerson), scope: scope === "directory" ? { kind: "directory" } : group });
  };
  return html`<${Dialog} title=${he("create")} onClose=${onClose} busy=${busy} actions=${html`
    <button type="button" class="btn" disabled=${busy} onClick=${onClose}>${he("cancel")}</button>
    <button type="submit" form="hubEnrolmentCreate" class="btn btn-primary" disabled=${!valid}>${he("create")}</button>`}>
    <form id="hubEnrolmentCreate" class="form" onSubmit=${submit}>
      <p class="note">${he("lead")}</p>
      <label class="field" for="hubCodeExpires"><span>${he("expires")}</span><select id="hubCodeExpires" disabled=${busy} value=${expires} onChange=${e => setExpires(e.target.value)}>
        <option value="1h">${he("hour")}</option><option value="today">${he("today")}</option><option value="7d">${he("week")}</option></select></label>
      <label class="field" for="hubCodeMax"><span>${he("max")}</span><input id="hubCodeMax" type="number" inputmode="numeric" min="1" max="200" step="1" required value=${max} disabled=${busy} onInput=${e => setMax(e.target.value)} aria-describedby="hubCodeMaxHint" /><small class="note" id="hubCodeMaxHint">${hc("maxHint")}</small></label>
      ${/* S-294: an AD-group scope picks the group through the allowed list's search and resolve (the Hub administrator's);
          without it the code is for the whole directory, and the dialog does not offer the group. */ ""}
      ${groupScope ? html`<label class="field" for="hubCodeScope"><span>${he("scope")}</span><select id="hubCodeScope" value=${scope} disabled=${busy || resolving} onChange=${e => chooseScope(e.target.value)}>
        <option value="directory">${he("directory")}</option><option value="group" disabled=${noGroups}>${he("group")}</option></select></label>
        ${noGroups ? html`<p class="note" data-code-no-groups>${hc("noGroups")}</p>` : null}` : null}
      ${scope === "group" ? html`<${AdGroupsNote} />` : null}
      ${scope === "group" ? group ? html`<p class="note hub-fp-full">${he("resolved", group.dn)}</p><div class="n-actions"><button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => setGroup(null)}>${he("remove")}</button></div>`
        : html`${picker ? html`<${picker.component} id="hubEnrolmentScopeSearch" client=${client} disabled=${busy || resolving || !enabled} label=${he("groupLabel")} onPick=${resolve} onUnsupported=${() => setPicker(null)} dnRoute />
          <div class="n-actions"><button type="button" class="btn btn-sm" disabled=${busy || resolving || !enabled} onClick=${() => setPicker(null)}>${he("useDn")}</button></div>`
          : html`<label class="field" for="hubCodeGroupDn"><span>${he("dn")}</span><input id="hubCodeGroupDn" maxLength="4096" value=${dn} disabled=${busy || resolving} onInput=${e => setDn(e.target.value)} /></label>
            <div class="n-actions"><button type="button" class="btn btn-sm" disabled=${busy || resolving || !dn.trim() || !enabled} onClick=${() => resolve(null)}>${he("resolve")}</button></div>`}
          <p class="note" role="status">${he("choose")}</p>` : null}
      <details><summary>${he("more")}</summary><label class="field" for="hubCodePerPerson"><span>${he("perPerson")}</span><input id="hubCodePerPerson" type="number" inputmode="numeric" min="1" max="8" step="1" required value=${perPerson} disabled=${busy} onInput=${e => setPerPerson(e.target.value)} /></label></details>
      ${error ? html`<${ErrorState} message=${error} />` : null}
    </form>
  </${Dialog}>`;
}

export function HubEnrolmentCode({ client = hubClient(), enabled = false, host = "", onChanged = () => {}, groupScope = true }) {
  const root = useRef(null), live = useRef(false), epoch = useRef(0), writing = useRef(false), reading = useRef(null), refresh = useRef(null), owner = useRef(client);
  owner.current = client;
  const [data, setData] = useState(null), [loading, setLoading] = useState(true), [error, setError] = useState(null);
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [copied, setCopied] = useState(null), [capacity, setCapacity] = useState(null), [notice, setNotice] = useState(null);
  const [ending, setEnding] = useState(null), [success, setSuccess] = useState(null);
  const usable = supported(client), current = mine => live.current && owner.current === client && epoch.current === mine;
  const read = async () => {
    if (!live.current || writing.current || reading.current) return;
    const mine = epoch.current, ticket = {}; reading.current = ticket;
    let r; try { r = await client.enrolmentCodes(); } catch { r = { ok: false }; }
    if (reading.current === ticket) reading.current = null;
    if (!current(mine) || writing.current) return;
    setLoading(false);
    if (r.ok && Array.isArray(r.codes)) { setData({ client, codes: r.codes }); setError(null); return true; }
    else { if (r.code !== "backpressure" && r.timedOut !== true) setData(null); setError(errorText(r, "loadFailed")); }
  };
  refresh.current = read;
  useEffect(() => {
    live.current = usable; epoch.current++; writing.current = false; reading.current = null;
    setData(null); setError(null); setNotice(null); setSuccess(null); setEnding(null); setLoading(true); setOpen(false); setBusy(false); setCapacity(null); setCopied(null);
    if (!usable) return undefined;
    let timer = null, visible = true, polling = false;
    const tick = async () => {
      if (polling) return;
      clearTimeout(timer);
      if (!live.current) return;
      polling = true;
      if (visible && document.visibilityState !== "hidden") await refresh.current();
      polling = false;
      if (live.current) timer = setTimeout(tick, 5000);
    };
    const observer = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
      visible = entries.some(entry => entry.isIntersecting); if (visible) void tick();
    }) : null;
    if (root.current) observer?.observe(root.current);
    const visibility = () => { if (document.visibilityState !== "hidden") void tick(); };
    document.addEventListener("visibilitychange", visibility);
    const off = client.onSignedOut?.(() => { live.current = false; epoch.current++; clearTimeout(timer); setData(null); setOpen(false); setEnding(null); setSuccess(null); setLoading(false); setBusy(false); setError(he("denied")); });
    void tick();
    return () => { live.current = false; epoch.current++; clearTimeout(timer); observer?.disconnect(); document.removeEventListener("visibilitychange", visibility); off?.(); };
  }, [client, usable]);
  const mutate = async (kind, input) => {
    if (!live.current || owner.current !== client || writing.current || kind === "create" && !enabled) return;
    writing.current = true; reading.current = null; const mine = ++epoch.current; setBusy(true); setError(null); setNotice(null); setSuccess(null); setCopied(null);
    let r; try { r = await (kind === "create" ? client.createEnrolmentCode(input) : client.revokeEnrolmentCode(input)); } catch { r = { ok: false }; }
    if (!current(mine)) return;
    writing.current = false; setBusy(false); setOpen(false); setEnding(null);
    if (r.ok) {
      setOpen(false); if (kind === "create" && Number.isInteger(r.freeFleetRows) && input.maxUses > r.freeFleetRows) setCapacity({ free: r.freeFleetRows, max: input.maxUses });
      if (kind === "revoke") setSuccess(he("ended"));
      try { onChanged(); } catch { /* U2 owns its projection refresh. */ }
    } else setNotice(errorText(r, kind === "create" ? "createFailed" : "endFailed"));
    // Never repeat an uncertain write automatically. Inspect the authoritative list instead.
    await read();
  };
  const copy = async row => {
    const mine = epoch.current;
    try { await navigator.clipboard.writeText(`${he("handoff", host)}\n${row.code}`); if (current(mine)) setCopied(row.id); }
    catch { if (current(mine)) setCopied("failed"); }
  };
  if (!usable) return null;
  const rows = data?.client === client ? data.codes : [];
  const liveRows = rows.filter(row => row.state === "live"), ended = rows.filter(row => row.state !== "live");
  const codeRow = row => { const isLive = row.state === "live", end = isLive ? null : endedAt(row);
    return html`<section key=${row.id} data-enrolment-code=${row.id} data-code-state=${row.state}>
      <p><span class="tag">${he(["live", "expired", "exhausted", "revoked"].includes(row.state) ? row.state : "expired")}</span> <span>${he("used", row.uses, row.maxUses)}</span></p>
      ${isLive && row.code ? html`<code class="hub-fp-groups">${row.code}</code><p class="note">${he("handoff", host)}</p>` : null}
      <p class="note">${t(row.perPersonFleets === 1 ? "hubCodeScopeLine.one" : "hubCodeScopeLine.many", he("scope"), row.scope?.kind === "group" ? row.scope.dn : he("directory"), row.perPersonFleets)}</p>
      ${isLive ? html`<p class="note">${he("until", time(row.expiresAt))}${row.inFlight ? html` · ${he("pending", row.inFlight)}` : null}</p>`
        : html`<p class="note" data-code-times>${[Number.isFinite(row.createdAt) ? hx("created", time(row.createdAt)) : null, end !== null ? hx("ended", time(end)) : null].filter(Boolean).join(" · ")}</p>`}
      ${isLive && row.code ? html`<div class="n-actions"><button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => copy(row)}>${he(copied === row.id ? "copied" : "copy")}</button>
        <button type="button" class="btn btn-sm btn-danger" disabled=${busy || !!endingRow} onClick=${() => setEnding({ client, id: row.id })}>${he("end")}</button></div>` : null}
      ${row.recent?.length ? html`<details><summary>${he("recent")}</summary><ul>${row.recent.slice(0, 50).map((use, index) => html`<li key=${index}>${use.label} · ${use.owner?.name || use.owner?.login || ""} · ${time(use.at)}</li>`)}</ul></details>` : null}
    </section>`; };
  const endingRow = ending?.client === client ? rows.find(row => row.id === ending.id && row.state === "live") : null;
  const joining = endingRow && Number.isSafeInteger(endingRow.inFlight) && endingRow.inFlight >= 0 ? endingRow.inFlight : 0;
  const names = Array.isArray(endingRow?.inFlightLabels) ? endingRow.inFlightLabels.filter(name => typeof name === "string").slice(0, 3) : [];
  return html`<div ref=${root} data-enrolment-codes="v1">
    <div class="n-actions"><button type="button" class="btn btn-primary" disabled=${!enabled || busy || open || !!endingRow || loading || !!error || !!notice} onClick=${() => setOpen(true)}>${he("create")}</button></div>
    ${error ? html`<${ErrorState} message=${error} onRetry=${read} />` : null}
    ${notice ? html`<${ErrorState} message=${notice} onRetry=${async () => { if (await read()) setNotice(null); }} />` : null}
    ${success ? html`<p class="note" role="status">${success}</p>` : null}
    ${capacity ? html`<p class="note" role="status">${he("capacity", capacity.free, capacity.max)}</p>` : null}
    ${loading ? html`<${Skeleton} variant="rows" lines=${2} />` : !rows.length && !error ? html`<${Empty} title=${he("empty")} hint=${he("emptyHint")} />` : null}
    ${liveRows.length ? html`<div class="hub-code-rows">${liveRows.map(codeRow)}</div>` : null}
    ${ended.length ? html`<details class="hub-codes-ended" data-ended-codes=${ended.length}><summary>${hx("heading", ended.length)}</summary>
      <div class="hub-code-rows">${ended.map(codeRow)}</div></details>` : null}
    ${copied === "failed" ? html`<p class="note" role="status">${he("copyFailed")}</p>` : null}
    ${open ? html`<${CreateCode} client=${client} busy=${busy} enabled=${enabled} groupScope=${groupScope} onCreate=${input => mutate("create", input)} onClose=${() => { if (!writing.current) setOpen(false); }} />` : null}
    ${endingRow ? html`<${Dialog} title=${jf("endTitle")} busy=${busy} onClose=${() => { if (!writing.current) setEnding(null); }} actions=${html`
      <button type="button" class="btn" disabled=${busy} onClick=${() => setEnding(null)}>${he("cancel")}</button>
      <button type="button" class="btn btn-danger" disabled=${busy} onClick=${() => mutate("revoke", endingRow.id)}>${he("end")}</button>`}>
      <p><code>${endingRow.code}</code></p><p>${jf("endConfirm")}</p><p>${jf("endPending", joining)}</p>
      ${names.length ? html`<p class="note">${jf("endNames")}</p><ul>${names.map((name, index) => html`<li key=${index} class="hub-exposure-name">${name}</li>`)}</ul>
        ${joining > names.length ? html`<p class="note">${jf("endOthers", joining - names.length)}</p>` : null}` : null}
      <p>${jf("endUnchanged")}</p>
    </${Dialog}>` : null}
  </div>`;
}
