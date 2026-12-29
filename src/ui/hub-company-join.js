import { register, t } from "/assets/app-i18n.js";
import { dateTimeText } from "/assets/clock-text.js";
/** Hub-only join page and Administration contents; the shell remains panel-hub's. */
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { Skeleton, ErrorState } from "/assets/ui-states.js";
import { hubClient } from "./hub-client.js";
import { hj, joinError } from "./hub-company-join-strings.js";
import { useJoinApproval } from "./hub-join-approval.js";
import { queueMessage } from "./hub-joincode-flow-strings.js";
import { he } from "./hub-enrolment-code-strings.js";
import * as entryWords from "./hub-company-join-strings.js";
// S-294: a tab may keep an older join-steps copy (hub-welcome.js loads it too). That copy ignores `admitted` and `groupScope`,
// so it is mounted only for the Hub administrator; anyone else gets this module's own card (no join codes until a reload).
import * as joinSteps from "./hub-join-steps.js";
const { HubJoinCard } = joinSteps, stepsGateRoles = joinSteps.joinAdmissionV1 === true;
// M-2921 (spec 1.1): the Hub tab's own words for closing itself and for E13 (its own namespace: a cached older
// company-join dictionary must not leave a key showing).
register("hubJoinOne", {
  en: { closing: "Connected. You can close this tab.", redeemUntil: "Keep AgEnD running. Your Fleet has until {0} to finish connecting.",
    offerPending: "Another connection is still in progress for you, such as a pairing code from your administrator. Finish it, or wait for it to end by itself within 10 minutes, then try again. You can also stop a pairing code in My agents.",
    inviteeDenied: "Your organization account may not connect this Fleet. If you used an invitation, it may have expired (it works for 10 minutes). Ask your Hub administrator." },
  "zh-TW": { closing: "已連接。可以關閉這個分頁。", redeemUntil: "請讓 AgEnD 保持執行。Fleet 必須在 {0} 前完成連接。", offerPending: "你有另一個連接還沒完成，例如管理員給你的配對碼。請先完成它，或等它在 10 分鐘內自動結束，然後再試一次。你也可以在「我的 Agent」停止配對碼。",
    inviteeDenied: "你的組織帳號沒有連接這個 Fleet 的權限。如果你用的是邀請，邀請可能已過期（10 分鐘內有效）。請找 Hub 管理員。" },
});
const hj1 = (key, ...args) => t(`hubJoinOne.${key}`, ...args);
// S-294: the 「讓成員加入」 card's refusal, in its own namespace with its consumer (a tab can keep an older company-join
// dictionary from a join flow it loaded first; that one has no such key).
register("hubJoinManage", {
  en: { denied: "Changing how members connect Fleets needs a Hub administrator or a role with “Manage joining”.", reload: "Reload this page to create join codes." },
  "zh-TW": { denied: "變更成員連接 Fleet 的方式需要 Hub 管理員，或有「管理加入方式」權限的角色。", reload: "重新整理這個頁面後才能建立加入碼。" },
});
const manageDenied = () => t("hubJoinManage.denied");
export const approveError = result => {
  const code = typeof result === "string" ? result : result?.code;
  if (code === "denied" && result?.reason === "code-scope") return he("scopeDenied");
  if (code === "denied" && result?.reason === "code-ended") return he("codeEnded");
  // M-5222: the Hub answers an expired invitation as any other refusal; the person who used one is told it may be that.
  return code === "offer-pending" ? hj1("offerPending") : code === "denied" ? hj1("inviteeDenied") : joinError(code);
};
export function joinRequest() {
  try { const id = new URLSearchParams(location.search).get("join"); return /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id || "") ? id : null; }
  catch { return null; }
}
export function companyInfoRequest() { try { return new URLSearchParams(location.search).get("joinInfo") === "1"; } catch { return false; } }
export function CompanyJoinInfoPage() {
  const [fleet, setFleet] = useState(""), [copied, setCopied] = useState(false), [error, setError] = useState(null);
  let link = "", target = null, separateHosts = false;
  try {
    const fragment = location.hash;
    if (fragment.length <= 8192 && /^#(?:hub|invite)=[A-Za-z0-9_-]+$/.test(fragment)) link = location.origin + "/join-info" + fragment;
    if (fleet) {
      const u = new URL(fleet);
      if (u.origin === fleet && (u.protocol === "https:" || u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))) {
        // Browser cookies are hostname-scoped, not port-scoped. Refuse before offering navigation.
        separateHosts = u.hostname === new URL(location.origin).hostname;
        if (!separateHosts) target = u.origin + "/settings/hub#join=" + encodeURIComponent(link);
      }
    }
  } catch { /* Invalid addresses remain an inactive navigation link. */ }
  return html`<div class="col hub-owner"><div class="s-section-layout"><section class="card hub-company-join"><h3>${hj("companyLink")}</h3>
    <p class="note">${hj("linkLead")}</p>
    ${link ? html`<label class="field"><span>${hj("companyLink")}</span><textarea rows="4" readonly value=${link} /></label><div class="field-row"><button class="btn btn-sm" type="button" onClick=${async () => { try { await navigator.clipboard.writeText(link); setCopied(true); } catch { setError(hj("copyFailed")); } }}>${hj(copied ? "copied" : "copy")}</button></div>
      <label class="field"><span>${hj("fleetAddress")}</span><input value=${fleet} type="url" onInput=${e => setFleet(e.target.value.trim())} /></label>
      ${separateHosts ? html`<${ErrorState} message=${hj("separateHosts")} />` : null}
      ${target ? html`<a class="btn btn-primary" href=${target} target="_blank" rel="noopener noreferrer">${hj("openFleet")}</a>` : null}` : html`<${ErrorState} message=${hj("invalidLink")} />`}
    ${error ? html`<p class="err" role="alert">${error}</p>` : null}
  </section></div></div>`;
}
async function call(path, method = "GET", body, csrf, signal) {
  try {
    const res = await fetch(path, { method, credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json",
      ...(body ? { "Content-Type": "application/json" } : {}), ...(csrf ? { "X-AgEnD-Hub-CSRF": csrf } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), ...(signal ? { signal } : {}) });
    const json = await res.json(); return { ...json, ok: res.ok };
  } catch { return { ok: false, code: "unavailable" }; }
}
export const approveCompanyJoin = (requestId, csrf, signal) => call("/hub/v1/join/approve", "POST", { requestId }, csrf, signal);
export function useCompanyJoinContext() {
  const requestId = joinRequest(), [saved, set] = useState({ requestId, view: requestId ? undefined : null }), [attempt, retry] = useState(0);
  useEffect(() => {
    if (!requestId) { set({ requestId, view: null }); return; }
    let current = true, timer;
    const read = async () => {
      const r = await call("/hub/v1/join/browser?request=" + encodeURIComponent(requestId));
      if (!current || joinRequest() !== requestId) return; set({ requestId, view: r });
      if (r.ok && Date.now() < r.outerDeadline && (["pending", "identity-approved", "issued"].includes(r.state) || r.state === "acknowledged" && !r.connected)) timer = setTimeout(read, 1500);
    };
    read(); return () => { current = false; clearTimeout(timer); };
  }, [requestId, attempt]);
  return { requestId, view: saved.requestId === requestId ? saved.view : undefined, retry: () => retry(n => n + 1) };
}
export function CompanyJoinLead({ context }) {
  return html`<p class="hub-signin-lead">${context?.label ? hj("request", context.label) : hj("lead")}</p>
    ${context?.fleetOrigin ? html`<p class="note">${hj("origin")}: <span class="hub-origin"><code>${context.fleetOrigin}</code></span></p>` : null}`;
}
export function HubCompanyJoinPage({ session }) {
  const { requestId, view, retry } = useCompanyJoinContext(), [error, setError] = useState(() => session.companyJoinFailure?.requestId === joinRequest() ? approveError(session.companyJoinFailure) : null), [busy, setBusy] = useState(false), gen = useRef(0);
  const [failure, setFailure] = useState(() => session.companyJoinFailure?.requestId === joinRequest() ? session.companyJoinFailure : null);
  const approval = useJoinApproval({ requestId, deadline: view?.outerDeadline, sessionKey: session.csrf, approve: approveCompanyJoin, current: () => joinRequest() === requestId });
  useEffect(() => { setBusy(false); setError(session.companyJoinFailure?.requestId === requestId ? approveError(session.companyJoinFailure) : null); setFailure(session.companyJoinFailure?.requestId === requestId ? session.companyJoinFailure : null);
    return () => { gen.current++; }; }, [requestId, session.csrf]);
  const connect = async () => {
    if (busy || !view?.ok || view.state !== "pending") return;
    const token = ++gen.current; setBusy(true); setError(null); setFailure(null);
    const r = await approval.run(session.csrf);
    if (gen.current !== token || r.code === "retired") return;
    setBusy(false); if (!r.ok) { setError(approveError(r)); setFailure(r); } retry();
  };
  const terminal = view?.ok && !["pending", "identity-approved", "issued"].includes(view.state);
  const codeFailure = failure?.code === "denied" && ["code-scope", "code-ended"].includes(failure.reason);
  // Connected: say so, close this tab; a tab the browser keeps open (one it did not open by script) offers the way back after 300 ms.
  const done = view?.ok && view.state === "acknowledged" && view.connected === true, [stayed, setStayed] = useState(false);
  useEffect(() => {
    if (!done) return;
    try { globalThis.close?.(); } catch { /* the browser decides */ }
    const timer = setTimeout(() => setStayed(true), 300);
    return () => clearTimeout(timer);
  }, [done]);
  if (done) return html`<div class="col hub-owner"><div class="s-section-layout"><section class="card hub-company-join hub-join-closing">
    <p role="status">${hj1("closing")}</p>
    ${stayed && view.returnPath ? html`<div class="field-row"><a class="btn btn-sm" href=${view.returnPath} rel="noreferrer">${hj("return")}</a></div>` : null}
  </section></div></div>`;
  return html`<div class="col hub-owner"><div class="s-section-layout"><section class="card hub-company-join">
    ${view === undefined ? html`<${Skeleton} variant="form" lines=${3} label=${hj("loading")} />` : null}
    ${view?.ok ? html`<${CompanyJoinLead} context=${view} />
      ${view.state === "pending" ? !error ? html`<div class="field-row"><button class="btn btn-primary" type="button" disabled=${busy} onClick=${connect}>${hj("connectAs", session.displayName || session.login)}</button></div>` : null : terminal && !view.issued && codeFailure && error ? null : html`<p role="status">${view.state === "acknowledged" ? hj(view.connected ? "done" : "offline") : terminal ? joinError(view.reason || view.state) : hj("approved")}</p>`}
      ${view.state === "identity-approved" && Number.isFinite(view.redeemDeadline) ? html`<p class="note">${hj1("redeemUntil", dateTimeText(view.redeemDeadline))}</p>` : null}
      ${view.issued && terminal && view.state !== "acknowledged" ? html`<p class="note">${hj("issued")}</p>` : null}
      ${view.returnPath ? html`<div class="field-row"><a class="btn btn-sm" href=${view.returnPath} rel="noreferrer">${hj("return")}</a></div>` : null}` : view ? html`<${ErrorState} message=${joinError(view.code)} onRetry=${retry} />` : null}
    ${approval.queued ? html`<p class="note" role="status">${queueMessage(approval.retryAttempt)}</p>` : null}
    ${error ? html`<${ErrorState} message=${error} onRetry=${failure?.code === "backpressure" ? connect : () => { if (!codeFailure) setError(null); retry(); }} />` : null}
  </section></div></div>`;
}
register("companyJoin", {
  en: { "guide.title": "How members connect", "guide.one": "Copy the member connection link here.", "guide.two": "In their Fleet’s Settings → Hub, paste the link and choose {0}.", "guide.three": "Sign in on the Hub and choose Sign in and connect Fleet. Allowed groups need no further approval." },
  "zh-TW": { "guide.title": "成員如何連接", "guide.one": "在這裡複製含金鑰指紋的連結。", "guide.two": "在自己的 Fleet「設定 → Hub」貼上連結，按「{0}」。", "guide.three": "在 Hub 登入並按「登入並連接 Fleet」。允許的群組不需要另外核准。" },
});
const guide = (key, ...args) => t(`companyJoin.guide.${key}`, ...args);
export const companyJoinAdminEntryV1 = entryWords.companyAdminStringsV1 === true;
/**
 * S-294: who may use the 「讓成員加入」 card — exactly whom the Hub's own routes take (join/service.ts codeAdmin and the
 * company-join GET: `join.manage`, which a Hub administrator holds too). The session says so: `admin` (hub.admin) and, with
 * roles, `management` (the caller's management permissions). The server still decides every read and write.
 */
export const canManageJoining = (session) => session?.ok === true
  && (session.admin === true || (Array.isArray(session.management) && session.management.includes("join.manage")));
/** S-294: the join manager's join codes beside an older join-steps copy — directory-wide only, so mounted only from a
 * hub-enrolment-code copy that honours `groupScope` (enrolmentScopeGateV1); an older copy leaves the reload note. */
const CODE_MODULE = "./hub-enrolment-code.js";
export function DirectoryCodes({ features = [], enabled = false, webOrigin = "", onChanged, load = () => import(/* @vite-ignore */ CODE_MODULE) } = {}) {
  const offered = Array.isArray(features) && features.includes("enrolment-code-v1"), [Code, setCode] = useState(null), [stale, setStale] = useState(false);
  useEffect(() => {
    let live = true;
    if (offered) Promise.resolve().then(load).then(m => { if (!live) return;
      if (m && m.enrolmentCodeV1 === true && m.enrolmentScopeGateV1 === true && typeof m.HubEnrolmentCode === "function") setCode(() => m.HubEnrolmentCode); else setStale(true); }, () => { if (live) setStale(true); });
    return () => { live = false; };
  }, [offered]);
  if (!offered) return null;
  if (stale) return html`<p class="note" data-join-reload>${t("hubJoinManage.reload")}</p>`;
  return Code ? html`<div id="hubEnrolmentCodeSlot"><${Code} client=${hubClient()} enabled=${enabled} host=${joinSteps.displayHost(webOrigin || location.origin)} onChanged=${onChanged} groupScope=${false} /></div>` : null;
}
export function CompanyJoinAdminCard({ entry = false, groups = false } = {}) {
  const [view, setView] = useState(null), [error, setError] = useState(null), [busy, setBusy] = useState(false), [copied, setCopied] = useState(false);
  const live = useRef(true), csrf = useRef(null), readEpoch = useRef(0);
  const [inviteLogin, setInviteLogin] = useState(""), [invitation, setInvitation] = useState(null);
  const [invitationCopied, setInvitationCopied] = useState(false), [features, setFeatures] = useState([]);
  // The allowed list (step 2's editor) is the Hub administrator's (hub.admin): a join.manage holder only is told so, and its
  // page never asks for the list (roles/allowed-list-control.ts: every read is hub.admin's).
  const [listOwner, setListOwner] = useState(null);   // null: not known yet (the session is still being read)
  // Admitted (canManageJoining): only then does the card read anything of the Hub's (its join codes included).
  const [admitted, setAdmitted] = useState(null);
  const read = async () => {
    const mine = ++readEpoch.current, client = hubClient();
    const current = () => live.current && mine === readEpoch.current && hubClient() === client;
    const session = await client.session();
    if (!current()) return;
    if (!canManageJoining(session)) { setListOwner(false); setAdmitted(false); setError(manageDenied()); return; }
    csrf.current = session.csrf; setFeatures(Array.isArray(session.features) ? session.features : []); setListOwner(session.admin === true); setAdmitted(true);
    // A retained client lacks the queued read; keep its existing route as the compatibility fallback.
    const r = await (typeof client.companyJoinSettings === "function" ? client.companyJoinSettings() : call("/hub/v1/admin/company-join")); if (!current()) return;
    if (r.ok) { setView(r); setError(null); } else setError(r.code === "denied" ? manageDenied() : joinError(r.code));
  };
  useEffect(() => {
    live.current = true;
    const off = hubClient().onSignedOut?.(() => { live.current = false; readEpoch.current++; setView(null); setFeatures([]); setListOwner(null); setAdmitted(false); setError(hj("denied")); });
    read(); return () => { live.current = false; readEpoch.current++; off?.(); };
  }, []);
  const change = async enabled => {
    if (!live.current || busy || !view) return; readEpoch.current++; setBusy(true); setError(null);
    const r = await call("/hub/v1/admin/company-join", "PUT", { enabled, expectedRevision: view.revision }, csrf.current);
    if (!live.current) return;
    setBusy(false); if (r.ok) setView(r); else setError(r.code === "denied" ? manageDenied() : joinError(r.code));
  };
  const makeInvitation = async e => {
    e.preventDefault(); if (!live.current || busy || !inviteLogin.trim()) return; setBusy(true); setError(null);
    const r = await call("/hub/v1/admin/company-join/invitations", "POST", { login: inviteLogin.trim() }, csrf.current);
    if (!live.current) return; setBusy(false);
    if (r.ok) { setInvitation(r.url); setInvitationCopied(false); } else setError(joinError(r.code === "not-found" ? "denied" : r.code));
  };
  // Hub UX U2 (spec 1.2): the 「讓同仁加入」 card — three steps; individual invitations stay, folded, under it.
  if (entry && (stepsGateRoles || (admitted === true && listOwner === true))) return html`<${HubJoinCard} view=${view} busy=${busy} error=${error} onToggle=${change} onRetry=${read} groups=${groups && listOwner === true} listElsewhere=${!groups ? false : listOwner === null ? "pending" : !listOwner} admitted=${admitted} groupScope=${listOwner === true} features=${features}>
    ${view?.enabled ? html`<details class="s-ui-disclosure hub-admin-individual"><summary>${hj("inviteTitle")}</summary><div class="s-disclosure-body"><p class="note">${hj("inviteLead")} ${hj("inviteScope")}</p>
      <form class="form" onSubmit=${makeInvitation}><label class="field"><span>${hj("inviteLogin")}</span><input autocomplete="off" value=${inviteLogin} onInput=${e => setInviteLogin(e.target.value)} /></label>
        <div class="field-row"><button class="btn btn-sm" type="submit" disabled=${busy || !!error || !inviteLogin.trim()}>${hj("inviteCreate")}</button></div></form>
      ${invitation ? html`<label class="field"><span>${hj("inviteTitle")}</span><textarea rows="4" readonly value=${invitation} /></label>
        <button type="button" class="btn btn-sm" onClick=${async () => { try { await navigator.clipboard.writeText(invitation); if (live.current) setInvitationCopied(true); } catch { if (live.current) setError(hj("copyFailed")); } }}>${hj(invitationCopied ? "copied" : "inviteCopy")}</button>` : null}</div></details>` : null}
  </${HubJoinCard}>`;
  return html`<section class="card hub-company-join"><h3>${hj("adminTitle")}</h3><p class="note">${hj("adminLead")}</p>
    ${!view && !error ? html`<${Skeleton} variant="form" lines=${3} />` : null}
    ${error ? html`<${ErrorState} message=${error} onRetry=${read} />` : null}
    ${view ? html`<label class="check"><input type="checkbox" role="switch" class="s-ui-toggle" checked=${view.enabled} disabled=${busy} onChange=${e => change(e.target.checked)} /><span>${hj("enabled")}</span></label>
      ${view.companyLink ? html`<label class="field"><span>${hj("companyLink")}</span><textarea rows="4" readonly value=${view.companyLink} /></label>
        <div class="field-row"><button class="btn btn-sm" type="button" onClick=${async () => { try { await navigator.clipboard.writeText(view.companyLink); if (live.current) setCopied(true); } catch { if (live.current) setError(hj("copyFailed")); } }}>${hj(copied ? "copied" : "copy")}</button></div>` : null}` : null}
    ${view?.enabled ? html`<details><summary>${hj("inviteTitle")}</summary><p class="note">${hj("inviteLead")}</p>
      <form class="form" onSubmit=${makeInvitation}><label class="field"><span>${hj("inviteLogin")}</span><input value=${inviteLogin} autocomplete="off" onInput=${e => setInviteLogin(e.target.value)} /></label>
        <div class="field-row"><button class="btn btn-sm" type="submit" disabled=${busy || !inviteLogin.trim()}>${hj("inviteCreate")}</button></div></form>
      ${invitation ? html`<label class="field"><span>${hj("inviteTitle")}</span><textarea rows="4" readonly value=${invitation} /></label>
        <button type="button" class="btn btn-sm" onClick=${async () => { try { await navigator.clipboard.writeText(invitation); if (live.current) setCopied(true); } catch { if (live.current) setError(hj("copyFailed")); } }}>${hj(copied ? "copied" : "inviteCopy")}</button>` : null}
    </details>` : null}
    ${entry && admitted === true && view ? html`<${DirectoryCodes} features=${features} enabled=${view.enabled === true} webOrigin=${view.webOrigin} onChanged=${read} />` : null}
  </section>`;
}

/** M-4849 W2-9: join-aware sign-in page, loaded lazily by panel-hub.js only when ?join=<uuid> is present. */
export function HubJoinSignIn({ onSignedIn, browserRefusal, browserLine, addressRefusalText, rememberLogin, linkHubSigninCss, closeDrawer, hw }) {
  const company = useCompanyJoinContext();
  const generation = useRef(0);
  const approval = useJoinApproval({ requestId: company.requestId, deadline: company.view?.outerDeadline, approve: approveCompanyJoin, current: () => joinRequest() === company.requestId });
  useEffect(() => {
    linkHubSigninCss();
    closeDrawer();
    const body = typeof document !== "undefined" ? document.body : null;
    if (body) body.classList.add("hub-signed-out");
    return () => { if (body) body.classList.remove("hub-signed-out"); };
  }, []);
  const name = typeof document !== "undefined" ? (document.body.dataset.hubName || "") : "";
  const [form, setForm] = useState({ login: "", password: "" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  useEffect(() => { setBusy(false); setMsg(null); return () => { generation.current++; }; }, [company.requestId]);
  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    const submittedLogin = e.currentTarget?.querySelector("#hubLogin")?.value ?? form.login;
    const submittedPassword = e.currentTarget?.querySelector("#hubPassword")?.value ?? form.password;
    if (!submittedLogin.trim() || !submittedPassword) {
      const doc = typeof document !== "undefined" ? document : null;
      doc?.getElementById(!submittedLogin.trim() ? "hubLogin" : "hubPassword")?.focus();
      return;
    }
    const mine = ++generation.current, requestId = company.requestId;
    setForm({ login: submittedLogin, password: submittedPassword });
    setBusy(true); setMsg(null);
    const r = await hubClient().signIn(submittedLogin.trim(), submittedPassword);
    if (mine !== generation.current || joinRequest() !== requestId) return;
    if (r.ok) {
      rememberLogin(submittedLogin, submittedPassword);
      if (company.requestId) {
        const joined = await approval.run(r.csrf);
        if (mine !== generation.current || joined.code === "retired") return;
        if (!joined.ok) { setBusy(false); onSignedIn({ ...r, companyJoinFailure: { requestId: company.requestId, code: joined.code, reason: joined.reason } }); return; }
      }
      setBusy(false); onSignedIn(r); return;
    }
    setBusy(false);
    setForm((f) => ({ ...f, password: "" }));
    setMsg(r.code === "backpressure" ? hw("errBusyHub") : r.code === "unavailable" ? hw("errDirectory")
      : r.code === "cross-site" ? addressRefusalText(r.webOrigin) : browserRefusal?.(r) || hw("errSignIn"));
  };
  return html`<main class="hub-signin-page"><section class="hub-signin hub-signin-card" aria-labelledby="hubSignInTitle">
    <div class="hub-signin-brand"><strong>${t("hubShell.brand")}</strong>${name ? html`<span>${name}</span>` : null}</div>
    <h1 id="hubSignInTitle">${hw("signInTitle")}</h1>
    <${CompanyJoinLead} context=${company.view?.ok ? company.view : null} />
    <p class="note hub-signin-preview">${hw("signInPreview")}</p>
    ${company.requestId && company.view === undefined ? html`<${Skeleton} variant="form" lines=${2} label=${hj("loading")} />` : company.requestId && company.view && !company.view.ok ? html`<${ErrorState} message=${joinError(company.view.code)} onRetry=${company.retry} />` : null}
    ${!company.requestId || company.view?.ok && company.view.state === "pending" ? html`<form class="hub-signin-form" data-unsaved=${String(!!(form.login || form.password))} onSubmit=${submit}>
      <label for="hubLogin">${hw("login")}</label>
      <input id="hubLogin" name="username" autocomplete="username" spellcheck=${false} autocapitalize="none"
        value=${form.login} onInput=${(e) => { const v = e.target.value; setForm((f) => ({ ...f, login: v })); }} />
      ${typeof document !== "undefined" && document.body?.dataset?.hubLogin === "email-or-account" ? html`<p class="note">${hw("loginEmailHint")}</p>` : null}
      <label for="hubPassword">${hw("password")}</label>
      <input id="hubPassword" name="password" type="password" autocomplete="current-password"
        value=${form.password} onInput=${(e) => { const v = e.target.value; setForm((f) => ({ ...f, password: v })); }} />
      <button type="submit" class="hub-signin-go" disabled=${busy || company.requestId && !company.view?.ok}>${hj("signInConnect")}</button>
    </form>` : company.view?.ok ? html`<p role="status">${joinError(company.view.reason || company.view.state)}</p>` : null}
    ${approval.queued ? html`<p class="note" role="status">${queueMessage(approval.retryAttempt)}</p>` : null}
    <p class="hub-signin-msg" role=${msg ? "alert" : undefined}>${msg || ""}</p>
    ${browserLine ? html`<${browserLine} />` : null}
    ${company.requestId && (msg || company.view?.state !== "pending") && company.view?.returnPath ? html`<a class="btn btn-sm" href=${company.view.returnPath} rel="noreferrer">${hj("return")}</a>` : null}
  </section></main>`;
}
