// M-4849 W2-9: lazy People & Fleets administration page — defers hub-fleet-versions.js and hub-company-join.js from Hub chat cold boot.
import { html, useEffect, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { Icon } from "/assets/ui-icons.js";
import { Menu } from "/assets/ui-menu.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { Dialog } from "/assets/ui-dialog.js";
import { toast } from "/assets/ui-toast.js";
import { ErrorState, Skeleton } from "/assets/ui-states.js";
import { compareGroups, hubClient } from "./hub-client.js";
import { hw } from "./hub-strings.js";
import { linkHubChatCss } from "./hub-chat-strings.js";
import { ho, linkHubOwnerCss } from "./hub-owner-strings.js";
import * as ownerEntryWords from "./hub-owner-strings.js";
import * as companyViews from "./hub-company-join.js";
import { CompanyJoinAdminCard } from "./hub-company-join.js";
import { personLink } from "./hub-person.js";
import {
  FleetUpdateCell, FleetVersionCells, FleetVersionsSummary, RecommendedVersionCard,
  UpdateAllowedButton, behind, hasUpdates, hasVersions,
} from "./hub-fleet-versions.js";
import * as panelHub from "./panel-hub.js";

register("hubFleetAgents", {
  en: { item: "Shared agents", title: "Agents shared by {0}", none: "This Fleet isn't sharing any agents.",
    changed: "This agent's sharing changed since the list was read. Check the new list, then try again." },
  "zh-TW": { item: "分享的 Agent", title: "{0} 分享的 Agent", none: "這個 Fleet 沒有分享任何 Agent。",
    changed: "讀取清單之後，這個 Agent 的分享有變動。請核對新的清單，然後再試一次。" },
});
const canListAgents = () => typeof hubClient().fleetAgents === "function";

/** M-5221: what one Fleet shares, each with Stop sharing (the Hub-side hold; its owner shares it again from the Fleet). */
function FleetAgentsDialog({ fleet, title, onClose }) {
  const { errText, useRead } = panelHub;
  const [view, reload] = useRead(() => hubClient().fleetAgents(fleet.id));
  const [busy, setBusy] = useState(false), [error, setError] = useState(null);
  const stop = async (a) => {
    if (!(await confirmDialog({ message: hw("freezeAsk", a.name), confirmLabel: hw("freeze"), danger: true }))) return;
    setBusy(true); setError(null);
    const r = await hubClient().freeze(a.id, a.revision);
    if (!r.ok) setError(r.code === "conflict" ? t("hubFleetAgents.changed") : errText(r));
    setBusy(false); reload();
  };
  const agents = view?.agents;
  return html`<${Dialog} title=${t("hubFleetAgents.title", title)} onClose=${onClose} busy=${busy}>
    ${error ? html`<p class="err" role="alert">${error}</p>` : null}
    ${view?.error ? html`<${ErrorState} message=${view.error} onRetry=${reload} />` : null}
    ${!agents ? (view?.error ? null : html`<${Skeleton} variant="rows" lines=${3} />`)
      : !agents.length ? html`<p class="note">${t("hubFleetAgents.none")}</p>`
      : html`<div class="hub-rows hub-fleet-agents">${agents.map(a => html`<div key=${a.id} class="s-row hub-row" data-agent=${a.id}>
        <span class="hub-row-text"><strong>${a.name}</strong></span>
        ${a.state === "frozen" ? html`<span class="tag warn">${ho("statePaused")}</span>`
          : html`<span class=${a.state === "paused" ? "tag warn" : "tag ok"}>${a.state === "paused" ? t("hubSharing.paused") : ho("stateShared")}</span>
            <button type="button" class="btn btn-sm" disabled=${busy} aria-label=${`${hw("freeze")}: ${a.name}`} onClick=${() => stop(a)}>${hw("freeze")}</button>`}
      </div>`)}</div>`}
  </${Dialog}>`;
}

export function HubAdminPage({ groups = false, companyJoin = false, directory = false } = {}) {
  const { Avatar, LazyRoomPart, WhoCanSignInCard, copyText, errText, newer, takeAdminAnchor, useRead, useSession, when } = panelHub;
  const assistantSession = useSession();
  const fullAdmin = assistantSession?.admin === true;
  const [view, reload] = useRead(() => hubClient().adminOverview());
  const canFleets = Array.isArray(view?.permissions) ? view.permissions.includes("fleets.manage") : fullAdmin;
  const canJoin = Array.isArray(view?.permissions) ? view.permissions.includes("join.manage") : fullAdmin;
  const [needsOnly, setNeedsOnly] = useState(false);   // M-3137: Connected fleets' "Needs update" filter
  const [canRecommend, setCanRecommend] = useState(false);   // M-3141: this Hub serves the recommended-version setting
  const [login, setLogin] = useState("");
  const [offer, setOffer] = useState(null);
  const [msg, setMsg] = useState(null);
  const [agentsOf, setAgentsOf] = useState(null);   // M-5221: the Fleet whose shared agents are open
  useEffect(() => { linkHubChatCss(); linkHubOwnerCss(); }, []);
  const create = async (e) => {
    e.preventDefault();
    if (!login.trim()) { (typeof document !== "undefined" ? document.getElementById("hubOwnerLogin") : null)?.focus(); return; }
    setMsg(null);
    const r = await hubClient().createPairing(login.trim());
    if (!r.ok) { setMsg(errText(r)); return; }
    setOffer({ code: r.code, expiresAt: r.expiresAt, memberOrigin: r.memberOrigin, login: login.trim() }); setLogin(""); reload();
  };
  const approve = async (p) => {
    if (!(await confirmDialog({ message: hw("approveAsk", compareGroups(p.fingerprint)), confirmLabel: hw("approve") }))) return;
    setMsg(null);
    const r = await hubClient().approvePairing(p.id, p.fingerprint);
    if (!r.ok) setMsg(r.code === "denied" && p.owner && p.owner.name ? newer("approveOwnerDenied", [p.owner.name], () => errText(r)) : errText(r));
    reload();
  };
  const fleetTitle = f => f.label || ho("fleetOf", f.owner ? f.owner.name : "—");
  const fleetDetail = (f, confirm = false) => {
    const details = [];
    if (Number.isFinite(f.createdAt)) details.push(t("hubFleetList.joined", when(f.createdAt)));
    if (confirm || f.status === "revoked" || !hasVersions(view.fleets)) {
      if (f.connected === true) details.push(t("hubFleetList.online"));
      else if (Number.isFinite(f.lastConnectedAt)) details.push(t("hubFleetList.lastConnected", when(f.lastConnectedAt)));
      else if (f.connected === false) details.push(t("hubFleetList.noConnection"));
    }
    const peers = view.fleets.filter(other => other.id !== f.id && fleetTitle(other) === fleetTitle(f));
    if (peers.length) {
      const prefix = f.id.slice(0, 8);
      const ambiguous = peers.some(other => other.id.startsWith(prefix));
      details.push("ID " + (confirm || ambiguous ? f.id : prefix));
    }
    return details;
  };
  const revoke = async (f) => {
    const who = f.owner ? f.owner.name : f.id;
    const message = typeof f.label === "string" && f.label ? newer("revokeFleetNamedAsk", [f.label, who], () => hw("revokeFleetAsk", who)) : hw("revokeFleetAsk", who);
    const detail = fleetDetail(f, true).join(" · ");
    if (!(await confirmDialog({ message: detail ? message + "\n" + detail : message, confirmLabel: hw("revoke"), danger: true }))) return;
    setMsg(null);
    const r = await hubClient().revokeFleet(f.id);
    if (!r.ok) setMsg(errText(r));
    reload();
  };
  const lead = html`<p class="s-page-lead hub-page-lead">${ho("adminLead")}</p>`;
  if (!view || (view.error && !view.fleets)) return html`<div class="col hub-owner hub-admin hub-admin-col">${lead}
    <div class="s-section-layout">${view?.error ? html`<${ErrorState} message=${view.error} onRetry=${reload} />`
      : html`<section class="card"><h3>${ho("pairSteps")}</h3><${Skeleton} variant="rows" lines=${3} /></section><section class="card"><${Skeleton} variant="rows" lines=${3} /></section>`}</div></div>`;
  const fleets = view.fleets || [], pairings = view.pairings || [];
  const anchorAsked = takeAdminAnchor();
  const anchorSel = { fleets: "#hub-admin-fleets", join: '[data-entry="let-colleagues-join"]' }[anchorAsked];
  if (anchorSel) setTimeout(() => { try { document.querySelector(anchorSel)?.scrollIntoView?.({ block: "start" }); } catch { /* none */ } }, 0);
  const accessEntry = companyJoin && companyViews.companyJoinAdminEntryV1 === true && ownerEntryWords.ownerAdminEntryV1 === true;
  const ManualFrame = accessEntry ? "details" : "div";
  return html`<div class="col hub-owner hub-admin hub-admin-col">${lead}
    ${agentsOf ? html`<${FleetAgentsDialog} key=${agentsOf.id} fleet=${agentsOf} title=${fleetTitle(agentsOf)} onClose=${() => setAgentsOf(null)} />` : null}
    <div class="s-section-layout">
      ${fullAdmin ? html`<${WhoCanSignInCard} directory=${directory} />` : null}
      ${canJoin && companyJoin ? html`<${CompanyJoinAdminCard} entry=${accessEntry} groups=${groups} />` : null}
      ${fullAdmin && groups && assistantSession?.features?.includes("person-directory-check-v1") && typeof hubClient().checkPersonWithDirectory === "function" && typeof hubClient().searchKnownPeople === "function" ? html`<${LazyRoomPart} load=${() => import("./hub-directory-check.js")} name="HubDirectoryCheckCard" props=${{ client: hubClient(), personPerms: assistantSession?.features?.includes("person-permissions-v1") === true }} />` : null}
      ${fullAdmin && assistantSession?.features?.includes("people-index-v1") ? html`<${LazyRoomPart} load=${() => import("./hub-people-index.js")} name="HubPeopleIndexCard" props=${{ client: hubClient() }} />` : null}
      ${view.error ? html`<${ErrorState} message=${view.error} onRetry=${reload} />` : null}
      ${msg ? html`<p class="err" role="alert">${msg}</p>` : null}
      ${fullAdmin && hasVersions(fleets) ? html`<${RecommendedVersionCard} client=${hubClient()} onSaved=${reload} onAvailable=${setCanRecommend} />` : null}
      ${canFleets ? html`<section class="card hub-fleet-list" id="hub-admin-fleets"><h3>${ho("pairedFleets", fleets.filter((f) => f.status !== "revoked").length)}</h3>
        ${hasVersions(fleets) ? html`<${FleetVersionsSummary} fleets=${fleets} recommended=${view.recommendedVersion ?? null} canRecommend=${canRecommend} filtered=${needsOnly} onFilter=${setNeedsOnly} />` : null}
        ${hasUpdates(fleets) ? html`<${UpdateAllowedButton} fleets=${fleets} recommended=${view.recommendedVersion ?? null} revision=${view.recommendationRevision ?? 0} client=${hubClient()} onChanged=${reload} />` : null}
        ${fleets.length ? (() => {
          const row = (f) => html`<div key=${f.id} class="s-row hub-row" data-fleet=${f.id}>
            <${Avatar} name=${f.owner ? f.owner.name : "?"} size="sm" />
            <span class="hub-row-text"><strong>${fleetTitle(f)}</strong>${f.owner ? html`<small class="note">${personLink(f.owner.person, f.owner.name)}${f.owner.login ? html` · <code>${f.owner.login}</code>` : null}</small>` : null}${fleetDetail(f).map(text => html`<small class="note hub-fleet-detail">${text}</small>`)}</span>
            ${hasVersions(fleets) && f.status !== "revoked" ? html`<${FleetVersionCells} fleet=${f} recommended=${view.recommendedVersion ?? null} />` : null}
            ${hasUpdates(fleets) && f.status === "active" ? html`<${FleetUpdateCell} fleet=${f} recommended=${view.recommendedVersion ?? null} revision=${view.recommendationRevision ?? 0} client=${hubClient()} onChanged=${reload} />` : null}
            ${f.status === "active" ? html`<span class="tag ok">${ho("active")}</span><${Menu} label=${ho("rowMenu", f.label || (f.owner ? f.owner.name : f.id))} items=${[...(fullAdmin && canListAgents() ? [{ key: "agents", label: t("hubFleetAgents.item"), icon: "bot", onSelect: () => setAgentsOf(f) }] : []), { key: "revoke", label: ho("revokeItem"), icon: "trash", danger: true, onSelect: () => revoke(f) }]} />`
              : html`<span class="tag">${ho("revokedTag")}</span>`}
          </div>`;
          const current = fleets.filter((f) => f.status !== "revoked" && (!needsOnly || behind(f))).sort((a, b) => (a.status === "active" ? 0 : 1) - (b.status === "active" ? 0 : 1));
          const revoked = fleets.filter((f) => f.status === "revoked");
          return html`${current.length ? html`<div class="hub-rows">${current.map(row)}</div>` : html`<p class="note">${ho("noFleets")}</p>`}
            ${revoked.length ? html`<details class="s-ui-disclosure hub-fleets-revoked"><summary>${t("hubFleetList.revoked", revoked.length)}</summary><div class="hub-rows">${revoked.map(row)}</div></details>` : null}`;
        })() : html`<p class="note">${ho("noFleets")}</p>`}
      </section>` : null}
      ${canJoin ? html`<${ManualFrame} class=${accessEntry ? "s-ui-disclosure hub-admin-manual" : ""} open=${accessEntry && (!!offer || pairings.some(p => p.ownerConfirmed && !p.adminApproved))}>${accessEntry ? html`<summary>${ho("manualAdvanced")}</summary>` : null}<section class="card"><h3>${ho("pairSteps")}</h3>
        <ol class="hub-steps">
          <li class=${offer || pairings.length ? "done" : "now"}><div class="hub-step-body"><span><b>${ho("stepCode")}</b><small class="note">${ho("stepCodeHint")}</small></span>
            <form class="hub-step-form" onSubmit=${create}><label class="field"><span class="sr-only">${ho("ownerLogin")}</span><input id="hubOwnerLogin" placeholder=${ho("ownerLogin")} autocomplete="off" spellcheck=${false} autocapitalize="none" value=${login} onInput=${(e) => setLogin(e.target.value)} /></label>
              <button type="submit" class="btn btn-sm btn-primary">${ho("makeCode")}</button></form>
            ${offer ? html`<div class="hub-offer" role="status"><small class="note">${ho("codeFor", offer.login)}</small><code class="hub-code">${offer.code}</code><small class="note">${hw("expires", when(offer.expiresAt))}</small>
              ${offer.memberOrigin ? html`<div class="field"><span>${ho("memberAddress")}</span><span class="hub-origin"><code>${offer.memberOrigin}</code></span><small class="note">${ho("memberAddressHint")}</small></div>
                <button type="button" class="btn btn-sm" onClick=${async () => { const ok = await copyText(`${ho("memberAddress")}: ${offer.memberOrigin}\n${ho("codeFor", offer.login)}: ${offer.code}\n${hw("expires", when(offer.expiresAt))}`); toast(ho(ok ? "handoffCopied" : "handoffCopyFailed"), !ok); }}><${Icon} name="copy" size=${14} />${ho("copyHandoff")}</button>`
                : html`<small class="note">${ho("memberAddressMissing")}</small>`}</div>` : null}</div></li>
          <li class=${pairings.some((p) => p.ownerConfirmed) ? "done" : pairings.length ? "now" : ""}><div class="hub-step-body"><span><b>${ho("stepOwner")}</b><small class="note">${ho("stepOwnerHint")}</small></span></div></li>
          <li class=${pairings.some((p) => p.ownerConfirmed && !p.adminApproved) ? "now" : ""}><div class="hub-step-body"><span><b>${ho("stepApprove")}</b><small class="note">${ho("stepApproveHint")}</small></span></div></li>
        </ol>
        ${pairings.length ? html`<div class="hub-rows">${pairings.map((p) => html`<div key=${p.id} class="s-row hub-row">
          <${Avatar} name=${p.owner ? p.owner.name : "?"} size="sm" />
          <span class="hub-row-text"><strong>${p.owner ? personLink(p.owner.person, p.owner.name) : "—"}</strong>
            ${p.fingerprint ? html`<code class="hub-fp-groups">${compareGroups(p.fingerprint)}</code>` : html`<small class="note">${ho("codeUnusedYet")}</small>`}</span>
          ${p.adminApproved ? html`<span class="tag ok">${ho("approvedTag")}</span>`
            : p.ownerConfirmed ? html`<button type="button" class="btn btn-sm btn-primary" disabled=${!p.fingerprint} onClick=${() => approve(p)}>${ho("approveGo")}</button>`
            : html`<span class="tag warn">${ho("waitingOwner")}</span>`}
        </div>`)}</div>` : null}
      </section></${ManualFrame}>` : null}
    </div></div>`;
}
