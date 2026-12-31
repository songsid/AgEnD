// #1939 S2a: Settings → Web → Web authority — whether a signed-in admin's web messages carry their account's authority
// in delivery receipts (docs/design/1939-verified-web-sessions.md §0, §0.1, §3, §10): the server switch (on by default),
// "Only the AgEnD computer can authorize", how long a session's authorization lasts, the sessions authorized now, and "Revoke
// web authority". #2347: an edit is unsaved at once and saved by the Settings bar's Save like every Settings edit, and applies at once (§0.1: none of
// them grants anything by itself — a session still needs its account's Confirm in Discord or Telegram).
import { html, useEffect, useState } from "/assets/app-html.js";
import { t } from "/assets/app-i18n.js";
import { Skeleton } from "/assets/ui-states.js";
import { useTypedText } from "/assets/text-undo.js";
import { toast } from "/assets/ui-toast.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { api } from "./settings-confirm.js";
import { Feedback, InEffect } from "./settings-dialogs.js";
import { DEFAULT_SCHEMA, impactOf, sameValue } from "./settings-model.js";
import { editsOf, keepDraft, syncStage } from "./settings-draft.js";
import { resetWebAuthorization } from "/assets/web-authorize.js";
import "./settings-strings.js";
import { layoutText } from "./settings-layout.js";
import { dateTimeText } from "/assets/clock-text.js";
import { LinkRefusal, linkKind } from "./settings-link-gate.js";
import "./settings-revoke-strings.js";   // the revoke card's own words: a file of its own (PR #3553 review: a retained settings-access-strings.js would lack them)
import "./settings-access-strings.js";   // revAuthorityBriefWeb / revAuthorityEnabledWeb / revAuthorityRule: an older settings-layout.js from a tab that visited Fleet first lacks them (#3061)

const tn = (k, ...v) => t(`settings.${k}`, ...v);

/** What changed against what fleet.yaml says, as the PUT /api/settings/fleet/web body's `verified_authority` (null: nothing). */
export function verifiedAuthorityBody(original, f) {
  const out = {};
  if (f.enabled !== original.enabled) out.enabled = f.enabled ? null : false;                   // §0.1: on is the default
  if (f.loopbackOnly !== original.loopbackOnly) out.loopback_only = f.loopbackOnly ? true : null;
  if (f.hours !== original.hours) out.max_session_hours = f.hours === null ? null : f.hours;
  // #2453 (§0.2): on by default since decision 7933bf90 (as quick_link), so off is written as false; turning it back on is
  // confirmed in a General or on the host.
  if (f.namedLink !== original.namedLink) out.named_link = f.namedLink ? null : false;
  // §0.3: on by default (the user's decision, 2026-10-28), so off is written as false; turning it back on is confirmed in a
  // General or on the host.
  if (f.quickLink !== original.quickLink) out.quick_link = f.quickLink ? null : false;
  return Object.keys(out).length ? out : null;
}

export function WebAuthorityCard({ ctx, staged, disabled = false }) {
  const [overview, setOverview] = useState(null), [failed, setFailed] = useState(false);
  const [original, setOriginal] = useState(null), [f, setF] = useState(null);
  // #2342: the hours box keeps what was typed ("01", "1.50"; its undo history); the form gets the number.
  const [hoursText, onHoursText] = useTypedText(f ? f.hours : null, (v) => (v.trim() === "" ? null : Number(v)));
  const load = async () => {
    // What changes here (a revoke, the switch) changes this browser's own line: the chat reads it again when it shows.
    resetWebAuthorization();
    let r = null;
    try { r = await api("/api/settings/web-authority"); } catch { r = null; }
    // Anything but the overview's shape (an older server, an error page) is "could not be loaded", never a crash.
    const o = r && r.ok ? r.body : null;
    if (!o || typeof o !== "object" || !o.state || !o.hours || !Array.isArray(o.lanHosts) || !Array.isArray(o.authorized)) { setFailed(true); return; }
    const c = o.configured || {};
    const orig = { enabled: c.enabled !== false, loopbackOnly: c.loopback_only === true, hours: typeof c.max_session_hours === "number" ? c.max_session_hours : null,
      namedLink: c.named_link == null || c.named_link === true, quickLink: c.quick_link == null || c.quick_link === true,   // #2819 / 7933bf90: on unless set otherwise
      namedSet: c.named_link === true || c.named_link === false };
    setOverview(o); setFailed(false);
    setOriginal((prev) => prev || orig);
    // #2347: a draft kept from before this card was last shown (still unsaved) comes back over what is saved now — only
    // its edited fields (#2367 review: a field never touched follows the configuration, another admin's change too).
    setF((prev) => prev || { ...orig, ...((ctx.drafts && ctx.drafts.get("verified_authority")) || {}) });
  };
  useEffect(() => { load(); }, []);
  // #2347: every edit is unsaved at once — kept as the draft and staged (an invalid hours box: Save waits for it).
  useEffect(() => {
    if (!f || !original || !overview || disabled) return;
    keepDraft(ctx, "verified_authority", editsOf(f, original), f);
    const bad = f.hours !== null && (!Number.isFinite(f.hours) || f.hours < overview.hours.min || f.hours > overview.hours.max);
    if (bad) { syncStage(ctx, "verified_authority", { label: tn("vaTitle"), invalid: tn("vaHoursRange"), section: "access", target: "#vaHours" }); return; }
    const body = verifiedAuthorityBody(original, f);
    syncStage(ctx, "verified_authority", body ? { label: tn("vaTitle"), count: Object.keys(body).length,
      impact: impactOf(ctx.schema || DEFAULT_SCHEMA, "web.verified_authority"), request: { method: "PUT", url: "/api/settings/fleet/web", body: { verified_authority: body } } } : null);
  }, [f, original, overview]);
  // A fleet with no chat connection is worded for the authenticator (the reference page); one with Discord / Telegram keeps the confirm-card words.
  const webOnly = !!overview && overview.webOnly === true;
  const card = (body) => html`<section class="card s-web-authority" id="webAuthority"><h3>${tn("vaTitle")}</h3><p class="note s-authority-brief">${layoutText(webOnly ? "revAuthorityBriefWeb" : "revAuthorityBrief")}</p><p class="note s-authority-rule">${layoutText("revAuthorityRule")}</p>${body}<details class="s-setting-details"><summary>${layoutText("revAuthorityDetails")}</summary><p class="note">${tn("vaHint")}</p><p class="note">${tn("vaEnabledHint")}</p><p class="note">${tn("vaLoopbackOnlyHint")}</p></details></section>`;
  if (failed) return card(html`<p class="note" role="status">${tn("vaLoadFailed")} <button type="button" class="btn btn-sm" onClick=${load}>${t("app.retry")}</button></p>`);
  if (!overview || !f) return card(html`<${Skeleton} variant="rows" lines=${3} />`);

  const set = (patch) => setF((x) => ({ ...x, ...patch }));
  const hoursError = f.hours !== null && (!Number.isFinite(f.hours) || f.hours < overview.hours.min || f.hours > overview.hours.max) ? "vaHoursRange" : "";
  const stuckOff = f.enabled && original.enabled && !overview.state.enabled;
  const warnHosts = !f.loopbackOnly && overview.lanHosts.length > 0;
  const when = (ms) => dateTimeText(ms);
  const canRevoke = !!(overview.you && overview.you.canRevoke);        // AGEND-138: only the verified owner (the server decides)

  const fc = (cls, key) => `${cls}${!sameValue(f[key], original[key]) ? " s-dirty" : ""}`;
  const revoke = async () => {
    if (!overview.you || !overview.you.canRevoke) return;                // the server refuses a non-owner regardless
    // AGEND-138: the devices that lose their authorization are named, and this one (you) is said to stay.
    const others = overview.authorized.filter((a) => a.handle !== overview.you.handle).map((a) => a.label);
    const message = [tn("vaRevokeOthersConfirm"), others.length ? tn("vaRevokeAffected", others.join(", ")) : tn("vaRevokeNoOthers"), tn("vaRevokeKept")].join("\n\n");
    const yes = await confirmDialog({ title: tn("vaRevokeOthersTitle"), message, confirmLabel: tn("vaRevokeOthers"), danger: true });
    if (!yes) return;
    let r = null;
    try { r = await api("/api/settings/web-authority/revoke", { method: "POST", body: "{}" }); } catch { r = null; }
    if (r && r.ok) { toast(tn(r.body && r.body.durable === false ? "vaRevokedNotDurable" : r.body && r.body.kept === false ? "vaRevokedAll" : "vaRevokedOthers")); load(); }
    else toast(tn(r && r.status === 403 ? "vaRevokeOwnerOnly" : "vaRevokeFailed"), false);
  };

  return card(html`<fieldset class="s-va-fields" disabled=${disabled}>
      ${stuckOff ? html`<p class="note s-va-warn" role="status" id="vaStuckOff">${tn("vaStuckOff")}</p>` : null}
      <label class=${fc("check", "enabled")}><input class="s-ui-toggle" id="vaEnabled" type="checkbox" checked=${f.enabled} onChange=${(e) => set({ enabled: e.target.checked })} /><span>${layoutText(webOnly ? "revAuthorityEnabledWeb" : "revAuthorityEnabled")}</span></label>
      <p class="note">${layoutText("revAuthorityEnabledHint")}</p>
      <label class=${fc("check", "loopbackOnly")}><input class="s-ui-toggle" id="vaLoopbackOnly" type="checkbox" checked=${f.loopbackOnly} onChange=${(e) => set({ loopbackOnly: e.target.checked })} /><span>${layoutText("revAuthorityLocal")}</span></label>
      <p class="note">${layoutText("revAuthorityLocalHint")}</p>
      ${warnHosts ? html`<p class="note s-va-warn" role="status" id="vaLanWarning">${tn("vaLanWarning", overview.lanHosts.join(", "))}</p>` : null}
      <div class=${fc("field", "hours")}><label for="vaHours">${tn("vaHours", overview.hours.min, overview.hours.max)}</label>
        <input id="vaHours" type="number" min=${overview.hours.min} max=${overview.hours.max} step="any"
          class=${hoursError ? "invalid" : ""} value=${hoursText} onInput=${(e) => set({ hours: onHoursText(e.target.value) })} />
        <${Feedback} error=${hoursError} />
        ${hoursText.trim() === "" ? html`<${InEffect} text=${tn("hoursValue", overview.hours.default)} />` : null}</div>
      <p class="note s-authority-public-warning">${layoutText("revAuthorityPublicWarning")}</p>
      <details class="s-authority-links"><summary>${layoutText("revAuthorityLinks")}</summary><div>      ${overview.namedHost || original.namedSet ? html`<label class=${fc("check", "namedLink")}><input class="s-ui-toggle" id="vaNamedLink" type="checkbox" checked=${f.namedLink} onChange=${(e) => set({ namedLink: e.target.checked })} /><span>${tn("vaNamedLink", overview.namedHost || "—")}</span></label>
      <p class="note">${tn("vaNamedLinkHint")}</p>` : null}
      ${/* §0.3: always shown — any fleet can open the temporary public link with /web. */ ""}
      <label class=${fc("check", "quickLink")}><input class="s-ui-toggle" id="vaQuickLink" type="checkbox" checked=${f.quickLink} onChange=${(e) => set({ quickLink: e.target.checked })} /><span>${tn("vaQuickLink")}</span></label>
      <p class="note">${tn("vaQuickLinkHint")}</p>
</div></details>
      <h4>${tn("vaSessionsTitle")}</h4>
      ${overview.authorized.length
        ? html`<ul class="s-va-sessions" id="vaSessions">${overview.authorized.map((a) => html`<li key=${a.handle} data-handle=${a.handle}>
            <strong>${a.label}</strong> <span class="note">${a.account}</span>${a.named ? html` <span class="note s-va-named">${tn("vaSessionNamed")}</span>` : null}${a.quick ? html` <span class="note s-va-named s-va-quick">${tn("vaSessionQuick")}</span>` : null}<br /><span class="note">${tn("vaSessionUntil", when(a.authorizedAt), when(a.until))}</span></li>`)}</ul>`
        : html`<p class="note" id="vaSessionsNone">${tn("vaSessionsNone")}</p>`}
    </fieldset>
    <div class="save-row s-authority-revoke"><button type="button" class="btn btn-danger" id="vaRevoke" disabled=${disabled || !canRevoke} aria-describedby=${canRevoke ? undefined : "vaRevokeWhy"} onClick=${revoke}>${tn("vaRevokeOthers")}</button>
      ${canRevoke ? null : linkKind() ? html`<div id="vaRevokeWhy"><${LinkRefusal} onVerified=${load} /></div>` : html`<p class="note" id="vaRevokeWhy">${tn("vaRevokeOwnerOnly")}</p>`}</div>`);
}
