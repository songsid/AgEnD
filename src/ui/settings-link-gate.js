// #6243: Settings items over the fixed public link. The server decides who may use one (FleetManager.verifiedLinkAdmin, asked
// by every route behind them); this file only draws the item, or why it isn't offered to this browser yet with "Authorize
// this browser" there. On the AgEnD computer and its network nothing here changes; over the temporary link the item stays away.
// A module of its own, with its own words: a page still holding older modules keeps working and never shows a bare key.
import { html, useEffect } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { AuthorizeChip, useWebAuthorization } from "/assets/web-authorize.js";

register("linkGate", {
  en: {
    needVerified: "Over the fixed public link, only a verified administrator can use this.",
    notTemporary: "This can't be done over a temporary public link. Open the dashboard through the fixed public link, or on the AgEnD computer.",
  },
  "zh-TW": {
    needVerified: "透過固定連結時，只有已驗證的管理員能使用這項功能。",
    notTemporary: "無法透過臨時公開連結操作。請透過固定連結，或在 AgEnD 電腦上開啟儀表板。",
  },
});
/** How this page was reached, for an administrator: "" (not over a public link), "fixed" or "temporary" (the server's page mark). */
export function linkKind(doc = typeof document !== "undefined" ? document : null) {
  const d = doc?.body?.dataset;
  if (!d || d.publicLink !== "1") return "";
  return d.fixedLink === "verified" || d.fixedLink === "admin" ? "fixed" : "temporary";
}
/** Whether this browser is a verified administrator's over the fixed link: the server's newest answer, else its page mark. */
export function useFixedLinkVerified() {
  const { st } = useWebAuthorization({ live: true });
  return (st && typeof st.fixedLink === "string" ? st.fixedLink : document.body?.dataset.fixedLink) === "verified";
}
/** Why it isn't offered to this browser, and "Authorize this browser" (or why it can't be authorized here). `note`: a card's own words, where only part of it needs that. */
export const NeedVerified = ({ note } = {}) => html`<div class="s-link-gate" data-link-gate><p class="note">${note || t("linkGate.needVerified")}</p><${AuthorizeChip} /></div>`;

/** An item that needs a verified administrator over the fixed link: `show()` draws it, `title` names it where it is not offered yet. */
export function LinkGate({ title, id, show }) {
  const kind = linkKind();
  return kind === "" ? show() : kind === "fixed" ? html`<${FixedLinkGate} title=${title} id=${id} show=${show} />` : null;
}
function FixedLinkGate({ title, id, show }) {
  return useFixedLinkVerified() ? show() : html`<section class="card s-group" id=${id}><h3>${title}</h3><${NeedVerified} /></section>`;
}
/** Under a control the server refused to this browser over the link: why, and how to change that. `onVerified` once it is verified. */
export function LinkRefusal({ onVerified, note }) {
  return linkKind() === "temporary" ? html`<p class="note">${t("linkGate.notTemporary")}</p>` : html`<${FixedLinkRefusal} onVerified=${onVerified} note=${note} />`;
}
function FixedLinkRefusal({ onVerified, note }) {
  const verified = useFixedLinkVerified();
  useEffect(() => { if (verified) onVerified?.(); }, [verified]);
  return html`<${NeedVerified} note=${note} />`;
}
