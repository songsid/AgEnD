/** Render only after the existing ACL and current-authority checks. No store/proof mutation. */
import type { DeliveryStatusItem, DeliveryStatusPage } from "./delivery-outbox.js";
import { isWebSessionIdentity, type HumanOrigin, type WebSessionIdentity } from "./human-delivery-receipts.js";
import { HOST_OPERATOR, type HumanAuthority } from "./authority/web-authority.js";

/** Best-effort display redaction, not a replacement for receipt ACL or exact-content detail access. */
export function receiptExcerpt(text: string): string {
  return text
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g, "[redacted]")
    .replace(/\bBearer\s+[^\s"'<>]+/gi, "Bearer [redacted]")
    .replace(/\b(?:4\/[A-Za-z0-9_-]{20,}|(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|xox[baprs]-|glpat-|ya29\.|AIza)[A-Za-z0-9_-]{12,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/g, "[redacted]")
    .replace(/((?:[?&](?:code|state|access_token|refresh_token|id_token)|\b(?:[\w-]*token|api[_ -]?key|password|secret|(?:one[- ]time |authorization |verification |oauth |device |login |sign[- ]in )code))["']?\s*[:=]\s*["']?)[^\s"'&<>]+/gi, "$1[redacted]")
    .replace(/\b\d{6,8}\b/g, "[redacted]")
    .slice(0, 200);
}

/** A receipt as an agent sees it: people by chat app and account. */
export type AgentDeliveryStatusItem = Omit<DeliveryStatusItem, "authority" | "origin"> & {
  authority?: Omit<HumanAuthority, "actor"> & { actor: { platform: string; user_id: string } | null };
  origin?: Omit<HumanOrigin, "adapter_id" | "authority" | "web_identity"> & { web_identity?: Omit<WebSessionIdentity, "adapter_id"> };
};
export interface AgentDeliveryStatusPage { items: AgentDeliveryStatusItem[]; next_cursor: DeliveryStatusPage["next_cursor"] }

/**
 * M-5987: what `delivery_status` tells an agent about a human receipt. A person is their chat app and their account there;
 * which bot carried the message is left out, so no agent compares it. The stored record keeps it. The app comes from the
 * record; `connectionApp` (fleet.yaml) answers only for a web receipt written before the record named one.
 */
export function agentDeliveryStatus(page: DeliveryStatusPage, connectionApp: (id: string) => string | undefined): AgentDeliveryStatusPage {
  return { ...page, items: page.items.map(item => {
    if (!item.authority && !item.origin) return item as AgentDeliveryStatusItem;
    const { authority, origin, ...rest } = item;
    const web = origin?.platform === "web";
    const identity = web && isWebSessionIdentity(origin.web_identity) ? origin.web_identity : undefined;
    const person = (actor: { adapter_id: string; user_id: string }) => ({ user_id: actor.user_id,
      platform: origin && !web ? origin.platform
        : actor.adapter_id === HOST_OPERATOR.adapterId && actor.user_id === HOST_OPERATOR.userId ? "host"
        : identity?.platform ?? connectionApp(actor.adapter_id) ?? "unknown" });
    const signedIn = (authority?.kind === "web-verified" || authority?.kind === "web-guest-authorized") && authority.actor || identity;
    const view: AgentDeliveryStatusItem = { ...rest };
    if (web && signedIn && item.source_instance !== "human:web:unknown") {
      const who = person(signedIn);
      view.source_instance = "human:web:" + who.platform + ":" + who.user_id;
    }
    if (authority) view.authority = { ...authority, actor: authority.actor && person(authority.actor) };
    if (origin) {
      const { adapter_id: _bot, authority: _authority, web_identity: _identity, ...facts } = origin;
      view.origin = { ...facts, ...(identity ? { web_identity: { platform: identity.platform, user_id: identity.user_id, session_handle: identity.session_handle } } : {}) };
    }
    return view;
  }) };
}

export function compactDeliveryStatus(page: AgentDeliveryStatusPage, detail = false, content_includes?: string) {
  if (detail && content_includes === undefined) return page;
  return {
    items: page.items.map(item => {
      const check = content_includes === undefined ? {} : { content_includes: typeof item.content === "string" ? item.content.includes(content_includes) : null };
      if (detail) return { ...item, ...check };
      return {
        delivery_id: item.delivery_id, message_id: item.message_id,
        state: item.state, safe_to_retry: item.safe_to_retry,
        source_instance: item.source_instance, target_instance: item.target_instance, kind: item.kind,
        ...(item.correlation_id ? { correlation_id: item.correlation_id } : {}),
        content_sha256: item.content_sha256,
        ...(item.content !== undefined ? { excerpt: item.content === null ? null : receiptExcerpt(item.content) } : {}),
        ...(item.proof_kind !== undefined ? { proof_kind: item.proof_kind } : {}),
        ...(item.authority !== undefined ? { authority: item.authority } : {}),
        ...(item.origin !== undefined ? { origin: item.origin } : {}),
        ...(item.wire_content_sha256 !== undefined ? { wire_content_sha256: item.wire_content_sha256 } : {}),
        ...(item.delivered_at !== undefined ? { delivered_at: item.delivered_at } : {}),
        ...(item.forwarded_by !== undefined ? { forwarded_by: item.forwarded_by } : {}),
        // Accepted delivery is not consumption. Preserve positive consumption evidence only.
        ...(item.consumed_at ? { consumed_at: item.consumed_at, consumed_via: item.consumed_via } : {}),
        ...(item.waiting_reason ? { waiting_reason: item.waiting_reason } : {}),
        ...check,
      };
    }),
    next_cursor: page.next_cursor,
  };
}

interface SendAck { sent: boolean; queued: boolean; delivery_id?: string; correlation_id?: string; warning?: string }
export function compactSendAck<T extends SendAck>(ack: T, detail = false, correlationWasGiven = false): T | SendAck {
  if (detail) return ack;
  return { sent: ack.sent, queued: ack.queued,
    ...(ack.delivery_id ? { delivery_id: ack.delivery_id } : {}),
    ...(correlationWasGiven && ack.correlation_id ? { correlation_id: ack.correlation_id } : {}),
    ...(ack.warning ? { warning: ack.warning } : {}),
  };
}
