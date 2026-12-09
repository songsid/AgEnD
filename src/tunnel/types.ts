/**
 * What a tunnel provider can do, and nothing about how.
 *
 * The contract exists so the thing that owns a listener never learns a
 * provider's command line. It is deliberately narrow: a provider can be asked
 * whether it could run, asked to expose one already-listening loopback origin,
 * and asked to stop — and the answer to "did it stop" is a first-class value,
 * not an exception, because "we could not tell" is a state the caller has to
 * record and act on rather than a failure to handle.
 *
 * See `docs/design/setup-host-tunnel.zh-TW.md` for the envelope these types
 * serve, and `docs/design/web-terminal-tunnel-provider.zh-TW.md` (sol) for the
 * original provider design.
 */

import type { NamedTunnelFailureKind } from "./named-diagnostics.js";

export type TunnelVisibility = "public" | "tailnet" | "loopback" | "manual";

/** Why a provider cannot run, in bounded terms — never a vendor error string. */
export type TunnelErrorKind =
  | NamedTunnelFailureKind
  | "binary-missing"
  | "binary-not-executable"
  | "not-logged-in"
  | "spawn-failed"
  | "transport-failed"
  | "no-url"
  /** #1767: Cloudflare refused to provision a quick tunnel with HTTP 429 (rate limited for this network). */
  | "rate-limited"
  /** #1767: Cloudflare refused to provision a quick tunnel with another HTTP error. */
  | "provisioning-failed"
  | "bad-url"
  | "readiness-failed"
  | "timeout"
  | "cancelled"
  | "lease-held";

export type PreflightResult =
  | { readonly ok: true; readonly binaryPath: string }
  | { readonly ok: false; readonly errorKind: TunnelErrorKind; readonly detail: string };

export interface TunnelStartContext {
  /** Opaque id for logs and the lease; never a credential. */
  readonly sid: string;
  /** The origin to expose. Must be the loopback address the server really bound. */
  readonly origin: URL;
  /** Page path under the origin, trailing slash kept so relative assets resolve. */
  readonly pagePath: string;
  /**
   * A string that must appear in the page fetched back over the public URL.
   *
   * Readiness is not "the process is alive" or "we saw a URL" — it is "the edge
   * reaches the exact listener we meant", and only the caller knows what that
   * listener serves.
   */
  readonly readinessMarker: string;
  /** Wall clock. The tunnel may not outlive what it is fronting. */
  readonly expiresAt: number;
  readonly signal: AbortSignal;
  /**
   * The hostname this tunnel will answer on, as soon as it is known to be
   * well-formed and before anything is fetched through it.
   *
   * A provider that forwards the browser's Host — which cloudflared does by
   * default — makes the readiness probe arrive at the origin under the public
   * hostname. An origin with a host allowlist will refuse it, and the tunnel
   * that would have worked reports itself unreachable. Handing the exact
   * validated string over at this point lets the origin expect it without
   * loosening anything: it is the same host the provider is about to publish,
   * one step earlier.
   *
   * The caller must undo whatever it did with this if `start` does not resolve.
   */
  readonly onCandidateHost?: (host: string) => void;
}

export interface TunnelExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

/**
 * `confirmed: false` is an outcome, not an error.
 *
 * A caller that treats it as one will write "closed safely" in a log next to a
 * process that is still running. It carries what a human needs to finish the
 * job by hand.
 */
export type TunnelStopResult =
  | { readonly confirmed: true }
  | {
      readonly confirmed: false;
      readonly reason: string;
      readonly pid: number | null;
      readonly identity: string | null;
    };

export interface TunnelHandle {
  readonly provider: string;
  readonly visibility: TunnelVisibility;
  /** Validated base, e.g. `https://<label>.trycloudflare.com`. No trailing slash. */
  readonly baseUrl: string;
  /** Where the page actually is, trailing slash intact. */
  readonly pageUrl: string;
  /**
   * M-4214: how readiness was proven. `page`: this machine fetched the page through the public address. `tunnel-config`:
   * this machine's network never got an answer from the address, and the named connector's own configuration from
   * Cloudflare routes the hostname to this origin instead (CloudflaredOptions.tunnelConfigFallback). Absent: `page`.
   */
  readonly checkedVia?: "page" | "tunnel-config";
  /** M-4278: with `tunnel-config`, what this machine's own requests got instead (counts and a status code, log only). */
  readonly selfProbe?: string;
  /**
   * M-4278: a named connector's own configuration routes `hostname` to `port` here ("ok"), or a closed word for why not.
   * Absent on providers that can't tell.
   */
  routeProof?(hostname: string, port: string): string;
  readonly pid: number | null;
  /** The strong fingerprint recorded at spawn, for proving death later. */
  readonly identity: string | null;
  stop(reason: string): Promise<TunnelStopResult>;
  /** Returns an unsubscribe. Fires only for an exit nobody asked for. */
  onUnexpectedExit(listener: (exit: TunnelExit) => void): () => void;
  /** Transport failed without proving process death. The owner must still stop on proof. */
  onFailure?(listener: (kind: TunnelErrorKind) => void): () => void;
}

export interface TunnelProvider {
  readonly name: string;
  /** Can this run at all? Bounded, read-only: never installs, never logs in. */
  preflight(signal: AbortSignal): Promise<PreflightResult>;
  /** Expose one loopback origin. Rejects with a `TunnelStartError`. */
  start(ctx: TunnelStartContext): Promise<TunnelHandle>;
}

export class TunnelStartError extends Error {
  constructor(
    readonly errorKind: TunnelErrorKind,
    message: string,
    /** Present when a child was created and its death could not be confirmed. */
    readonly unconfirmed?: { readonly pid: number | null; readonly identity: string | null },
  ) {
    super(message);
    this.name = "TunnelStartError";
  }
}

/**
 * One wall-clock budget for spawn, URL and readiness together — not per step.
 *
 * A minute: with QUIC blocked and a slow resolver in between, a tunnel that does
 * work can take well over thirty seconds to become reachable, and giving up on it
 * is a worse outcome than waiting for it.
 */
export const TUNNEL_STARTUP_DEADLINE_MS = 60_000;
/** How long a polite stop is given before escalating, and again before giving up. */
export const TUNNEL_STOP_GRACE_MS = 5_000;
