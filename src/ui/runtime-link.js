// #6243: Settings → Runtime over a public link. A computer let in outlasts the browser that let it in, so there that is a
// verified administrator's (runtime-api.ts asks it at every step). A Runtime connects straight to the AgEnD computer, never
// through the link: over one, the page asks which address the other computer reaches and doesn't take the link's own.
// A module of its own, with its own words: a page still holding older modules keeps working and never shows a bare key.
import { html } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { useWebAuthorization } from "/assets/web-authorize.js";
import { safeRuntimeOrigin } from "./runtime-commands.js";
import { LinkRefusal, NeedVerified, linkKind, useFixedLinkVerified } from "./settings-link-gate.js";

register("runtimeLink", {
  en: {
    needVerified: "Over a public link, only a verified administrator can connect a computer.",
    addressHint: "Enter an HTTPS address of the AgEnD computer that the other computer can reach directly. A Runtime doesn't connect through this public link.",
    direct: "A Runtime doesn't connect through this public link.",
    ownAddress: "This is the public link's own address. Enter an address of the AgEnD computer.",
    addressFirst: "Enter the address first. You can then generate the install command here.",
  },
  "zh-TW": {
    needVerified: "透過公開連結時，只有已驗證的管理員能連接電腦。",
    addressHint: "請填入 AgEnD 電腦的 HTTPS 位址，而且另一台電腦要能直接連到。Runtime 不會透過這個公開連結連接。",
    direct: "Runtime 不會透過這個公開連結連接。",
    ownAddress: "這是公開連結自己的位址。請填入 AgEnD 電腦的位址。",
    addressFirst: "請先填入位址，再到這裡產生安裝指令。",
  },
});
export const runtimeLinkText = key => t(`runtimeLink.${key}`);
const ON_COMPUTER = Object.freeze({ kind: "", over: false, canPair: true, canInstall: true });
/** What this browser may do here. `canPair`: codes and approving; `canInstall`: the install command, the package and Linux too (never over the temporary link). How the page was reached never changes while it is open. */
export function useRuntimeLink() {
  const kind = linkKind();
  if (kind === "") return ON_COMPUTER;
  const verified = kind === "fixed" ? useFixedLinkVerified() : useWebAuthorization({ live: true }).st?.state === "verified";
  return { kind, over: true, canPair: verified, canInstall: verified && kind === "fixed" };
}
const nameOf = value => { try { return new URL(value).hostname.toLowerCase().replace(/\.$/, ""); } catch { return ""; } };
const isOwnAddress = value => typeof location !== "undefined" && nameOf(value) !== "" && nameOf(value) === nameOf(location.origin);
/** Where the address field starts: this page's own address, or empty over a link. */
export const firstRuntimeServer = () => typeof location === "undefined" || linkKind() !== "" ? "" : location.origin;
/** The address a command or a package may name; "" for one that can't work. Over a link that includes the link's own. */
export const directRuntimeOrigin = (value, over) => over && isOwnAddress(value) ? "" : safeRuntimeOrigin(value);
/** Under the address field over a link: what to enter (`asked`: the section says that itself), and what is wrong with the one entered. `invalid`: the page's own words for an unusable address. */
export const RuntimeLinkAddressNote = ({ server, invalid, asked }) => html`<p class="note runtime-link-address">${runtimeLinkText(asked ? "direct" : "addressHint")}</p>${server && !directRuntimeOrigin(server, true)
  ? html`<p class="runtime-installer-error" role="alert">${isOwnAddress(server) ? runtimeLinkText("ownAddress") : invalid}</p>` : null}`;
/** In place of connecting or approving a computer, for a browser that may not do it over this link. */
export const PairRefusal = () => html`<${NeedVerified} note=${runtimeLinkText("needVerified")} />`;
/** In place of what the temporary link never has: there, what to open instead. */
export const InstallRefusal = () => html`<${LinkRefusal} note=${runtimeLinkText("needVerified")} />`;
