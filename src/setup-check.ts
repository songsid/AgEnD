/**
 * M-5487: setup's last step. The running fleet asks its first agent for one short answer and says whether it came, and if
 * not, why. `agend quickstart`, `agend init` and the dashboard share this one check, so a person who has both open sends one
 * message. It is started by a person only (it uses a little of their AI quota), never by a fleet start.
 *
 * Any answer an agent gave since the setup began is the proof, also one to the person's own first message: then nothing is
 * sent. The proof is a reply in the chat, through the agent's reply tool: the CLI is signed in, runs, and reaches AgEnD.
 */
import { tForLocale, type Locale } from "./locale.js";
import { noteAnswered, noteAsked, noteDismissed, noteLater, readSetupProgress } from "./setup-progress.js";

export const SETUP_READY_MS = 3 * 60_000;
export const SETUP_ANSWER_MS = 3 * 60_000;
/** A problem must stand this long before it ends the wait: a starting CLI passes through screens that look like one. */
export const SETUP_PROBLEM_HOLD_MS = 5_000;
const TICK_MS = 1_000;

export type SetupCheckReason = "no_agent" | "signin" | "usage_limit" | "attention" | "stopped" | "not_ready" | "send_failed" | "no_answer";
export type SetupCheckView =
  | { state: "none" }
  | { state: "open" | "waiting" | "asked" | "answered"; agent: string | null }
  | { state: "failed"; agent: string | null; reason: SetupCheckReason };

/** M-5771: Step 1 (AI tool ready) state reported alongside the setup check view, decoupled from UI presentation. */
export interface SetupToolView {
  ready: boolean;
  installed: boolean;
  backend: string;
  label: string;
  canInstall?: boolean;
  canSignIn?: boolean;
}

/** What is missing, and the next step: the one wording for the command line and the dashboard. */
export function setupReasonLine(locale: Locale, reason: SetupCheckReason, agent: string | null): string {
  return tForLocale(locale, `setup.check.reason.${reason}`, agent ?? "", "agend logs");
}
/** The dashboard card's sentence for where the check is; the command line says the same ones. */
export function setupLine(locale: Locale, view: SetupCheckView): string {
  if (view.state === "none") return "";
  if (view.state === "failed") return setupReasonLine(locale, view.reason, view.agent);
  if (view.state === "answered") return `${view.agent ? tForLocale(locale, "setup.check.answered", view.agent) : tForLocale(locale, "setup.check.answered_before")}${locale === "zh-TW" ? "" : " "}${tForLocale(locale, "setup.check.complete")}`;
  return tForLocale(locale, view.state === "open" ? (view.agent ? "setup.check.offer" : "setup.check.reason.no_agent") : view.state === "asked" ? "setup.check.asked" : "setup.check.waiting", view.agent ?? "");
}

export interface SetupCheckHost {
  dataDir: string;
  /** The fleet is up and not shutting down. */
  current(): boolean;
  /** The agent a new fleet starts with: its General, else the first one. */
  firstAgent(): string | null;
  status(agent: string): "running" | "paused" | "stopped" | "crashed";
  /** It takes a message now: its CLI has started and rests. */
  ready(agent: string): boolean;
  /** Its start failed, and the next try is still to come. */
  startFailed(agent: string): boolean;
  /**
   * The person continues, and may just have signed in: a start that failed is tried now (its next try can be 15 minutes
   * away), and a pause for a missing sign-in ends if the CLI has one again.
   */
  prepare(agent: string): Promise<void>;
  /** What the CLI itself says of its sign-in (no model call). Asked only when an agent isn't up: some run without one. */
  signIn(agent: string): Promise<"valid" | "invalid" | "unknown">;
  /** Every reason for which "Needs you" lists this agent or its CLI. */
  needsYou(agent: string): string[];
  /** An answer by this agent, in its chat, at or after this time. */
  answeredSince(agent: string, atMs: number): boolean;
  send(agent: string, current: () => boolean): Promise<boolean>;
  now(): number;
  sleep(ms: number): Promise<void>;
  log(message: string, extra?: Record<string, unknown>): void;
  /** M-5771: current AI tool install/sign-in readiness for Step 1 (optional for legacy callers). */
  toolState?(): SetupToolView | null;
  /** M-5771: whether `agent` is a General instance (optional; defaults to name === "general"). */
  isGeneral?(agent: string): boolean;
}

/** What "Needs you" names, in the order in which it matters: an agent that isn't signed in may be listed for more than that. */
const REASONS: ReadonlyArray<[SetupCheckReason, ReadonlySet<string>]> = [
  ["signin", new Set(["login", "backend_signin", "stale_auth", "auth_paused", "claude_session_refused"])],
  ["usage_limit", new Set(["usage_limit"])],
  ["stopped", new Set(["crashed", "backend_missing", "exited"])],
  ["attention", new Set(["dialog", "question", "permission", "dangerous_command", "terminal_input", "assist", "hang", "model_unavailable", "connector_signin"])],
];

export function setupProblem(status: ReturnType<SetupCheckHost["status"]>, needsYou: readonly string[]): SetupCheckReason | null {
  for (const [reason, names] of REASONS) if (needsYou.some(n => names.has(n))) return reason;
  return status === "crashed" ? "stopped" : null;
}

export class SetupCheck {
  private live: SetupCheckView | null = null;
  private run: Promise<void> | null = null;
  constructor(private readonly host: SetupCheckHost) {}

  view(): SetupCheckView {
    const p = readSetupProgress(this.host.dataDir);
    if (!p) return { state: "none" };
    if (p.answeredAt) return { state: "answered", agent: this.live && "agent" in this.live ? this.live.agent : this.host.firstAgent() };
    const agent = this.host.firstAgent();
    // An answer after the wait ended, or to the person's own first message, finishes setup just as well.
    if (!this.run && agent && this.host.answeredSince(agent, Date.parse(p.startedAt))) {
      noteAnswered(this.host.dataDir); return this.live = { state: "answered", agent };
    }
    // An attempt that has ended says nothing about another agent: the one it asked was replaced, or there was none yet.
    if (!this.run && this.live && "agent" in this.live && this.live.agent !== agent) this.live = null;
    return this.live ?? { state: "open", agent };
  }

  /**
   * Starts it, or joins the one under way. `expected`: the agent the person was asked about; if another one is the first by
   * now, nothing starts, and the view names it, so the person can be asked again. The attempt stays with its agent.
   */
  start(expected?: string): SetupCheckView {
    const before = this.view();
    if (before.state === "none" || before.state === "answered" || this.run) return before;
    const agent = before.agent;
    if (!agent) return this.live = { state: "failed", agent: null, reason: "no_agent" };
    if (expected !== undefined && expected !== agent) return { state: "open", agent };
    this.live = { state: "waiting", agent };
    this.run = this.check(agent).catch(err => {
      this.host.log("Setup check failed", { err: (err as Error).message });
      this.live = { state: "failed", agent, reason: "send_failed" };
    }).finally(() => { this.run = null; });
    return this.live;
  }

  /** "Later" on the dashboard's card: put away for good on this computer. */
  later(): void { noteLater(this.host.dataDir); }
  /** M-5771: "Dismiss" on the post-answer starter panel: gone for good on this computer. */
  dismiss(): void { noteDismissed(this.host.dataDir); }
  /** M-5771: Step 1 AI tool readiness snapshot (null when the host does not supply one). */
  toolView(): SetupToolView | null { return this.host.toolState?.() ?? null; }
  /** M-5771: whether the first agent is General. */
  agentIsGeneral(agent: string | null): boolean { return !!agent && (this.host.isGeneral ? this.host.isGeneral(agent) : agent === "general"); }
  /** What the dashboard's status frame says while setup or the post-answer panel is active; nothing on every other fleet. */
  frame(): { setup?: { agent: string | null; later: boolean; answered?: boolean } } {
    const view = this.view();
    if (view.state === "none") return {};
    if (view.state === "answered") return this.dismissed ? {} : { setup: { agent: view.agent, later: false, answered: true } };
    return { setup: { agent: view.agent, later: this.putAway } };
  }
  get putAway(): boolean { return !!readSetupProgress(this.host.dataDir)?.laterAt; }
  get dismissed(): boolean { return !!readSetupProgress(this.host.dataDir)?.dismissedAt; }

  /** For the tests: the check under way has ended. */
  async settled(): Promise<void> { await this.run; }

  private async check(name: string): Promise<void> {
    const host = this.host, begun = Date.parse(readSetupProgress(host.dataDir)!.startedAt);
    const fail = (reason: SetupCheckReason): void => { this.live = { state: "failed", agent: name, reason }; host.log("Setup check: no answer", { agent: name, reason }); };
    const answered = (): boolean => {
      if (!host.answeredSince(name, begun)) return false;
      noteAnswered(host.dataDir); this.live = { state: "answered", agent: name }; host.log("Setup check: the first agent answered", { agent: name });
      return true;
    };
    const signIn = () => host.signIn(name).catch(() => "unknown" as const);
    /** Why it isn't up. A CLI without a sign-in may simply end, before any screen that "Needs you" could name. */
    const down = async (): Promise<SetupCheckReason> => await signIn() === "invalid" ? "signin" : "stopped";
    let problem = null as { reason: SetupCheckReason; since: number } | null;
    /** The reason that has stood long enough, or null. */
    const standing = (): SetupCheckReason | null => {
      const reason = setupProblem(host.status(name), host.needsYou(name));
      if (!reason) { problem = null; return null; }
      if (problem?.reason !== reason) problem = { reason, since: host.now() };
      return host.now() - problem.since >= SETUP_PROBLEM_HOLD_MS ? reason : null;
    };

    await host.prepare(name);
    for (const until = host.now() + SETUP_READY_MS;; await host.sleep(TICK_MS)) {
      if (!host.current()) return fail("stopped");
      if (answered()) return;
      // Replaced while it was waited for: the person agreed to a message to this agent only. view() then names the new one.
      if (host.firstAgent() !== name) { this.live = null; return; }
      if (host.startFailed(name) && await down() === "signin") return fail("signin");
      const reason = standing();
      // Signed in meanwhile: what "Needs you" still says of it clears by itself within a minute.
      if (reason && !(reason === "signin" && await signIn() === "valid")) return fail(reason === "stopped" ? await down() : reason);
      if (!problem && host.ready(name)) break;
      const seen = problem as { reason: SetupCheckReason } | null;
      if (host.now() >= until) return fail(seen?.reason ?? (host.status(name) === "running" ? "not_ready" : await down()));
    }

    noteAsked(host.dataDir);
    this.live = { state: "asked", agent: name };
    if (!await host.send(name, () => host.current() && host.firstAgent() === name)) return fail("send_failed");
    problem = null;
    for (const until = host.now() + SETUP_ANSWER_MS;; await host.sleep(TICK_MS)) {
      if (answered()) return;
      if (!host.current()) return fail("stopped");
      const reason = standing();
      if (reason) return fail(reason);
      if (host.now() >= until) return fail("no_answer");
    }
  }
}
