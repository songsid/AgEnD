/** M-5864: from what kind of network a request came. Never which one. */
import { isPrivateAddress, isPublicAddress } from "../device-gate/address.js";
import type { AuditNetwork } from "./recorder/protocol.js";

/** `cloudflare`: a tunnel near the Hub handed it on, or says so; whoever can reach the Hub from the office can claim it. */
export function auditNetworkOf(req: { readonly headers: Readonly<Record<string, unknown>>; readonly socket?: { readonly remoteAddress?: string } }): AuditNetwork {
  const from = req.socket?.remoteAddress;
  if (isPublicAddress(from)) return "public";
  if (!isPrivateAddress(from)) return "unknown";
  if (req.headers["cf-connecting-ip"] !== undefined) return "cloudflare";
  return /^(?:::ffff:)?127\.|^::1$/i.test(from!) ? "this-computer" : "office";
}
