import type { HubAuditRecord } from "../types.js";
import { HUB_AUDIT_LINK_WHO_MAX } from "./index.js";

/**
 * M-4301: the Hub audit actor of a host change. On the AgEnD computer, `local-host`. Committed over the fixed link,
 * `local-host` via "link" with `who`: the label of the link's verified admin session (the name the security Notice shows),
 * not a directory identity. The link is known only to the live request; it is never stored in an operation or journal,
 * so a recovery replay writes plain `local-host`.
 */
export function hostAuditActor(link?: { readonly who: string } | null): HubAuditRecord["actor"] {
  if (!link || typeof link.who !== "string") return { kind: "local-host" };
  // A label the audit refuses (control characters, too long) is cut to what it keeps rather than lose the "via link" fact.
  const who = link.who.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, HUB_AUDIT_LINK_WHO_MAX) || "?";
  return { kind: "local-host", via: "link", who };
}
