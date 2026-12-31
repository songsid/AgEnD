// Fleet Settings → Hub: one connection card reuses the company handoff, manual pairing and Agent-sharing controls.
// Host setup and host-only settings keep their existing lazy modules and authority gates.
import { html, useEffect, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { NeedVerified, linkKind, useFixedLinkVerified } from "./settings-link-gate.js";

register("settingsHubSection", {
  en: {
    relatedTitle: "Hub", relatedHint: "Connect this fleet to a team Hub and choose which agents to share.",
    groupsTitle: "Group permissions", groupsHint: "Let members of chosen AD groups chat with agents, share agents or connect their fleet. Set on the Hub, signed in as its administrator.",
    groupsOpen: "Open on the Hub", experimental: "Preview", setupLink: "Set up a Hub",
    connectOther: "Connect this Fleet to a Hub", hostTitle: "Hub directory and addresses",
  },
  "zh-TW": {
    relatedTitle: "Hub", relatedHint: "將這個 Fleet 連接到團隊 Hub，並選擇要分享的 Agent。",
    groupsTitle: "群組權限", groupsHint: "讓指定 AD 群組的成員和 Agent 聊天、分享 Agent 或連接自己的 Fleet。在 Hub 上以管理員身分登入後設定。",
    groupsOpen: "在 Hub 上開啟", experimental: "預覽版", setupLink: "設定 Hub",
    connectOther: "把這個 Fleet 連接到 Hub", hostTitle: "Hub 目錄與位址",
  },
});
export const hubSectionText = (key) => t(`settingsHubSection.${key}`);

/** A card from its own lazy module (it loads only when this section is drawn). */
function Lazy({ load, pick, props = {} }) {
  const [Card, setCard] = useState(null);
  useEffect(() => { let live = true; load().then((m) => { if (live) setCard(() => pick(m)); }, () => {}); return () => { live = false; }; }, []);
  return Card ? html`<${Card} ...${props} />` : null;
}

/**
 * #3298 S-89: where the Hub's group permissions are set, found from this fleet's Settings. Only a link: the Hub's own sign-in and
 * its own capability marks decide what opens there (this page never reads a Hub session across origins). The address is this
 * fleet's own configured Hub web origin, accepted only as a bare HTTPS origin.
 */
export function hubGroupsHref(webOrigin) {
  try { const u = new URL(String(webOrigin || "")); return u.protocol === "https:" && u.origin === String(webOrigin).replace(/\/$/, "") ? `${u.origin}/ui/hub/admin?view=groups` : null; } catch { return null; }
}
/** The page mark the fleet's server sets when its own Hub has group permissions composed (#3372 N2). */
export function hubGroupsMarked(doc = typeof document !== "undefined" ? document : null) {
  try { return !!doc && !!doc.body && doc.body.dataset.hubGroups === "1"; } catch { return false; }
}
/**
 * #6243: which cards to set up a Hub, or change its directory and addresses, are offered: the server's marks at load. Over the
 * fixed public link they are a verified administrator's, and this follows a browser authorized since, or no longer. `needed`:
 * they are there once this browser is authorized. (How the page was reached never changes while it is open.)
 */
const HOST_MARKS = ["hubDirectorySettings", "hubWebAddress", "hubMemberAddress"];
function useHostCards(hubHost) {
  const data = typeof document !== "undefined" ? document.body?.dataset : null;
  if (linkKind() !== "fixed") return { needed: false, has: mark => data?.[mark] === "1" };
  const verified = useFixedLinkVerified();
  if (verified) for (const mark of ["hubSetup", ...(hubHost ? HOST_MARKS : [])]) data[mark] = "1";   // each card's own module reads its mark
  return { needed: !verified, has: mark => verified && data?.[mark] === "1" };
}
function GroupPermissionsRow({ href }) {
  return html`<section class="card s-group" id="hub-group-permissions"><h3>${hubSectionText("groupsTitle")} <span class="tag warn">${hubSectionText("experimental")}</span></h3>
    <p class="note">${hubSectionText("groupsHint")}</p>
    <div class="s-row"><a class="btn btn-sm" href=${href} target="_blank" rel="noopener noreferrer">${hubSectionText("groupsOpen")}</a></div></section>`;
}

// M-3278 (decision 7933bf90): drawn over the public link too, for its admin session; host-only cards keep their own marks.
export function HubSection({ hubHost, hubOrigin }) {
  // Only when this fleet's own Hub offers group permissions (the server's page mark), the same gate as the Hub's editor.
  const groupsHref = hubHost && hubGroupsMarked() ? hubGroupsHref(hubOrigin) : null;
  // M-2921 (spec 1.1): 「設定 Hub」 sits below the connection card, and folds to one line once this Fleet has a connection.
  const [joined, setJoined] = useState(false), hostCards = useHostCards(hubHost);
  // M-5073 (Prism #5734): a Hub created here keeps its setup card (its readiness checks and sign-in link) once the fleet has a Hub, above
  // the Run this Hub card it names; held from the moment Create commits, since the fleet can learn of the Hub before the commit answers.
  // It stays in the same place in the tree, so it is the same card, not a new one.
  const [held, setHeld] = useState(false);
  // M-5075 (A1, A8): one thing leads. While a Hub is being set up here, the card for joining a Hub folds to one line; on a Hub's own
  // computer this Hub comes first, and that card last. It is folded only while this Fleet has no connection, and it is always the same
  // card in the same <details>, moved by its key: folding or moving it never starts it over.
  // Somebody who comes for that card (a link to it, a sign-in under way) finds it open.
  const [settingUp, setSettingUp] = useState(false), [asked] = useState(() => { try { return !!location.hash || new URLSearchParams(location.search).has("joinWait"); } catch { return false; } });
  const fold = !joined && !asked && (hubHost || settingUp);
  const connection = html`<details key="connection" class=${`s-hub-connect-fold${fold ? " s-ui-disclosure" : ""}`} open=${!fold || undefined}><summary hidden=${!fold}>${hubSectionText("connectOther")}</summary>
      <${Lazy} load=${() => import("./settings-hub-connection.js").catch(() => import("./settings-hub-membership.js"))} pick=${m => m.HubConnectionSettings || m.HubMembershipSettings}
      props=${{ onMode: mode => { if (mode !== "unknown") setJoined(mode === "connected" || mode === "connecting" || mode === "paused"); } }} /></details>`;
  const own = html`<div key="own" class="s-hub-own">
    ${hostCards.needed ? html`<section class="card s-group" id="hub-host-gate"><h3>${hubSectionText(hubHost ? "hostTitle" : "setupLink")}</h3><${NeedVerified} /></section>` : null}
    ${(!hubHost || held) && hostCards.has("hubSetup")
      ? joined ? html`<details class="s-ui-disclosure hub-setup-folded"><summary>${hubSectionText("setupLink")}</summary><${Lazy} load=${() => import("./settings-hub-setup.js")} pick=${(m) => m.HubSetupSettings} props=${{ onHold: setHeld, onOpen: setSettingUp }} /></details>`
        : html`<${Lazy} load=${() => import("./settings-hub-setup.js")} pick=${(m) => m.HubSetupSettings} props=${{ onHold: setHeld, onOpen: setSettingUp }} />` : null}
    ${hubHost ? html`<${Lazy} load=${() => import("./settings-hub-run.js")} pick=${(m) => m.HubRunSettings} props=${{ hubOrigin }} />` : null}
    ${hubHost && hostCards.has("hubDirectorySettings")
      ? html`<${Lazy} load=${() => import("./settings-hub-directory.js")} pick=${m => m.HubDirectorySettings} />` : null}
    ${hubHost ? html`
      ${hostCards.has("hubWebAddress")
        ? html`<${Lazy} load=${() => import("./settings-hub-web-address.js")} pick=${(m) => m.HubWebAddressSettings} />
          <${Lazy} load=${() => import("./settings-hub-web-aliases.js")} pick=${(m) => m.HubWebAliasesSettings} />` : null}
      ${hostCards.has("hubMemberAddress")
        ? html`<${Lazy} load=${() => import("./settings-hub-member-address.js")} pick=${(m) => m.HubMemberAddressSettings} />` : null}
      <${Lazy} load=${() => import("./settings-hub-retention.js")} pick=${(m) => m.HubRetentionSettings} />
      <${Lazy} load=${() => import("./settings-hub-audit-addresses.js")} pick=${(m) => m.HubAuditAddressSettings} />
      <${Lazy} load=${() => import("./settings-hub-browser-certificate.js")} pick=${(m) => m.HubBrowserCertificateSettings} />
      <${Lazy} load=${() => import("./settings-hub-preview.js")} pick=${(m) => m.HubPreviewSettings} />` : null}
    ${groupsHref ? html`<${GroupPermissionsRow} href=${groupsHref} />` : null}
  </div>`;
  return html`<div class="s-hub-section">${hubHost ? [own, connection] : [connection, own]}</div>`;
}
