import { isDefaultUsageTarget } from "./usage/default-usage-target.js";
/**
 * #3212: dashboard sign-in for a NAMED account (credential profile) on this host — the same controls as the default account's (#2599 `StructuredSignIn`: press
 * Sign in, open the provider's page, paste the code back), instead of the old web-terminal flow (a temporary public link, a terminal page, a one-time access code).
 *
 * It is `StructuredSignIn` with one more fact — which profile — and the host's own `LoginWindowLock`, so a named account's sign-in is exclusive with every other
 * credential writer on this host (the default account's sign-in, chat's `/login`, an install, a logout, a Keep-alive renewal). It owns:
 *  - one sign-in at a time on the host (the lock is host-wide whatever this says);
 *  - the name check, before anything starts (`structuredSignInProfileEnvironment` repeats it where the folder is made — the transport is never trusted with a name);
 *  - a snapshot in the shape the sign-in cards already read (`selected`, `pending`, `states`, `login`), plus which account it is for. It is NOT the default account's
 *    checklist: nothing here is written to the pending list, so signing a named account in never marks the default one done or "Needs you".
 *
 * Never kept or logged here: a sign-in URL, a code, the CLI's output or an e-mail address. The view carries the URL to the one admin session that started the sign-in.
 */
import { StructuredSignIn, structuredSignInSupported, type SignInAction, type StructuredBackend, type StructuredSignInTransport, type StructuredSignInView } from "./structured-signin.js";
import { LoginWindowLock } from "./login-window-lock.js";
import type { AuthCheckResult } from "./login-flows.js";
import { isCredentialProfileName } from "./backend/credential-profile.js";
import { STRUCTURED_PROFILE_BACKENDS } from "./structured-signin-transport.js";

export type KnownAccount = "exists" | "configured" | "unknown";
/**
 * `usage` (M-4464): the profile's usage-only Claude sign-in (claude-usage-signin.ts) — its own folder, never the profile's own login, so a setup-token the agents use
 * stays as it is. The same controls (open the page, paste the code back) as a named account's, instead of M-4298's web-terminal window.
 */
export interface ProfileSignInTarget { backend: string; profile: string; usage?: true }
export interface ProfileSignInSnapshot {
  usageRenewalNeeded?: true;
  selected: [StructuredBackend];
  pending: StructuredBackend[];
  skipped: [];
  states: Partial<Record<StructuredBackend, AuthCheckResult | "not_installed">>;
  login: StructuredSignInView | null;
  ready: boolean;
  /** Which account this is (an older page ignores it). */
  target: ProfileSignInTarget;
  /** Only in the answer to a start that CREATED a run: that run's id. A start that joined a run already there carries none — nobody may end it as "mine". */
  started?: string;
}
export interface ProfileSignInDeps {
  defaultUsageView?(profile: string): { connected: boolean; renewalPending?: true; ended?: true };
  /** The signed-in local admin session is still the one that asked. */
  allowed?(backend:string,profile:string,usage:boolean):boolean;
  /** M-4464 (review): something else holds this login right now (the usage sign-in's Disconnect, until its folder is gone): a start is refused as busy. */
  busy?(backend: string, profile: string, usage: boolean): boolean;
  current(owner: object): boolean;
  /** The host's own login window: the one every credential writer shares. */
  lock: LoginWindowLock;
  installed(backend: StructuredBackend): Promise<boolean>;
  /**
   * What this name is: an account that exists with exactly this spelling (its folder, made by Add); a name only the configuration refers to (an agent, a room or the fleet default
   * names it) whose folder is not there yet; or neither. Pure: it creates nothing.
   */
  known(backend: StructuredBackend, profile: string, usage: boolean): KnownAccount;
  /** Make the folder of a name the configuration refers to, through Add's own path and all of Add's checks (`exists`, `case_clash`, `unsafe_root`). False: refused. */
  add(backend: StructuredBackend, profile: string): boolean;
  /** A token-free probe of THIS account's login (its folder's variable), never the default one's. */
  checkAuth(backend: StructuredBackend, profile: string, usage: boolean): Promise<AuthCheckResult>;
  /**
   * AGEND-119: for a CLI told its account by an argument (Antigravity), whether the account's sign-in is kept in its own folder — checked before a login command runs (StructuredSignInDeps.isolated).
   * Absent: a CLI that moves its home with a variable, which needs no check.
   */
  isolated?(backend: StructuredBackend, profile: string): Promise<boolean>;
  /** The dedicated PTY for one attempt, given the target (so it can be built for that profile's folder). */
  transport(target: ProfileSignInTarget): StructuredSignInTransport;
  /** Safe event only: a backend, a profile NAME, a phase and a fixed reason. Never a URL, code, output or e-mail. */
  changed?(event: { backend: StructuredBackend; profile: string; usage?: true; phase: string; reason?: string }, owner: object, launched: boolean): void;
}
type Run = { owner: object; target: ProfileSignInTarget & { backend: StructuredBackend }; session: StructuredSignIn };
type Target = ProfileSignInTarget & { backend: StructuredBackend };

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const keyOf = (target: ProfileSignInTarget): string => `${target.backend}\0${target.profile.toLowerCase()}${target.usage === true ? "\0usage" : ""}`;
/** The same sign-in: backend, profile (as Add compares it) and whether it is the usage sign-in. */
const sameTarget = (a: ProfileSignInTarget, b: ProfileSignInTarget): boolean => a.backend === b.backend && same(a.profile, b.profile) && (a.usage === true) === (b.usage === true);
const shape = (target: ProfileSignInTarget): ProfileSignInTarget => ({ backend: target.backend, profile: target.profile, ...(target.usage === true ? { usage: true as const } : {}) });

export class ProfileSignIns {
  private run: Run | null = null;
  private closed = false;
  /** What the last probe said, by account; dropped when a run on it ends and when asked to read again (one probe per poll would be a process a second). */
  private readonly states = new Map<string, AuthCheckResult | "not_installed">();
  private reading: Promise<void> | null = null;
  /** M-4464 (Prism P2): bumped by `forget`, so a probe that began before it cannot put back what it found. */
  private readonly generations = new Map<string, number>();

  constructor(private readonly deps: ProfileSignInDeps) {}

  private current(owner: object): boolean { return !this.closed && this.deps.current(owner); }
  private terminal(run: Run | null): boolean {
    if (!run) return true;
    const view = run.session.view(run.owner);
    // A parser may report failed before its async cleanup finishes. Only the final safe reason (or done) proves that finish has settled the writer.
    return view.phase === "done" || (view.phase === "failed" && !!view.reason);
  }
  private cleanupFailed(run: Run | null): boolean { return !!run && run.session.view(run.owner).reason === "cleanup_failed"; }
  private valid(target: ProfileSignInTarget): asserts target is ProfileSignInTarget & { backend: StructuredBackend } {
    if (!target || typeof target.backend !== "string" || typeof target.profile !== "string" || !structuredSignInSupported(target.backend)
      || !STRUCTURED_PROFILE_BACKENDS.has(target.backend) || !(isCredentialProfileName(target.profile) || (target.usage === true && isDefaultUsageTarget(target.profile)))
      || (target.usage !== undefined && (target.usage !== true || target.backend !== "claude-code"))) throw new Error("invalid_signin_target");
  }

  /**
   * Refused before anything is read or reserved when this is not an account — neither one Add made nor a name the configuration refers to — or is one spelled differently
   * (a sign-in never makes a folder of its own accord). A configured name with no folder yet is let through: `begin` makes it through Add's path just before the sign-in starts.
   */
  private account(target: Target): "exists" | "configured" {
    const kind = this.deps.known(target.backend, target.profile, target.usage === true);
    if (kind === "unknown") throw new Error("signin_profile_unknown");
    return kind;
  }

  /** The probe, once at a time per account, cached until `force`. A probe that throws is "unknown", never a dead end. */
  private async read(owner: object, target: Target, force: boolean): Promise<void> {
    const key = keyOf(target);
    while (this.reading) await this.reading;   // one probe at a time on the host; a poll that waited then sees what the one before it found
    if (!force && this.states.has(key)) return;
    const generation = this.generations.get(key) ?? 0;
    const mine = (async () => {
      let state: AuthCheckResult | "not_installed";
      try {
        if (!(await this.deps.installed(target.backend))) state = "not_installed";
        // While this account's own sign-in writes, its login is mid-change: say nothing rather than a half-written answer.
        else if (this.run && !this.terminal(this.run) && sameTarget(this.run.target, target)) state = "unknown";
        else state = await this.deps.checkAuth(target.backend, target.profile, target.usage === true);
      } catch { state = "unknown"; }
      if (this.current(owner) && (this.generations.get(key) ?? 0) === generation) this.states.set(key, state);
    })().finally(() => { if (this.reading === mine) this.reading = null; });
    this.reading = mine;
    await mine;
  }

  snapshot(owner: object, target: ProfileSignInTarget): ProfileSignInSnapshot {
    if (!this.current(owner)) throw new Error("signin_session_expired");
    this.valid(target);
    const run = this.run && sameTarget(this.run.target, target) ? this.run : null;
    const login = run?.session.view(owner) ?? null;
    // After a finished sign-in the account is signed in, whatever an older probe said.
    const known = this.states.get(keyOf(target)) ?? "unknown";
    // A CLI probe (even a cached successful login) cannot vouch for a
    // usable Default usage grant. Recheck its dates on each dialog poll.
    const usage = target.usage && isDefaultUsageTarget(target.profile) && this.terminal(run) && known !== "not_installed"
      ? this.deps.defaultUsageView?.(target.profile) : undefined;
    const state = usage && !usage.connected ? "invalid" : login?.phase === "done" ? "valid" : known;
    // `ready` is what the cards turn into "You can continue": here, only once the account is signed in and no attempt is in flight (as the default account's, whose
    // `ready` is "nothing is pending"), not merely because nothing is running.
    return { selected: [target.backend], pending: state === "valid" ? [] : [target.backend], skipped: [], states: { [target.backend]: state },
      ...(usage && (usage.renewalPending || usage.ended) ? { usageRenewalNeeded: true as const } : {}),
      login: usage && !usage.connected && login?.phase === "done" ? null : login, ready: this.terminal(run) && state === "valid", target: shape(target) };
  }
  /** What the page polls (GET): the snapshot, reading the account's state first when it has not been read since the last change. */
  async refresh(owner: object, target: ProfileSignInTarget, force = false): Promise<ProfileSignInSnapshot> {
    if (!this.current(owner)) throw new Error("signin_session_expired");
    this.valid(target);
    if (this.account(target) === "configured") {
      // No folder yet, so no login to read: not signed in (or not installed). Reading never makes the folder; pressing Sign in does.
      let state: AuthCheckResult | "not_installed" = "invalid";
      try { if (!(await this.deps.installed(target.backend))) state = "not_installed"; } catch { state = "unknown"; }
      if (this.current(owner)) this.states.set(keyOf(target), state);
      return this.snapshot(owner, target);
    }
    await this.read(owner, target, force);
    return this.snapshot(owner, target);
  }

  async begin(owner: object, target: ProfileSignInTarget, relogin = false): Promise<ProfileSignInSnapshot> {
    if (!this.current(owner)) throw new Error("signin_session_expired");
    this.valid(target);
    const usage = target.usage === true;
    if(this.deps.allowed?.(target.backend,target.profile,usage)===false)throw new Error(usage?"signin_profile_unknown":"signin_managed_credentials");
    const kind = this.account(target);
    if (this.deps.busy?.(target.backend, target.profile, usage)) throw new Error("signin_busy");
    const previous = this.run;
    if (this.cleanupFailed(previous)) throw new Error("signin_cleanup_failed");
    if (previous && !this.terminal(previous)) {
      if (previous.owner === owner && sameTarget(previous.target, target)) return this.snapshot(owner, target);   // a refresh or a double click joins
      throw new Error("signin_busy");
    }
    const key = keyOf(target);
    const session: StructuredSignIn = new StructuredSignIn(target.backend, owner, {
      lock: this.deps.lock, current: () => this.current(owner)&&this.deps.allowed?.(target.backend,target.profile,usage)!==false, transport: this.deps.transport(shape(target)), profile: target.profile,
      checkAuth: () => this.deps.checkAuth(target.backend, target.profile, usage),
      ...(this.deps.isolated ? { isolated: () => this.deps.isolated!(target.backend, target.profile) } : {}),
      changed: event => {
        if (event.phase === "done" || (event.phase === "failed" && event.reason)) {
          // Done: signed in. Failed or cancelled: what it was before is not known any more — the next read probes again.
          if (this.current(owner) && this.run?.session === session) { if (event.phase === "done") this.states.set(key, "valid"); else this.states.delete(key); }
        }
        this.deps.changed?.({ backend: target.backend, profile: target.profile, ...(usage ? { usage: true as const } : {}), phase: event.phase, ...(event.reason ? { reason: event.reason } : {}) }, owner, session.launched);
      },
    });
    const run: Run = { session, owner, target: shape(target) as Target };
    this.run = run;   // reserved before the awaits
    this.states.delete(key);
    let installed: boolean;
    try { installed = await this.deps.installed(target.backend); } catch { installed = false; }
    if (!this.current(owner) || this.run !== run) { await session.cancel(); throw new Error("signin_session_expired"); }
    if (!installed) { await session.cancel(); this.states.set(key, "not_installed"); return this.snapshot(owner, target); }
    if (kind === "configured" && !usage) {
      // The configuration names this account but Add has not made it: made here, through Add's own checks, so the person's Sign in is still one step. Anything Add refuses stays refused.
      let added = false;
      try { added = this.deps.add(target.backend, target.profile); } catch { added = false; }
      if (!added && this.deps.known(target.backend, target.profile, false) !== "exists") { await session.cancel(); throw new Error("signin_profile_unknown"); }
    }
    await session.start(relogin);
    return { ...this.snapshot(owner, target), started: session.view(owner).id };
  }
  async input(owner: object, target: ProfileSignInTarget, id: string, revision: number, action: SignInAction): Promise<ProfileSignInSnapshot> {
    this.valid(target);
    const run = this.run;
    if (!this.current(owner) || !run || run.owner !== owner || !sameTarget(run.target, target)) throw new Error("signin_session_expired");
    const result = await run.session.action(owner, id, revision, action);
    if (result !== "accepted") throw new Error(`signin_action_${result}`);
    return this.snapshot(owner, target);
  }
  /**
   * End this admin session's own sign-in of this account. `id` (the run's id, which only the session that started it sees): with it, only that exact run is ended — a dialog
   * that closes sends the id of the run it started, so a second session's or a second tab's dialog closing never ends a run it did not start. Another session's run, or a
   * stale id, is left running.
   */
  async cancel(owner: object, target: ProfileSignInTarget, id?: string): Promise<ProfileSignInSnapshot> {
    if (!this.current(owner)) throw new Error("signin_session_expired");
    this.valid(target);
    const run = this.run;
    if (run && run.owner === owner && sameTarget(run.target, target) && (id === undefined || run.session.view(owner).id === id)) {
      await run.session.cancel();
      if (this.cleanupFailed(run)) throw new Error("signin_cleanup_failed");
    }
    return this.snapshot(owner, target);
  }
  /**
   * End whatever sign-in this runs, whoever started it (`/login cancel`, "Cancel sign-in and remove"). Resolves to the account it was for, null when there was none;
   * false in `confirmed` means the CLI could not be shown gone (its slot stays reserved).
   */
  async cancelActive(): Promise<{ target: ProfileSignInTarget; confirmed: boolean } | null> {
    const run = this.run;
    if (!run || (this.terminal(run) && !this.cleanupFailed(run))) return null;
    await run.session.cancel();
    return { target: { ...run.target }, confirmed: !this.cleanupFailed(run) };
  }
  /**
   * #3321 review: end the running sign-in of exactly this account (`backend`, and `profile` compared as Remove compares it: case-insensitively) — what Remove's
   * "Cancel sign-in and remove" asks for — and nothing else: another account's sign-in is left alone. True when there was one to end (a child that could not be
   * shown gone is tried again; `signingIn` still says so afterwards, and Remove refuses on it).
   */
  async cancelAccount(backend: string, profile: string): Promise<boolean> {
    const run = this.run;
    if (!run || (this.terminal(run) && !this.cleanupFailed(run)) || run.target.backend !== backend || !same(run.target.profile, profile)) return false;
    await run.session.cancel();
    return true;
  }
  /**
   * M-4464 (Prism P2): this login was removed outside a sign-in (the usage sign-in's Disconnect): what was read about it and a finished run on it (whose "done"
   * would still say signed in) are dropped, and a probe already under way cannot put its answer back. Only this target: the account's own login (or its usage
   * one) is left as it is. A run still going, or one whose child was not shown gone, is kept (it holds the window; its own end says what happened).
   */
  forget(target: ProfileSignInTarget): void {
    this.valid(target);
    const key = keyOf(target);
    this.generations.set(key, (this.generations.get(key) ?? 0) + 1);
    this.states.delete(key);
    const run = this.run;
    if (run && sameTarget(run.target, target) && this.terminal(run) && !this.cleanupFailed(run)) this.run = null;
  }
  /** Whether a sign-in for this account is running (Remove and Sign out refuse while it is), or its child was not shown gone. */
  signingIn(backend: string, profile: string): boolean {
    const run = this.run;
    return !!run && (!this.terminal(run) || this.cleanupFailed(run)) && run.target.backend === backend && same(run.target.profile, profile);
  }
  /** The account being signed in, if any (null once it ended). */
  get active(): ProfileSignInTarget | null { return this.run && !this.terminal(this.run) ? { ...this.run.target } : null; }
  /** False means a credential writer may still exist: the caller must not hand over. */
  async close(): Promise<boolean> {
    this.closed = true;
    const run = this.run;
    if (run) await run.session.cancel();
    return !this.cleanupFailed(run);
  }
}
