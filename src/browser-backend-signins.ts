/** Shared pre-fleet/dashboard orchestration. Contains no fleet or HTTP authority. */
import { StructuredSignIn, structuredSignInSupported, type StructuredBackend,
  type SignInAction, type StructuredSignInTransport, type StructuredSignInView } from "./structured-signin.js";
import { LoginWindowLock } from "./login-window-lock.js";
import type { AuthCheckResult } from "./login-flows.js";
import { ONBOARDING_BROWSER_BACKENDS, ONBOARDING_CONSOLE_BACKENDS, onboardingBackends, readPendingBackendSignIns, writePendingBackendSignIns,
  type OnboardingBackend, type PendingBackendSignIns } from "./backend-signin-pending.js";

export interface BrowserBackendSignInDeps {
  dataDir: string;
  selected?: readonly OnboardingBackend[];
  allowed?(backend:string):boolean;
  current(owner: object): boolean;
  installed(): Promise<readonly string[]>;
  /** Agent authentication can satisfy the checklist without proving subscription sign-in. */
  checkClaudeAgentAuth?(): Promise<AuthCheckResult>;
  checkAuth(backend: StructuredBackend): Promise<AuthCheckResult>;
  /** The sign-in check of a CLI the page names only the console command for (cli-registry.ts: `host.firstRunSignIn` with mode "console"). */
  checkConsoleAuth?(backend: OnboardingBackend): Promise<AuthCheckResult>;
  transport(backend: StructuredBackend): StructuredSignInTransport;
  /**
   * This instance serves Settings → Accounts: it may START any CLI whose registry spec says `host.structuredSignIn`, including one the first-run page only names the console command for
   * (`host.firstRunSignIn.mode === "console"`: Antigravity, `agy acp --login`). The first-run page's own instance does not set it, so there such a CLI stays "console only", as #2599
   * left it; `refresh` reads its state through `checkConsoleAuth` either way.
   */
  accountsPage?: boolean;
  lock?: LoginWindowLock;
  changed?(event: { backend: StructuredBackend; phase: string; reason?: string }, owner: object, launched: boolean): void;
  /** M-4274: the saved checklist lost a CLI (dismiss): what reads it (Needs you) reads it again. */
  checklistChanged?(): void;
}
export interface BrowserBackendSignInSnapshot {
  selected: OnboardingBackend[];
  pending: OnboardingBackend[];
  skipped: OnboardingBackend[];
  states: Partial<Record<OnboardingBackend, AuthCheckResult | "console_only" | "not_installed">>;
  claudeAgentOnly?: true;
  login: StructuredSignInView | null;
  ready: boolean;
  /** The selected CLIs the first-run list only names the console command for (cli-registry.ts: `host.firstRunSignIn.mode === "console"`); the page draws no Sign in for them there. */
  console: OnboardingBackend[];
  /** Only in the answer to a start that CREATED a run: that run's id. A start that joined a run already there (another tab's, a double click) carries none — nobody may end it as "mine". */
  started?: string;
}
type Run = { owner: object; backend: StructuredBackend; session: StructuredSignIn };

export class BrowserBackendSignIns {
  private record: PendingBackendSignIns;
  private readonly skipped = new Set<OnboardingBackend>();
  private readonly states: BrowserBackendSignInSnapshot["states"] = {};
  private readonly lock: LoginWindowLock;
  private run: Run | null = null;
  private closed = false;
  private refreshInFlight: Promise<void> | null = null;
  private refreshed = false;
  private claudeAgentOnly = false;
  private checklistRevision = 0;

  constructor(private readonly deps: BrowserBackendSignInDeps) {
    const old = readPendingBackendSignIns(deps.dataDir);
    const selected = onboardingBackends(deps.selected ? [...deps.selected] : old.selected);
    if (!selected) throw new Error("invalid_signin_checklist");
    // Probes, not an old record, decide which credentials can be reused.
    this.record = { version: 1, selected, pending: [...selected] };
    this.lock = deps.lock ?? new LoginWindowLock();
  }
  private current(owner: object): boolean { return !this.closed && this.deps.current(owner); }
  private terminal(run: Run | null): boolean {
    if (!run) return true;
    const view = run.session.view(run.owner);
    // A parser may report failed before its async cleanup finishes. Only the
    // final safe reason (or done) proves that finish has settled the writer.
    return view.phase === "done" || (view.phase === "failed" && !!view.reason);
  }
  get activeBackend(): StructuredBackend | null { return this.run && !this.terminal(this.run) ? this.run.backend : null; }
  private loginMayWrite(backend: OnboardingBackend): boolean {
    return this.lock.heldFor(backend) !== null || (this.run?.backend === backend
      && (!this.terminal(this.run) || this.run.session.view(this.run.owner).reason === "cleanup_failed"));
  }
  get ready(): boolean {
    return this.terminal(this.run) && this.run?.session.view(this.run.owner).reason !== "cleanup_failed"
      && this.record.pending.every(backend => this.skipped.has(backend));
  }
  private persist(): void { writePendingBackendSignIns(this.deps.dataDir, this.record); }
  snapshot(owner: object): BrowserBackendSignInSnapshot {
    if (!this.current(owner)) throw new Error("signin_session_expired");
    return { selected: [...this.record.selected], pending: [...this.record.pending], skipped: [...this.skipped],
      ...(this.claudeAgentOnly ? { claudeAgentOnly: true as const } : {}), states: { ...this.states }, login: this.run?.session.view(owner) ?? null, ready: this.ready,
      console: this.record.selected.filter(backend => (ONBOARDING_CONSOLE_BACKENDS as readonly string[]).includes(backend)) };
  }
  async refresh(owner: object, force = false): Promise<BrowserBackendSignInSnapshot> {
    if (!this.current(owner)) throw new Error("signin_session_expired");
    do {
      if ((!this.refreshed || force) && !this.refreshInFlight) {
        const revision = this.checklistRevision, selected = [...this.record.selected];
        const current = () => this.current(owner) && revision === this.checklistRevision;
        this.refreshInFlight = (async () => {
          const installed = await this.deps.installed();
          if (!current()) return;
          const checked: BrowserBackendSignInSnapshot["states"] = {};
          for (const backend of selected) {
            const status = !installed.includes(backend) ? "not_installed" : this.loginMayWrite(backend) ? "unknown"
              : (ONBOARDING_BROWSER_BACKENDS as readonly string[]).includes(backend) ? await this.deps.checkAuth(backend as StructuredBackend)
              : await this.deps.checkConsoleAuth?.(backend) === "valid" ? "valid" : "console_only";
            if (!current()) return;
            checked[backend] = status;
          }
          const agentOnly = checked["claude-code"] === "unknown" && this.run?.backend === "claude-code" && !this.terminal(this.run)
            ? this.claudeAgentOnly
            : checked["claude-code"] === "invalid" && await this.deps.checkClaudeAgentAuth?.() === "valid";
          if (!current()) return;
          this.claudeAgentOnly = agentOnly;
          if (agentOnly) checked["claude-code"] = "valid";
          // Publish the whole scan only while it still owns this checklist.
          const prevPending = this.record.pending;
          Object.assign(this.states, checked);
          this.record.pending = selected.filter(backend => checked[backend] !== "valid");
          this.persist(); this.refreshed = true;
          if (prevPending.length !== this.record.pending.length || prevPending.some((backend, i) => backend !== this.record.pending[i])) {
            this.deps.checklistChanged?.();
          }
        })().finally(() => { this.refreshInFlight = null; });
      }
      force = false;
      await this.refreshInFlight;
      if (!this.current(owner)) throw new Error("signin_session_expired");
      // A select or completed login superseded the scan: join one fresh scan.
    } while (!this.refreshed);
    return this.snapshot(owner);
  }
  async select(owner: object, values: unknown): Promise<BrowserBackendSignInSnapshot> {
    if (!this.current(owner)) throw new Error("signin_session_expired");
    const selected = onboardingBackends(values);
    if (!selected) throw new Error("invalid_signin_checklist");
    if (this.run && !selected.includes(this.run.backend)) await this.cancel(owner);
    if (!this.current(owner)) throw new Error("signin_session_expired");
    this.checklistRevision++;
    for (const backend of this.record.selected) if (!selected.includes(backend)) delete this.states[backend];
    const prior = this.record.selected;
    this.record = { version: 1, selected, pending: selected.filter(backend => !prior.includes(backend) || this.record.pending.includes(backend)) };
    this.persist(); this.refreshed = false;
    return this.refresh(owner);
  }
  async begin(owner: object, requested: string, relogin = false): Promise<BrowserBackendSignInSnapshot> {
    if (!this.current(owner)) throw new Error("signin_session_expired");
    // A CLI the first-run page offers as controls can be started from it; one it only names the console command for (registry: `host.firstRunSignIn.mode`) only where the host serves Settings → Accounts.
    const offered = (ONBOARDING_BROWSER_BACKENDS as readonly string[]).includes(requested) || (this.deps.accountsPage === true && structuredSignInSupported(requested));
    if (!offered || !this.record.selected.includes(requested as OnboardingBackend)) throw new Error("signin_console_only");
    const backend = requested as OnboardingBackend & StructuredBackend;
    if(this.deps.allowed?.(backend)===false)throw new Error("signin_managed_credentials");
    if (this.run?.session.view(this.run.owner).reason === "cleanup_failed") throw new Error("signin_cleanup_failed");
    if (this.run && !this.terminal(this.run)) return this.snapshot(owner); // refresh/double click joins
    const session = new StructuredSignIn(backend, owner, {
      lock: this.lock, current: () => this.current(owner)&&this.deps.allowed?.(backend)!==false, transport: this.deps.transport(backend),
      checkAuth: () => this.deps.checkAuth(backend),
      changed: event => {
        if ((event.phase === "done" || (event.phase === "failed" && event.reason))
          && this.current(owner) && this.run?.session === session) {
          this.checklistRevision++; this.refreshed = false;
          if (backend === "claude-code" && event.phase === "done") this.claudeAgentOnly = false;
          this.states[backend] = event.phase === "done" ? "valid" : "unknown";
          this.record.pending = event.phase === "done" || (backend === "claude-code" && this.claudeAgentOnly) ? this.record.pending.filter(value => value !== backend)
            : [...new Set([...this.record.pending, backend])];
          this.persist();
        }
        this.deps.changed?.(event, owner, session.launched);
      },
    });
    const run: Run = { session, owner, backend }; this.run = run; // reserve before the installed await
    this.checklistRevision++; this.refreshed = false;
    if (!(backend === "claude-code" && this.claudeAgentOnly)) this.record.pending = [...new Set([...this.record.pending, backend])];
    this.skipped.delete(backend); this.persist();
    const installed = await this.deps.installed();
    if (!this.current(owner) || this.run !== run) { await session.cancel(); throw new Error("signin_session_expired"); }
    if (!installed.includes(backend)) { await session.cancel(); this.states[backend] = "not_installed"; return this.snapshot(owner); }
    await session.start(relogin);
    return { ...this.snapshot(owner), started: session.view(owner).id };
  }
  async input(owner: object, id: string, revision: number, action: SignInAction): Promise<BrowserBackendSignInSnapshot> {
    if (!this.current(owner) || !this.run || this.run.owner !== owner) throw new Error("signin_session_expired");
    const result = await this.run.session.action(owner, id, revision, action);
    if (result !== "accepted") throw new Error(`signin_action_${result}`);
    return this.snapshot(owner);
  }
  /**
   * `id` (AGEND-203): only the run with that id — a dialog that is closed ends the run IT started, never one another tab began since.
   * `backend` (AGEND-215): only a run on that backend — a dialog that has no run id of its own (it never started one) still never ends another backend's.
   */
  async cancel(owner: object, id?: string, backend?: string): Promise<BrowserBackendSignInSnapshot> {
    if (!this.current(owner)) throw new Error("signin_session_expired");
    const run = this.run;
    if (run && (id === undefined || run.session.view(run.owner).id === id) && (backend === undefined || run.backend === backend)) await run.session.cancel();
    if (run?.session.view(owner).reason === "cleanup_failed") throw new Error("signin_cleanup_failed");
    return this.snapshot(owner);
  }
  async skip(owner: object, backend: string): Promise<BrowserBackendSignInSnapshot> {
    if (!this.current(owner) || !this.record.selected.includes(backend as OnboardingBackend)) throw new Error("invalid_signin_checklist");
    if (this.run?.backend === backend) await this.cancel(owner);
    if (!this.current(owner)) throw new Error("signin_session_expired");
    this.skipped.add(backend as OnboardingBackend); this.persist();
    return this.snapshot(owner);
  }
  /**
   * M-4274: the person won't use this CLI. Unlike skip (this page only), it leaves the saved checklist, `selected` and `pending` both, so Needs you
   * stops asking after a restart too. Signing it in later from Settings → Accounts selects it again (that dialog adds what it signs in).
   */
  async dismiss(owner: object, backend: string): Promise<BrowserBackendSignInSnapshot> {
    if (!this.current(owner) || !this.record.selected.includes(backend as OnboardingBackend)) throw new Error("invalid_signin_checklist");
    if (this.run?.backend === backend) await this.cancel(owner);
    if (!this.current(owner)) throw new Error("signin_session_expired");
    if (!this.record.selected.includes(backend as OnboardingBackend)) throw new Error("invalid_signin_checklist");   // gone while its sign-in ended
    // Another sign-in of this CLI started while the last one was ending: it is not dismissed under a running writer.
    if (this.run?.backend === backend && !this.terminal(this.run)) throw new Error("signin_busy");
    const selected = this.record.selected.filter(b => b !== backend);
    // Before the first scan, pending in memory is every selected CLI (probes decide): the file keeps what it said about the others, and so does
    // this list from now on, so a later add or select before the scan ends does not write the provisional one back.
    const saved = this.refreshed ? null : readPendingBackendSignIns(this.deps.dataDir);
    const pending = saved ? selected.filter(b => !saved.selected.includes(b) || saved.pending.includes(b)) : this.record.pending.filter(b => b !== backend);
    // Written first: a write that fails changes nothing, here or on disk, and the person can try again.
    writePendingBackendSignIns(this.deps.dataDir, { version: 1, selected, pending });
    this.checklistRevision++;   // a scan in flight read the old list: it must not write the backend back
    this.record = { version: 1, selected, pending };
    delete this.states[backend as OnboardingBackend]; this.skipped.delete(backend as OnboardingBackend);
    this.deps.checklistChanged?.();
    return this.snapshot(owner);
  }
  /**
   * M-4274: Settings → Accounts' Sign in dialog adds the CLIs it signs in to what is selected NOW, so a tab that read the list before another tab's
   * dismiss cannot put that CLI back by sending its whole old list.
   */
  async add(owner: object, values: unknown): Promise<BrowserBackendSignInSnapshot> {
    if (!this.current(owner)) throw new Error("signin_session_expired");
    const added = onboardingBackends(values);
    if (!added) throw new Error("invalid_signin_checklist");
    return this.select(owner, [...new Set([...this.record.selected, ...added])]);
  }
  /** Mark cached probe results stale (e.g. after a managed credential change) so the next refresh re-scans. */
  invalidate(): void {
    this.checklistRevision++;
    this.refreshed = false;
  }
  /** False means a credential writer may still exist: the caller must not hand over. */
  async close(): Promise<boolean> {
    this.closed = true;
    const run = this.run;
    if (run) await run.session.cancel();
    return run?.session.view(run.owner).reason !== "cleanup_failed";
  }
}
