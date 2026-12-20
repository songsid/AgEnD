// M-4849 W2-9: lazy Settings -> Notifications section — defers pairing, role, directory and intro notices from chat cold boot.
import { html, useEffect } from "/assets/app-html.js";
import { useStore } from "/assets/app-store.js";
import { Icon } from "/assets/ui-icons.js";
import { Empty } from "/assets/ui-states.js";
import { notifyStore, notifySupport, refreshNotify } from "/assets/app-needs.js";
import { hubClient } from "./hub-client.js";
import { hc } from "./hub-chat-strings.js";
import { hroom } from "./hub-room-strings.js";
import { emailOffered } from "./hub-email-strings.js";
import { setHubNotify } from "./hub-notify-keep.js";
import { PairingNotices } from "./hub-quick-pairing.js";
import { IntroNotice, introNoticeOffered } from "./hub-intro-notice.js";
import { dn } from "./hub-directory-notice-strings.js";
import { DirectoryNotices, directoryNoticesOffered } from "./hub-directory-notices.js";
import { RoleNotices, roleNoticeLead, roleNoticesOffered } from "./hub-role-notices.js";
import * as panelHub from "./panel-hub.js";

export function HubNotificationsSection({ s }) {
  const { LazyRoomPart, noticesOffered, pairingNoticesOffered } = panelHub;
  const support = notifySupport();
  const { state, asking } = useStore(notifyStore);
  useEffect(() => { refreshNotify(); }, []);
  const on = state === "on";
  const note = support !== "ok" ? hroom("notifyUnavailable") : state === "denied" ? hroom("notifyDenied") : on ? hroom("notifyOn") : hroom("notifyOff");
  const c = hubClient();
  return html`<article class="n-notify hub-settings-notify">
      <span class="n-notify-icon"><${Icon} name="bell" size=${18} /></span>
      <div class="n-notify-body">
        <div class="n-notify-title"><strong>${hroom("notifyTitle")}</strong></div>
        <p class="n-notify-note note">${note}</p>
        ${support === "ok" ? html`<div class="n-notify-actions"><button type="button" class=${`btn btn-sm${on ? "" : " btn-primary"}`} aria-pressed=${on ? "true" : "false"} disabled=${asking}
          onClick=${() => { void setHubNotify(!on); }}><${Icon} name="bell" size=${14} />${on ? hroom("turnOff") : hroom("turnOn")}</button></div>` : null}
      </div>
    </article>
    ${noticesOffered(s) ? html`<div class="hub-notices-col">
      ${s.features?.includes("person-access-v1") ? html`<${LazyRoomPart} key=${s.csrf} load=${() => import("./hub-owner-pages.js")} name="AccessNotices" optional=${true} />` : null}
      <p class="s-page-lead hub-page-lead">${roleNoticesOffered(s, c) ? roleNoticeLead() : directoryNoticesOffered(s, c) ? dn("pageLead") : hc("noticesLead")}</p>
      ${pairingNoticesOffered(s) ? html`<${PairingNotices} key=${s.csrf} admin=${!!s.admin} canReview=${s.features?.includes("pairing-notice-review-v1")} empty=${introNoticeOffered(s, c) || directoryNoticesOffered(s, c) || roleNoticesOffered(s, c) || s.admin && emailOffered(s) ? null : html`<${Empty} icon="bell" title=${hc("noNotices")} />`} />` : null}
      ${introNoticeOffered(s, c) ? html`<${IntroNotice} client=${c} />` : null}${directoryNoticesOffered(s, c) ? html`<${DirectoryNotices} client=${c} />` : null}${roleNoticesOffered(s, c) ? html`<${RoleNotices} client=${c} />` : null}
      ${s.admin && emailOffered(s) ? html`<${LazyRoomPart} key=${s.csrf} load=${() => import("./hub-email.js")} name="HubEmailNotice" optional=${true} props=${{ client: c, scope: s.csrf }} />` : null}
    </div>` : null}`;
}
