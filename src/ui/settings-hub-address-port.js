// M-5534: what a typed Hub address means when it names no port, for both cards that change one (Hub address, Fleet connection address).
// A file of its own: a Settings tab that stayed open keeps its older settings-hub-web-address.js, which doesn't have these.
import { html } from "/assets/app-html.js";

/** The port an https origin names; 443 when it names none. null: not an origin. */
export const portOf = (origin) => { try { const u = new URL(origin); return u.port ? Number(u.port) : 443; } catch { return null; } };
/**
 * What was typed, as the https origin the server is asked for; null if not one. `now`: today's address. A name without a port keeps today's
 * port, or a Hub on 19443 would move to 443 unasked. ":443" typed out means 443, though a URL drops it.
 */
export function typedAddress(text, now) {
  const v = String(text || "").trim();
  if (!v) return null;
  try {
    const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `https://${v}`, u = new URL(full);
    if (u.protocol !== "https:" || !u.hostname) return null;
    if (!u.port && !/^https:\/\/[^/?#]*:0*443(?:[/?#]|$)/i.test(full)) u.port = String(portOf(now) ?? 443);
    return u.origin;
  } catch { return null; }
}
/** For the question before a change: the address with its port, 443 too. */
export const addressWithPort = (origin) => { try { return `${new URL(origin).hostname}:${portOf(origin)}`; } catch { return String(origin || ""); } };
/** An address as it is shown: where the line is too narrow it breaks before the port, never inside the number. */
export function HostPort({ text }) {
  const m = /^(.*[^:])(:\d+)$/.exec(String(text ?? ""));
  return m ? html`${m[1]}<wbr /><span class="hub-addr-port">${m[2]}</span>` : String(text ?? "");
}
/** For the hint under the field: the port that stays, and an example of another one. */
export const portHint = (origin) => { const port = portOf(origin) ?? 443; return [port, port === 443 ? ":8443" : ":443"]; };
