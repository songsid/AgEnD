/**
 * #2233: signing a backend in from the web dashboard — the dashboard side of LoginController's `web` requester.
 *
 * - Who: a signed-in admin session on the local surface (the route checks it; the controller asks again through the
 *   sink, and the watchdog below keeps asking while the sign-in runs). Never a guest, a read session or the public link.
 * - Two steps, as in chat: `check` runs the controller's pre-check and keeps its answer here, server-side, under a
 *   random id bound to the session that asked (chat keeps it in a nonce button); `begin` with that id starts the
 *   sign-in through every check again. The client never says whether a token was present.
 * - What chat sends as a link, a DM or a device code goes to the one session that started it, read back with `view`:
 *   the browser terminal's URL, the provider's URL and code, and the access token while it is unredeemed. Other admin
 *   sessions see that a sign-in is running (backend, device, phase) and may cancel it; nothing more.
 * - A sign-in whose session signs out, expires or is revoked is cancelled (WEB_LOGIN_WATCH_MS).
 */
import type { AccountIdentity } from "./claude-auth-status.js";
import { randomBytes } from "node:crypto";
import type { ChannelAdapter } from "./channel/types.js";
import type { LoginChat, LoginStartOptions, WebLoginRecovery, WebLoginSink } from "./login-controller.js";
import { LOGIN_BACKEND_ALIASES, LOGIN_FLOWS } from "./login-flows.js";
import { CHAT_PROFILE_LOGIN_BACKENDS } from "./backend/credential-profile.js";
import type { AvailabilityState } from "./backend-availability.js";
import { linkableLoginUrl } from "./login-url.js";
export { linkableLoginUrl, LOGIN_LINK_HOSTS } from "./login-url.js";

/** How long the dialog's "go ahead" stays valid after the pre-check (chat's buttons expire as stale too). */
export const WEB_LOGIN_CONFIRM_TTL_MS = 5 * 60_000;
/** How long an ended sign-in is still shown (its outcome), then it is gone. */
export const WEB_LOGIN_KEEP_ENDED_MS = 10 * 60_000;
/** How often a running sign-in checks that the session which started it is still a local admin. */
export const WEB_LOGIN_WATCH_MS = 5_000;
const MAX_LINES = 20;
const MAX_LINE_CHARS = 2000;

/** Whether the dashboard can run this sign-in (the same rule as chat's /login: a reviewed flow, profiles where chat signs them in). */
export function dashboardSignInSupported(backend: string, profile?: string | null): boolean {
  const flow = LOGIN_FLOWS[backend];
  if (!flow || flow.remoteLogin === "unsupported" || flow.noShellEscape !== true) return false;
  return !profile || CHAT_PROFILE_LOGIN_BACKENDS.has(backend);
}

/** One row of Settings → Agents' sign-in list: a backend's default login, or a credential profile one of the agents uses. */
export interface SignInTarget {
  backend: string;
  profile?: string;
  state: AvailabilityState;
  /** The dashboard can sign it in (else: `hostCommand`, run on the machine, or nothing to sign in). */
  signIn: boolean;
  hostCommand?: string;
  /** Not installed: the command that installs it. */
  install?: string;
  /** Too old: the command that installs the current version over it. */
  update?: string;
  /**
   * Which account this sign-in is (the whole e-mail address and a plan), from the host's own `claude auth status` (Claude Code) or, for Antigravity, the `id_token_email` of agy's token file
   * (an e-mail only, no plan; AGEND-113). Local administrators only: this list is never served to anyone else.
   */
  identity?: AccountIdentity;
  /** M-2825: the sign-in's file says it is over (its end date passed, or blanked after a refused refresh): reconnect it. */
  reconnect?: true;
}

export interface WebLoginRequester {
  /** The session's handle (web-session.ts): what the sign-in is bound to. */
  handle: string;
  /** Its device label, for the other sessions and the notice. */
  label: string;
}

export interface WebBackendLoginDeps {
  /** Is the session with this handle live, admin and local right now? */
  isLocalAdmin(handle: string): boolean;
  /** LoginController.start for a dashboard requester (FleetManager refuses a CLI that is not installed first). */
  start(backend: string, chat: LoginChat, opts: LoginStartOptions): Promise<string | null>;
  accessToken(sink: WebLoginSink): string | null;
  isActiveFor(sink: WebLoginSink): boolean;
  /**
   * End the sign-in this sink started (pending or running) and nothing else; true when there was one. `unopenedTerminalOnly`: only while its
   * terminal has not been opened (the controller reads that as it cancels).
   */
  cancelFor(sink: WebLoginSink, opts?: { unopenedTerminalOnly?: boolean }): Promise<boolean>;
  /** `/login cancel`: whatever sign-in or install is running — or, with `backend`, only the one on that backend (AGEND-203: windows are per backend). */
  cancel(backend?: string): Promise<string>;
  /** A sign-in started from the dashboard: said where a chat login would be seen (General, or the Log). */
  notice(info: { shown: string; label: string; handle: string }): void;
  /** The current sign-in started, changed phase or went: the pages are told to read it again (no details in the event). */
  changed?(phase?: "running" | "ended"): void;
  /**
   * Any sign-in this registry started has ended (success, failure or cancel), including one that a later one replaced or that ended before it was ever
   * published as the current one. It says nothing about what the pages show: what is known about the accounts may be out of date, that is all.
   */
  loginEnded?(): void;
  now?(): number;
}

interface Pending {
  id: string;
  backend: string;
  profile?: string;
  /** M-4298: the profile's usage-only sign-in. */
  usage?: true;
  handle: string;
  tokenPresent: boolean;
  logoutFirst: string | null;
  publicLink: boolean;
  deviceAuth: boolean;
  expiresAt: number;
}

interface Run {
  id: string;
  /** Admission order: a slower start never replaces a later one that was already shown. */
  seq: number;
  backend: string;
  profile?: string;
  /** M-4298: the profile's usage-only sign-in. */
  usage?: true;
  handle: string;
  label: string;
  startedAt: number;
  phase: "running" | "ended";
  ok: boolean | null;
  endedAt: number | null;
  hint: { url: string; code: string | null; linkable: boolean } | null;
  terminal: { url: string; ttlMinutes: number; command: string; loopback: boolean; public: boolean } | null;
  lines: string[];
  /** M-3238: what bringing the agents back did, once known (null: not yet, or a sign-in that did not succeed). */
  recovery: WebLoginRecovery | null;
  cleanupFailed: boolean;
  sink: WebLoginSink;
}

export interface WebLoginConfirm {
  id: string;
  backend: string;
  profile?: string;
  /** M-4298: the profile's usage-only sign-in. */
  usage?: true;
  tokenPresent: boolean;
  logoutFirst: string | null;
  publicLink: boolean;
  deviceAuth: boolean;
  expiresAt: number;
}

/** What one session sees of the current sign-in. The parts after `mine` are present only for the session that started it. */
export interface WebLoginView {
  id: string;
  backend: string;
  profile?: string;
  /** M-4298: the profile's usage-only sign-in. */
  usage?: true;
  phase: "running" | "ended";
  ok: boolean | null;
  startedOn: string;
  startedAt: number;
  endedAt: number | null;
  mine: boolean;
  lines?: string[];
  hint?: { url: string; code: string | null; linkable: boolean } | null;
  terminal?: { url: string; ttlMinutes: number; command: string; loopback: boolean; public: boolean } | null;
  /** The browser terminal's one-time access code, while it is unredeemed. */
  accessCode?: string | null;
  /** M-3238: after a good sign-in, what bringing its agents back did (null until known); the dialog says it in one plain line. */
  recovery?: WebLoginRecovery | null;
  /** The login process could not be confirmed closed. */
  cleanupFailed?: boolean;
}

export class WebBackendLogins {
  private readonly pending = new Map<string, Pending>();
  private run: Run | null = null;
  /** Every admitted sign-in not yet ended — starting (its listener, tunnel or cloudflared still coming) or running. */
  private readonly live = new Set<Run>();
  private seq = 0;
  private watch: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: WebBackendLoginDeps) {}

  private now(): number { return (this.deps.now ?? Date.now)(); }

  /** The pre-check: the dialog's question, or the controller's answer (a refusal, "busy", "unsupported"…). */
  async check(who: WebLoginRequester, backendArg: string, profile?: string, usage?: true): Promise<{ confirm: WebLoginConfirm } | { message: string; busy?: { backend: string } }> {
    const backend = LOGIN_BACKEND_ALIASES[backendArg.toLowerCase()] ?? backendArg.toLowerCase();
    const asked: { info: Omit<Pending, "id" | "backend" | "profile" | "usage" | "handle" | "expiresAt"> | null; busy: string | null } = { info: null, busy: null };
    const sink: WebLoginSink = {
      isAdmin: () => this.deps.isLocalAdmin(who.handle),
      confirm: info => { asked.info = info; },
      hint: () => {}, terminal: () => {}, ended: () => {},
      busy: backend => { asked.busy = backend; },
    };
    const lines: string[] = [];
    const message = await this.deps.start(backend, this.chatFor(who, sink, lines), profile !== undefined ? { profile, ...(usage ? { usage } : {}) } : {});
    if (!asked.info) return { message: message ?? lines.join("\n"), ...(asked.busy ? { busy: { backend: asked.busy } } : {}) };
    this.sweep();
    for (const [id, p] of this.pending) if (p.handle === who.handle) this.pending.delete(id);   // one question per session
    const id = randomBytes(16).toString("hex");
    const entry: Pending = { id, backend, ...(profile !== undefined ? { profile, ...(usage ? { usage } : {}) } : {}), handle: who.handle, ...asked.info, expiresAt: this.now() + WEB_LOGIN_CONFIRM_TTL_MS };
    this.pending.set(id, entry);
    const { handle: _handle, ...confirm } = entry;
    return { confirm };
  }

  /** The go-ahead for a pre-check this session was given; `tunnel` only where it offered a public link. */
  async begin(who: WebLoginRequester, confirmId: string, tunnel: boolean): Promise<{ login: WebLoginView } | { message: string; busy?: { backend: string } } | { error: "confirm_expired" | "tunnel_not_offered" }> {
    this.sweep();
    const asked = this.pending.get(confirmId);
    if (!asked || asked.handle !== who.handle) return { error: "confirm_expired" };
    if (tunnel && !asked.publicLink) return { error: "tunnel_not_offered" };
    this.pending.delete(confirmId);
    const run: Run = {
      id: randomBytes(16).toString("hex"), seq: ++this.seq, backend: asked.backend, ...(asked.profile !== undefined ? { profile: asked.profile, ...(asked.usage ? { usage: asked.usage } : {}) } : {}),
      handle: who.handle, label: who.label, startedAt: this.now(), phase: "running", ok: null, endedAt: null,
      hint: null, terminal: null, lines: [], recovery: null, cleanupFailed: false, sink: null as unknown as WebLoginSink,
    };
    const busyFor: { backend: string | null } = { backend: null };
    run.sink = {
      isAdmin: () => this.deps.isLocalAdmin(who.handle),
      confirm: () => {},
      busy: backend => { busyFor.backend = backend; },
      // S-356 (S-344 F11): what the pages show of a running sign-in (its link and code, its terminal, its lines) is pushed as it
      // arrives, so a page on the stream needs no poll of its own. Before publication, begin's own `changed` covers it; after
      // the end, `ended` and `recovered` do.
      hint: (url, code) => { run.hint = { url, code, linkable: linkableLoginUrl(run.backend, url) }; if (this.run === run) this.changed(); },
      terminal: info => { run.terminal = { ...info }; if (this.run === run) this.changed(); },
      ended: result => {
        run.phase = "ended"; run.ok = result.ok; run.endedAt = this.now(); run.cleanupFailed = !!result.cleanupFailed;
        this.live.delete(run);
        if (!this.live.size) this.stopWatch();
        // Every end forgets the accounts, whichever sign-in it was: the account behind a login may have changed. Only the sign-in the pages are
        // showing tells them it ended; one that was replaced (or never published) must not make them show the current one as over.
        this.loginEnded();
        if (this.run === run) this.changed("ended");
      },
      recovered: outcome => {
        run.recovery = { woken: [...outcome.woken], restarted: [...outcome.restarted], pending: [...outcome.pending], failed: !!outcome.failed };
        if (this.run === run) this.changed();   // the pages read it again (no phase: the sign-in had already ended)
      },
    };
    // Watched from admission, not from publication: a session revoked while its listener, tunnel or cloudflared is
    // still coming up ends its own attempt (cancelFor) — never one that replaced it.
    this.live.add(run);
    this.startWatch();
    const message = await this.deps.start(asked.backend, this.chatFor(who, run.sink, run.lines, () => { if (this.run === run && run.phase === "running") this.changed(); }), {
      skipAuthCheck: true, tokenPresent: asked.tokenPresent, ...(tunnel ? { tunnel: true } : {}),
      ...(asked.profile !== undefined ? { profile: asked.profile, ...(asked.usage ? { usage: asked.usage } : {}) } : {}),
    });
    const running = run.phase === "running" && this.deps.isActiveFor(run.sink);
    if (!running && run.phase !== "ended") {                                     // refused: nothing ran
      this.live.delete(run);
      if (!this.live.size) this.stopWatch();
      return { message: message ?? "", ...(busyFor.backend ? { busy: { backend: busyFor.backend } } : {}) };
    }
    if (message && !running) pushLine(run.lines, message);                       // ended while starting: why
    // A start that took longer than a later one (its listener held, then cancelled) never replaces what that one shows.
    if (this.run && this.run.seq > run.seq) return running ? { login: this.viewOf(run, who.handle) } : { message: message ?? run.lines.join("\n") };
    this.run = run;
    this.changed(run.phase);
    if (running) {
      try { this.deps.notice({ shown: asked.usage && asked.profile ? `${asked.backend} (${asked.profile}, usage)` : asked.profile ? `${asked.backend} (${asked.profile})` : asked.backend, label: who.label, handle: who.handle }); } catch { /* a notice never stops a sign-in */ }
    }
    return { login: this.viewOf(run, who.handle) };
  }

  /** The current sign-in as this session may see it, or null. */
  view(viewerHandle: string): WebLoginView | null {
    const run = this.run;
    if (!run) return null;
    if (run.phase === "ended" && run.endedAt !== null && this.now() - run.endedAt > WEB_LOGIN_KEEP_ENDED_MS) { this.run = null; return null; }
    return this.viewOf(run, viewerHandle);
  }

  /** Any local admin may stop it (it only takes something away); a chat-started sign-in or install included. */
  cancel(backend?: string): Promise<string> { return this.deps.cancel(backend); }

  /**
   * #3321 review: the dialog's own Close, for the one sign-in it was closed on — never "whatever is current". It ends run `runId` only when that run is
   * still running, was started by this very session (still a local admin), and its terminal has not been opened (its access code is unredeemed, read as the
   * cancel starts). A run that ended, or was replaced by another admin's, or whose terminal someone opened since the page read it, is left alone and
   * the answer says nothing was cancelled. The explicit "Cancel sign-in" button is `cancel()` above, unchanged.
   */
  async closeRun(who: WebLoginRequester, runId: string): Promise<{ cancelled: boolean }> {
    const run = [...this.live].find(r => r.id === runId);
    if (!run || run.phase !== "running") return { cancelled: false };
    if (run.handle !== who.handle || !this.deps.isLocalAdmin(who.handle)) return { cancelled: false };
    return { cancelled: await this.deps.cancelFor(run.sink, { unopenedTerminalOnly: true }) };
  }

  dispose(): void { this.stopWatch(); this.pending.clear(); this.live.clear(); }

  private viewOf(run: Run, viewerHandle: string): WebLoginView {
    const mine = run.handle === viewerHandle && this.deps.isLocalAdmin(viewerHandle);
    const base: WebLoginView = {
      id: run.id, backend: run.backend, ...(run.profile !== undefined ? { profile: run.profile, ...(run.usage ? { usage: run.usage } : {}) } : {}), phase: run.phase, ok: run.ok,
      startedOn: run.label, startedAt: run.startedAt, endedAt: run.endedAt, mine,
    };
    if (!mine) return base;
    const running = run.phase === "running" && this.deps.isActiveFor(run.sink);
    return {
      ...base, lines: [...run.lines], hint: running ? run.hint : null, terminal: running ? run.terminal : null,
      accessCode: running && run.terminal ? this.deps.accessToken(run.sink) : null, recovery: run.recovery, cleanupFailed: run.cleanupFailed,
    };
  }

  private loginEnded(): void { try { this.deps.loginEnded?.(); } catch { /* a cache of what is known about accounts never stops a sign-in */ } }
  private changed(phase?: "running" | "ended"): void { try { this.deps.changed?.(phase); } catch { /* the pages read it on their own next time */ } }

  private chatFor(who: WebLoginRequester, sink: WebLoginSink, lines: string[], onLine?: () => void): LoginChat {
    // The status lines chat would post (done, recovery, a download notice) — this sign-in's own, shown to its session.
    const adapter = {
      type: "web", id: "web",
      sendText: async (_chatId: string, text: string) => { pushLine(lines, text); onLine?.(); return { chatId: "web", messageId: randomBytes(6).toString("hex") }; },
    } as unknown as ChannelAdapter;
    return { adapter, adapterId: "web", chatId: "web", userId: `web:${who.handle}`, web: sink };
  }

  private sweep(): void {
    const now = this.now();
    for (const [id, p] of this.pending) if (p.expiresAt <= now) this.pending.delete(id);
  }

  private startWatch(): void {
    if (this.watch) return;
    this.watch = setInterval(() => {
      for (const run of [...this.live]) {
        if (this.deps.isLocalAdmin(run.handle)) continue;
        // The session that holds the code is gone (signed out, expired, revoked): its own sign-in goes with it.
        this.live.delete(run);
        void this.deps.cancelFor(run.sink).catch(() => false);
      }
      if (!this.live.size) this.stopWatch();
    }, WEB_LOGIN_WATCH_MS);
    this.watch.unref?.();
  }

  private stopWatch(): void {
    if (this.watch) { clearInterval(this.watch); this.watch = null; }
  }
}

function pushLine(lines: string[], text: string): void {
  lines.push(text.length > MAX_LINE_CHARS ? `${text.slice(0, MAX_LINE_CHARS - 1)}…` : text);
  if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
}
