/**
 * What opening the public link is doing, step by step, for the message the admin clicked on: a temporary one (a quick
 * tunnel), or the admin's own permanent hostname (a named tunnel, `web.public_link.hostname`; its title says so).
 *
 *   ① check cloudflared  ② download it  ③ verify it      — only when AgEnD's pinned copy must be fetched
 *   ④ start the tunnel   ⑤ wait for the public address   ⑥ deliver the link privately
 *
 * The text goes where the button was: a Discord ephemeral reply, or the Telegram menu in General. So it holds
 * only static words, numbers and durations — never the link, the code, a path or a platform's error text.
 * Durations are monotonic (performance.now), so a wall-clock jump cannot make a step take negative time.
 */
import type { NamedTunnelFailureKind } from "./tunnel/named-diagnostics.js";
import { t } from "./locale.js";
import type { CloudflaredInstallErrorKind } from "./tunnel/cloudflared-install.js";

export type PublicLinkStep = "check" | "download" | "verify" | "tunnel" | "address" | "deliver";
const STEPS: readonly PublicLinkStep[] = ["check", "download", "verify", "tunnel", "address", "deliver"];
const NUMBERS: Record<PublicLinkStep, string> = { check: "①", download: "②", verify: "③", tunnel: "④", address: "⑤", deliver: "⑥" };

/** Why a step failed, as one of a fixed set: each has its own static sentence. */
export type PublicLinkFailure =
  | NamedTunnelFailureKind
  | "origin-port-in-use"
  | "unsupported-platform" | "download-failed" | "checksum-mismatch" | "install-failed" | "cancelled"
  | "spawn-failed" | "no-address" | "unreachable" | "lease-held" | "gateway-failed" | "delivery-failed" | "closed" | "unknown"
  // #1767: what cloudflared's exit before an address really was — never worded as a timeout.
  | "rate-limited" | "provisioning-failed" | "process-exited" | "bad-address";

export interface PublicLinkProgress {
  readonly startedAt: number;
  /** Steps begun so far, in order; the last one without `endedAt` is the one running. */
  readonly steps: ReadonlyArray<{ readonly step: PublicLinkStep; readonly startedAt: number; readonly endedAt?: number }>;
  /** `checking` until the install answered; `download` shows ①–③, `installed` hides them. */
  readonly install: "checking" | "installed" | "download";
  readonly version?: string;
  /** `fallback`: the bytes come from GitHub because the pkg.cloudflare.com package was too slow or failed (#1554). */
  readonly download?: { readonly received: number; readonly total: number | null; readonly fallback?: "slow" | "failed" };
  readonly failed?: { readonly step: PublicLinkStep; readonly reason: PublicLinkFailure };
  /** The admin's own permanent hostname (named tunnel), not a temporary link: the title says so (never the hostname). */
  readonly named?: true;
  /**
   * M-4214: ⑤ passed without this machine opening the address (its network never answered): the tunnel's own
   * configuration from Cloudflare routes the hostname here. A note under the steps says so.
   */
  readonly checkedVia?: "tunnel-config";
}

/** The install's and the tunnel's error kinds, folded into the reasons a user is shown. */
export function failureOf(kind: CloudflaredInstallErrorKind | string | undefined): PublicLinkFailure {
  switch (kind) {
    case "unsupported-platform": case "download-failed": case "checksum-mismatch": case "install-failed": case "cancelled":
    case "lease-held":
      return kind;
    case "binary-missing": case "binary-not-executable": case "spawn-failed": case "not-logged-in":
      return "spawn-failed";
    // #1767: only a real timeout is "no address in time"; an exit before the address says what it was.
    case "timeout":
      return "no-address";
    case "named-auth-failed": case "named-route-missing": case "named-hostname-mismatch": case "named-origin-unreachable": case "named-connection-failed":
    case "named-self-unreachable":
    case "rate-limited": case "provisioning-failed":
      return kind;
    case "no-url":
      return "process-exited";
    case "bad-url":
      return "bad-address";
    case "readiness-failed":
      return "unreachable";
    default:
      return "unknown";
  }
}

/** Builds the snapshots; each change hands a new immutable one to `emit`. */
export class PublicLinkProgressTracker {
  private state: PublicLinkProgress;
  constructor(private readonly now: () => number, private readonly emit: (p: PublicLinkProgress) => void, named = false) {
    const at = now();
    this.state = { startedAt: at, steps: [{ step: "check", startedAt: at }], install: "checking", ...(named ? { named: true as const } : {}) };
  }
  get snapshot(): PublicLinkProgress { return this.state; }
  private set(next: PublicLinkProgress): void { this.state = next; this.emit(next); }
  /** Ends the running step (if any) and begins `step`. A step already begun is not begun again. */
  begin(step: PublicLinkStep, extra: Partial<Pick<PublicLinkProgress, "install" | "version" | "download">> = {}): void {
    if (this.state.failed || this.state.steps.some(s => s.step === step)) { if (Object.keys(extra).length) this.set({ ...this.state, ...extra }); return; }
    const at = this.now();
    const steps = this.state.steps.map(s => s.endedAt === undefined ? { ...s, endedAt: at } : s);
    this.set({ ...this.state, ...extra, steps: [...steps, { step, startedAt: at }] });
  }
  installChecked(download: boolean, version: string): void {
    if (download) this.begin("download", { install: "download", version });
    else this.set({ ...this.state, install: "installed", version });
  }
  downloaded(received: number, total: number | null, fallback?: "slow" | "failed"): void {
    const download = { received, total, ...(fallback ? { fallback } : {}) };
    const running = this.state.steps.at(-1);
    if (fallback && !this.state.failed && running?.step === "verify" && running.endedAt === undefined) {
      // #1554: the package was fetched, then failed verification, and GitHub is downloading now — ② is active again.
      // One row per step: ③ goes back to not begun, and ② runs on from its first start (its time includes that try).
      const steps = this.state.steps.slice(0, -1).map(s => s.step === "download" ? { step: s.step, startedAt: s.startedAt } : s);
      this.set({ ...this.state, download, steps });
      return;
    }
    this.set({ ...this.state, download });
  }
  /** M-4214: the address was proven by the tunnel's configuration, not by opening it from this machine. */
  checkedThroughTunnel(): void {
    if (!this.state.failed) this.set({ ...this.state, checkedVia: "tunnel-config" });
  }
  /** Every running step ends now. */
  complete(): void {
    const at = this.now();
    this.set({ ...this.state, steps: this.state.steps.map(s => s.endedAt === undefined ? { ...s, endedAt: at } : s) });
  }
  fail(reason: PublicLinkFailure): void {
    if (this.state.failed) return;
    const running = [...this.state.steps].reverse().find(s => s.endedAt === undefined) ?? this.state.steps.at(-1)!;
    const at = this.now();
    this.set({ ...this.state, failed: { step: running.step, reason }, steps: this.state.steps.map(s => s.endedAt === undefined ? { ...s, endedAt: at } : s) });
  }
}

function seconds(ms: number): number { return Math.max(0, Math.floor(ms / 1000)); }
function megabytes(bytes: number): string { return (bytes / (1024 * 1024)).toFixed(1); }

/** The message text for one snapshot, at monotonic time `now`; `outcome` is the closing line once it is decided. */
export function renderPublicLinkProgress(p: PublicLinkProgress, now: number, outcome?: string): string {
  const shown = STEPS.filter(step => p.install === "download" || !["download", "verify"].includes(step))
    .filter(step => p.install !== "installed" || step !== "check");
  const end = Math.max(...p.steps.map(s => s.endedAt ?? now));
  const lines = [t(p.named ? "dashboard.progress.title_named" : "dashboard.progress.title", seconds((outcome !== undefined || p.failed ? end : now) - p.startedAt))];
  for (const step of shown) {
    const begun = p.steps.find(s => s.step === step);
    const label = `${NUMBERS[step]} ${stepLabel(step, p)}`;
    if (!begun) { lines.push(`▫️ ${label}`); continue; }
    const took = seconds((begun.endedAt ?? now) - begun.startedAt);
    if (p.failed?.step === step) lines.push(`❌ ${label} · ${t("dashboard.progress.seconds", took)} — ${t(`dashboard.progress.fail.${p.failed.reason}`)}`);
    else if (begun.endedAt !== undefined) lines.push(`✅ ${label} · ${t("dashboard.progress.seconds", took)}`);
    else lines.push(`⏳ ${label} · ${t("dashboard.progress.seconds", took)}`);
  }
  if (p.checkedVia === "tunnel-config" && !p.failed) lines.push("", t("dashboard.progress.checked_via_tunnel"));
  if (outcome) lines.push("", outcome);
  return lines.join("\n");
}

function stepLabel(step: PublicLinkStep, p: PublicLinkProgress): string {
  switch (step) {
    case "check":
      return p.install === "download" ? t("dashboard.progress.check_download", p.version ?? "") : t("dashboard.progress.check");
    case "download": {
      const d = p.download;
      if (!d) return t("dashboard.progress.download");
      const amount = d.total ? `${megabytes(d.received)} / ${megabytes(d.total)} MB` : `${megabytes(d.received)} MB`;
      if (d.fallback) return t("dashboard.progress.download_fallback", amount, t(`dashboard.progress.fallback_${d.fallback}`));
      return d.total ? t("dashboard.progress.download_of", megabytes(d.received), megabytes(d.total)) : t("dashboard.progress.download_bytes", megabytes(d.received));
    }
    default:
      return t(`dashboard.progress.${step}`);
  }
}

/**
 * Edits one message with the latest text, no more often than `minIntervalMs`: a burst of changes (download bytes)
 * becomes one edit carrying the newest. While open it refreshes every `heartbeatMs`, so the seconds move even when
 * nothing else does. One edit at a time, an unchanged text is never sent again (Telegram refuses "not modified"),
 * and two failed edits in a row stop it (the message or its token is gone). `close` waits out the edit in flight,
 * so whatever the caller writes next lands after it.
 */
export class ThrottledMessageEditor {
  private render: (() => string) | null = null;
  private lastText: string | null = null;
  private lastSentAt = Number.NEGATIVE_INFINITY;
  private inFlight: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private failures = 0;
  constructor(private readonly opts: {
    edit: (text: string) => Promise<void>;
    now: () => number;
    minIntervalMs: number;
    heartbeatMs: number;
    onError?: (err: unknown) => void;
  }) {}
  update(render: () => string): void {
    if (this.closed) return;
    this.render = render;
    this.pump();
  }
  private pump(): void {
    if (this.closed || this.inFlight || !this.render) return;
    const wait = this.lastSentAt + this.opts.minIntervalMs - this.opts.now();
    if (wait > 0) { this.arm(wait); return; }
    const text = this.render();
    if (text === this.lastText) { this.arm(this.opts.heartbeatMs); return; }
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.lastText = text;
    this.lastSentAt = this.opts.now();
    this.inFlight = this.opts.edit(text).then(
      () => { this.failures = 0; },
      err => { this.failures++; this.opts.onError?.(err); if (this.failures >= 2) this.closed = true; },
    ).finally(() => { this.inFlight = null; if (!this.closed) this.arm(this.opts.heartbeatMs); });
  }
  private arm(ms: number): void {
    if (this.closed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; this.pump(); }, Math.max(0, ms));
    this.timer.unref?.();
  }
  /** No edit after this one returns; the one in flight has settled. */
  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    await this.inFlight;
  }
}
