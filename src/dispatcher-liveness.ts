/**
 * #3647: telling a card's dispatcher when its assignee stops — crashed and not coming back, paused (sign-in ended, a usage
 * limit, an error back-off), hung, waiting on a prompt nobody answers, or quiet with the card claimed (design:
 * docs/design/dispatcher-liveness.md). This file is the judgement only: what the assignee's facts say, and whether an
 * episode already told is still going on. The fleet gathers the facts (fleet-manager) and keeps the episodes
 * (scheduler/task-liveness.ts); DispatcherLiveness below ties them together on the fleet's 30 s sweep.
 *
 * The fleet only tells: it already respawns crashes and wakes a paused agent on delivery; restarting or reassigning
 * stays the dispatcher's call (the owner, 2026-11-11).
 */
import { createHash } from "node:crypto";
import type { LivenessEpisode, LivenessLedger } from "./scheduler/task-liveness.js";
import { t } from "./locale.js";

/** `defaults.task_board.liveness` — the owner's defaults (2026-11-11). */
export const LIVENESS_DEFAULTS = Object.freeze({ enabled: true, quiet_minutes: 60, prompt_minutes: 10, crash_grace_minutes: 5 });
export interface LivenessSettings { enabled: boolean; quietMs: number; promptMs: number; crashGraceMs: number }
/** After the fleet starts, nothing is judged for this long: every agent is (re)starting, and none of it is news. */
export const LIVENESS_STARTUP_GRACE_MS = 5 * 60_000;

/** The settings in force: each value from `defaults.task_board.liveness`, else its default. */
export function livenessSettings(fleet: { defaults?: { task_board?: { liveness?: unknown } } } | null | undefined): LivenessSettings {
  const raw = fleet?.defaults?.task_board?.liveness;
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const minutes = (v: unknown, d: number) => typeof v === "number" && Number.isFinite(v) && v >= 1 && v <= 1440 ? v : d;
  return {
    enabled: o.enabled !== false,
    quietMs: minutes(o.quiet_minutes, LIVENESS_DEFAULTS.quiet_minutes) * 60_000,
    promptMs: minutes(o.prompt_minutes, LIVENESS_DEFAULTS.prompt_minutes) * 60_000,
    crashGraceMs: minutes(o.crash_grace_minutes, LIVENESS_DEFAULTS.crash_grace_minutes) * 60_000,
  };
}

/** What the fleet knows about an assignee right now (all optional: an unknown fact never makes an alarm). */
export interface AssigneeFacts {
  /** The process as the fleet last saw it. */
  process: "running" | "crashed" | "stopped";
  /** Supervision gave up on it: a crash loop (respawn paused) or supervision ended (retries spent, an exit, OOM). */
  gone?: { kind: "crash_loop" | "supervision_ended"; reason: string; at: number } | null;
  /** When the fleet first saw it crashed. */
  crashedAt?: number | null;
  /** Its pause marker: the reason and when. */
  paused?: { reason: string | null; at: number | null } | null;
  /** On a usage-limit hold. */
  usageHold?: { model: string; since: number } | null;
  /** Its pane's execution state and since when. */
  execution?: { state: "idle" | "working" | "stuck"; since: number } | null;
  /**
   * When it last showed progress. With `turnEvidence`, its own transcript's last tool call or answer text; otherwise its
   * pane's last working edge.
   */
  lastWorkingAt?: number | null;
  /**
   * M-3239: its progress is read from its transcript (Claude, Codex), so its pane showing working is not progress by
   * itself — the CLI compacting its context on its own, while idle, shows the same spinner as a turn.
   */
  turnEvidence?: boolean;
  /**
   * With `turnEvidence`: the fleet's start. Progress is kept in memory, so after a restart quiet counts from the start at
   * the earliest — as the boot's idle edge did before (Fable F1 on #4053). Not progress: an episode told before stays.
   */
  quietFloor?: number | null;
  /** A prompt or dialog waiting for a person at its terminal, and since when. */
  prompt?: { since: number; reason?: "codex_policy_recourse" } | null;
  /** The instances it asked something and still waits on (an open request with a correlation id). */
  waitingOn?: string[];
  /** When it last sent a message to anyone (a reply, send_to_instance, report_result…). */
  lastMessageAt?: number | null;
}

/** The card's own times, for "no progress since". */
export interface CardTimes { claimedAt: number; updatedAt: number }

export type StopKind = "gone" | "crashed" | "auth" | "usage" | "error" | "hung" | "prompt" | "quiet";
/** Which episode wins when several hold: the most serious first ("will not come back" over "quiet"). */
const RANK: Record<StopKind, number> = { gone: 8, crashed: 7, auth: 6, usage: 5, error: 4, hung: 3, prompt: 2, quiet: 1 };
export const livenessRank = (k: StopKind): number => RANK[k] ?? 0;
const manualPolicyHandoff = (e: LivenessEpisode): boolean => e.kind === "prompt" && e.detail === "codex_policy_recourse" && /^selection:[0-9a-f]{64}$/.test(e.policyHandoff ?? "");

export interface StopVerdict { kind: StopKind; since: number; detail: string }

const latest = (...xs: Array<number | null | undefined>): number => Math.max(0, ...xs.filter((x): x is number => typeof x === "number" && Number.isFinite(x)));

/**
 * The episode the facts show now, or null: the most serious one whose time has come. `quiet` here is the clock only — the
 * caller still asks for background work (subagents, a background task) before telling it.
 */
export function judgeAssignee(f: AssigneeFacts, card: CardTimes, s: LivenessSettings, now: number): StopVerdict | null {
  if (f.gone) return { kind: "gone", since: f.gone.at, detail: f.gone.reason };
  if (f.process === "crashed") {
    const at = f.crashedAt ?? null;
    if (at !== null && now - at >= s.crashGraceMs) return { kind: "crashed", since: at, detail: "" };
    return null;                                                     // auto-respawn usually fixes it in seconds
  }
  const reason = f.paused?.reason ?? null;
  if (reason === "auth") return { kind: "auth", since: f.paused?.at ?? now, detail: "" };
  if (f.usageHold) return { kind: "usage", since: f.usageHold.since, detail: f.usageHold.model };
  if (reason === "error" || reason === "stale_auth") return { kind: "error", since: f.paused?.at ?? now, detail: "" };
  if (f.process === "stopped") return null;                          // stopped by a person (or a fleet stop): they know
  if (f.execution?.state === "stuck") return { kind: "hung", since: f.execution.since, detail: "" };
  if (f.prompt && now - f.prompt.since >= s.promptMs) return { kind: "prompt", since: f.prompt.since, detail: f.prompt.reason ?? "" };
  if (f.prompt || reason === "operator") return null;
  // Quiet: idle (or paused for being idle), nothing it asked still open, and no sign of progress for the threshold.
  const idlePaused = reason === "idle" || reason === "warm_cap";
  const idle = f.execution?.state === "idle" || idlePaused;
  if (!idle || f.execution?.state === "working" || (f.waitingOn?.length ?? 0) > 0) return null;
  // M-3239: with transcript evidence the idle edge is not progress either — it also ends a spinner that was no turn.
  const since = latest(card.claimedAt, card.updatedAt, f.lastMessageAt, f.lastWorkingAt,
    f.execution?.state === "idle" && !f.turnEvidence ? f.execution.since : null, idlePaused ? f.paused?.at : null,
    f.turnEvidence ? f.quietFloor : null);
  if (!since || now - since < s.quietMs) return null;
  return { kind: "quiet", since, detail: "" };
}

/**
 * Whether an episode already told is still going on. Recovery needs positive evidence, not just a clock below its
 * threshold — after a fleet restart the idle clock starts again, and that must not read as "working again".
 */
export function stillStopped(ep: { kind: StopKind; since: number }, f: AssigneeFacts, card: CardTimes): boolean {
  switch (ep.kind) {
    case "gone": return !!f.gone || f.process !== "running";
    case "crashed": return f.process === "crashed";
    case "auth": return f.paused?.reason === "auth";
    case "usage": return !!f.usageHold;
    case "error": return f.paused?.reason === "error" || f.paused?.reason === "stale_auth";
    case "hung": return f.execution?.state === "stuck";
    case "prompt": return !!f.prompt;
    case "quiet": {
      if (f.process !== "running" && f.paused?.reason !== "idle" && f.paused?.reason !== "warm_cap") return true;
      if (f.execution?.state === "working" && !f.turnEvidence) return false;
      return latest(card.updatedAt, f.lastMessageAt, f.lastWorkingAt) <= ep.since;
    }
  }
}

/** How long, said plainly: "1 h 05 min", "12 min". */
export function spanText(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  return m >= 60 ? t("liveness.span_hours", Math.floor(m / 60), String(m % 60).padStart(2, "0")) : t("liveness.span_minutes", m);
}

/** One card's line: what happened to its assignee and what the dispatcher can do. */
export function stoppedLine(card: { code: string; title: string }, assignee: string, v: StopVerdict, now: number): string {
  const title = card.title.replace(/\s+/g, " ").trim();
  const short = title.length > 60 ? `${title.slice(0, 59)}…` : title;
  const kind = v.kind === "prompt" && v.detail === "codex_policy_recourse" ? "policy_recourse" : v.kind;
  const what = t(`liveness.what_${kind}`, assignee, spanText(now - v.since), v.detail);
  return `${card.code} "${short}" — ${what}${t("liveness.sep")}${t(`liveness.todo_${kind}`)}`;
}

/** The dispatcher's notice for one sweep's new episodes (one or several cards). */
export function stoppedMessage(lines: string[], codes: string[]): string {
  if (lines.length === 1) return `[Task board] ${lines[0]}${t("liveness.sep")}${t("liveness.read_one", codes[0])}`;
  return `[Task board] ${t("liveness.many", lines.length)}\n${lines.map((l) => `- ${l}`).join("\n")}\n${t("liveness.read_many")}`;
}

export const backMessage = (card: { code: string; title: string }, assignee: string): string =>
  `[Task board] ${t("liveness.back", card.code, card.title.replace(/\s+/g, " ").trim().slice(0, 60), assignee)}`;

/**
 * M-3239: the question a turn's final text ends on, or null. An agent that asks in its own terminal — no reply, no
 * send_to_instance — has asked no one: the question is only on its screen. A question is a sentence ending in "?" (or
 * "？") that ends the final paragraph; code, inline code and links are not read. Returned as said, at most 400 chars.
 */
export function turnQuestion(text: string): string | null {
  const blocks = text.replace(/```[\s\S]*?(?:```|$)/g, "\n\n").split(/\n\s*\n/).map((b) => b.trim())
    .filter((b) => b && !/^[.。…\s]+$/.test(b));
  const last = blocks[blocks.length - 1];
  if (!last) return null;
  const plain = last.split("\n").join(" ").replace(/`[^`\n]*`/g, (m) => m.replace(/[?？]/g, "")).replace(/https?:\/\/\S+/g, (m) => m.replace(/[?？]/g, ""));
  const sentences = plain.split(/(?<=[.!?。！？])\s+|(?<=[。！？])/).map((x) => x.trim()).filter(Boolean);
  // The paragraph ends on the question (a question answered further on is not one), with any just before it.
  const isQ = (x: string) => /[?？][*_"'”’)\]」』]*$/.test(x);
  let first = sentences.length;
  while (first > 0 && isQ(sentences[first - 1]!)) first--;
  if (first === sentences.length) return null;
  const q = sentences.slice(first).join(" ").replace(/\s+/g, " ");
  return q.length > 400 ? `…${q.slice(q.length - 399)}` : q;
}

/** M-3239: the fleet's own message tools — a turn that called one of them told someone. */
const FLEET_MESSAGE_TOOL = /(?:^|__)(?:reply|send_to_instance|report_result|delegate_task|request_information|broadcast|hub_room_post)$/;
const CODE_MODE_FLEET_MESSAGE = /\btools\.mcp__agend\w*?__(?:reply|send_to_instance|report_result|delegate_task|request_information|broadcast|hub_room_post)\s*\(/;
export function sendsFleetMessage(name: string, input: unknown): boolean {
  if (/^mcp__agend/.test(name) && FLEET_MESSAGE_TOOL.test(name)) return true;
  // Codex code mode: every tool is one `exec` script calling tools.*.
  return typeof input === "string" && CODE_MODE_FLEET_MESSAGE.test(input);
}

/**
 * M-3239: one agent's turn as its transcript tells it — when it began, its final text (the text after its last tool
 * call), whether it messaged anyone, and when it last showed progress. The daemon keeps one per launch.
 */
export class TurnWatch {
  private startedAt: number | null = null;
  private finalText: string[] = [];
  private messaged = false;
  activityAt: number | null = null;

  /** The pane started working: a turn begins, unless one is already open (a turn may show idle for a moment). */
  begin(now: number): void {
    if (this.startedAt !== null) return;
    this.startedAt = now; this.finalText = []; this.messaged = false;
  }
  tool(name: string, input: unknown, now: number): void {
    this.activityAt = now; this.finalText = [];
    if (sendsFleetMessage(name, input)) this.messaged = true;
  }
  result(now: number): void { this.activityAt = now; }
  text(text: string, now: number): void { this.activityAt = now; this.finalText.push(text); }
  /** The turn is over: what it ended on, or null when no turn was open. */
  end(): { startedAt: number; text: string; messaged: boolean } | null {
    if (this.startedAt === null) return null;
    const out = { startedAt: this.startedAt, text: this.finalText.join("\n\n"), messaged: this.messaged };
    this.startedAt = null; this.finalText = []; this.messaged = false;
    return out;
  }
}

/**
 * M-3239: the dispatchers to tell that `assignee` ended a turn on a question it sent no one — one notice per dispatcher
 * that is another agent of this fleet, for every card it handed `assignee` that is still claimed.
 */
export function questionNotices(cards: LivenessCard[], assignee: string, question: string, startedAt: number,
  isAgent: (name: string) => boolean): Array<{ dispatcher: string; message: string; key: string }> {
  const by = new Map<string, LivenessCard[]>();
  for (const c of cards) {
    const d = c.dispatcher;
    if (c.assignee !== assignee || !d || d.kind !== "instance" || d.name === assignee || !isAgent(d.name)) continue;
    by.set(d.name, [...(by.get(d.name) ?? []), c]);
  }
  return [...by].map(([dispatcher, list]) => {
    const named = list.map((c) => {
      const title = c.title.replace(/\s+/g, " ").trim();
      return `${c.code} "${title.length > 60 ? `${title.slice(0, 59)}…` : title}"`;
    }).join(", ");
    return { dispatcher, key: `task-question:${dispatcher}:${assignee}:${startedAt}`,
      message: `[Task board] ${t("liveness.question", named, assignee, question)}${t("liveness.sep")}${t("liveness.read_one", list[0]!.code)}` };
  });
}

/** The key of one card's notice in one episode: the same episode is admitted once, across restarts too. */
export const LIVENESS_KEY = "task-liveness:";
export const episodeKey = (dispatcher: string, uuids: string[], since: number[]) =>
  `${LIVENESS_KEY}${dispatcher}:${since.join(",")}:cards=${uuids.join(",")}`;

/** A claimed card as the sweep sees it. */
export interface LivenessCard {
  uuid: string; code: string; title: string; assignee: string;
  dispatcher: { kind: "person" | "instance"; name: string } | null;
  claimedAt: number; updatedAt: number;
}

export interface RequestLivenessWait {
  sender: string;
  target: string;
  /** Oldest open delivered request for this pair. Null while all their requests are still on the way. */
  deliveredAt: number | null;
}

function requestNotice(target: string, verdict: StopVerdict, now: number): string {
  const minutes = Math.max(1, Math.floor((now - verdict.since) / 60_000));
  const duration = minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
  if (verdict.kind === "prompt") {
    return `[Request liveness] ${target} has been waiting at a prompt for ${duration}, and your request to it still needs a reply. A person has to answer that prompt; it's listed under Needs you. Don't resend your request.`;
  }
  return `[Request liveness] ${target} has been quiet for ${duration}, and your request to it still needs a reply. You can ask it how it's going with send_to_instance or wake it with wake_instance. Don't resend your request.`;
}

const waitPair = (sender: string, target: string): string => JSON.stringify([sender, target]);

export interface DispatcherLivenessDeps {
  settings(): LivenessSettings;
  /** A graceful stop or `agend update` is in progress: nothing is judged. */
  plannedRestart(): boolean;
  /** When this fleet process started (epoch ms). */
  startedAt(): number;
  /** Every claimed card that has an assignee. */
  claimedCards(): LivenessCard[];
  /** The assignee's facts, or null when it is not an instance of this fleet. */
  facts(name: string): AssigneeFacts | null;
  /** Background work the pane does not show: a live subagent, a background task. Asked only before a quiet notice. */
  backgroundBusy(name: string): Promise<boolean>;
  isInstance(name: string): boolean;
  /**
   * The dispatcher is an agent that is not running now (stopped, crashed, paused): its notice waits in its queue, so the
   * person is told in Needs you as well (the leader, 2026-11-11).
   */
  dispatcherAway?(name: string): boolean;
  /** The task board is switched off for this instance: it gets no board notices. */
  boardOff?(name: string): boolean;
  /** Hand an AgEnD notice to an instance (the delivery outbox; `key` makes it idempotent). */
  deliver(instance: string, message: string, key: string): boolean;
  /** Withdraw AgEnD notices still waiting whose key starts with `prefix` and that `stale` picks. */
  withdraw(prefix: string, stale: (key: string) => boolean, reason: string): number;
  /** The delivery state of the notice with this key, or null. */
  noticeState(key: string): string | null;
  /** Something a person sees changed (Needs you). */
  personChanged?(): void;
  ledger: LivenessLedger;
  requests?: { waits(): RequestLivenessWait[]; ledger: LivenessLedger };
  now?: () => number;
  log(level: "info" | "warn", message: string, extra?: Record<string, unknown>): void;
}

/**
 * One sweep at a time: new episodes are told (one message per dispatcher), episodes that ended are cleared (a notice
 * still waiting is withdrawn; one already delivered gets one "working again" line), and an episode whose card moved on
 * or changed hands ends without a word.
 */
export class DispatcherLiveness {
  private running = false;
  constructor(private readonly deps: DispatcherLivenessDeps) {}

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try { await this.sweep(); }
    catch (err) { this.deps.log("warn", "Dispatcher liveness sweep failed", { err: (err as Error).message }); }
    finally { this.running = false; }
  }

  private async sweep(): Promise<void> {
    const d = this.deps, now = (d.now ?? Date.now)(), s = d.settings();
    if (d.plannedRestart() || now - d.startedAt() < LIVENESS_STARTUP_GRACE_MS) return;
    const manual = !s.enabled && d.ledger.listOpen().some(manualPolicyHandoff);
    const cards = s.enabled || manual ? d.claimedCards() : [];
    const live = new Map(cards.map((c) => [c.uuid, c] as const));
    // Episodes whose card is no longer claimed by the same assignee for the same dispatcher end quietly.
    for (const ep of d.ledger.listOpen()) {
      const c = live.get(ep.cardUuid);
      if (!c || c.assignee !== ep.assignee || (c.dispatcher?.name ?? null) !== ep.dispatcher || (!s.enabled && !manualPolicyHandoff(ep))) this.end(ep, false);
    }
    const told = new Map<string, Array<{ card: LivenessCard; v: StopVerdict }>>();
    for (const c of cards) {
      const disp = c.dispatcher;
      if (!disp || (disp.kind === "instance" && disp.name === c.assignee)) continue;   // nobody else to tell
      const f = d.facts(c.assignee);
      if (!f) continue;
      const times = { claimedAt: c.claimedAt, updatedAt: c.updatedAt };
      let open = d.ledger.get(c.uuid);
      const v = judgeAssignee(f, times, s, now);
      if (open && manualPolicyHandoff(open)) {
        // Suppress only this policy prompt, never a later crash, supervision loss or quiet episode.
        // Leave the admitted human notice intact when retiring its suppression marker.
        const samePrompt = f.process === "running" && f.prompt?.reason === "codex_policy_recourse"
          && f.prompt.since === open.since && (!v || v.kind === "prompt");
        if (samePrompt) continue;
        d.ledger.close(c.uuid);
        if (open.dispatcherKind === "person" || open.needsYou) d.personChanged?.();
        open = null;
      }
      if (!s.enabled) continue;
      if (open) {
        if (stillStopped(open, f, times)) {
          if (!v || livenessRank(v.kind) <= livenessRank(open.kind)) continue;     // the same news, or less: once
          this.end(open, false);                                                    // worse news replaces it
        } else {
          this.end(open, true);
          if (!v || v.kind === open.kind) continue;
        }
      }
      if (!v) continue;
      if (v.kind === "quiet" && await d.backgroundBusy(c.assignee).catch(() => true)) continue;
      const toPerson = disp.kind === "person" || !d.isInstance(disp.name);
      if (toPerson) {
        d.ledger.open({ cardUuid: c.uuid, assignee: c.assignee, dispatcher: disp.name, dispatcherKind: "person", kind: v.kind, since: v.since, detail: v.detail, noticeKey: null, notifiedAt: now });
        d.personChanged?.();
        d.log("info", "Assignee stopped; the person dispatcher sees it in Needs you", { card: c.code, assignee: c.assignee, kind: v.kind });
        continue;
      }
      const list = told.get(disp.name) ?? [];
      list.push({ card: c, v });
      told.set(disp.name, list);
    }
    for (const [dispatcher, items] of told) {
      const key = episodeKey(dispatcher, items.map((x) => x.card.uuid), items.map((x) => x.v.since));
      if (d.boardOff?.(dispatcher)) {
        for (const x of items) d.ledger.open({ cardUuid: x.card.uuid, assignee: x.card.assignee, dispatcher, dispatcherKind: "instance", kind: x.v.kind, since: x.v.since, detail: x.v.detail, noticeKey: null, notifiedAt: now });
        continue;
      }
      const away = d.dispatcherAway?.(dispatcher) === true;
      const message = stoppedMessage(items.map((x) => stoppedLine(x.card, x.card.assignee, x.v, now)), items.map((x) => x.card.code));
      let taken = false;
      try { taken = d.deliver(dispatcher, message, key); }
      catch (err) { d.log("warn", "Dispatcher liveness notice failed", { dispatcher, err: (err as Error).message }); }
      // Not taken (the outbox refused or threw): no episode yet, so the next sweep tries again — with the same key, which
      // the outbox admits once, so a notice taken after all is never doubled (Fable #3670 review).
      if (!taken) { d.log("warn", "Dispatcher liveness notice not taken; trying again on the next sweep", { dispatcher, cards: items.map((x) => x.card.code) }); continue; }
      for (const x of items) d.ledger.open({ cardUuid: x.card.uuid, assignee: x.card.assignee, dispatcher, dispatcherKind: "instance", kind: x.v.kind, since: x.v.since, detail: x.v.detail, noticeKey: key, notifiedAt: now, needsYou: away });
      if (away) d.personChanged?.();
      d.log("info", "Dispatcher told: assignee stopped", { dispatcher, cards: items.map((x) => x.card.code), kinds: items.map((x) => x.v.kind), taken, ...(away ? { dispatcherAway: true } : {}) });
    }
    await this.sweepRequests(now);
  }

  private async sweepRequests(now: number): Promise<void> {
    const d = this.deps;
    const requests = d.requests;
    if (!requests || d.plannedRestart()) return;

    const snapshot = () => {
      const waits = d.settings().enabled ? requests.waits() : [];
      const covered = new Set(d.claimedCards().filter(c => c.dispatcher?.kind === "instance")
        .map(c => waitPair(c.dispatcher!.name, c.assignee)));
      const waiting = new Map<string, string[]>();
      for (const wait of waits) {
        if (wait.deliveredAt !== null) {
          const targets = waiting.get(wait.sender) ?? [];
          targets.push(wait.target);
          waiting.set(wait.sender, targets);
        }
      }
      const settings = d.settings();
      const candidates = new Map<string, { wait: RequestLivenessWait; facts: AssigneeFacts; verdict: StopVerdict | null }>();
      const factsByTarget = new Map<string, AssigneeFacts | null>();
      for (const wait of waits) {
        const pair = waitPair(wait.sender, wait.target);
        if (covered.has(pair) || !d.isInstance(wait.sender)) continue;
        if (!factsByTarget.has(wait.target)) factsByTarget.set(wait.target, d.facts(wait.target));
        const observed = factsByTarget.get(wait.target);
        if (!observed) continue;
        // The outbox projection includes delivered requests beyond workingObligations' display limit.
        const openTargets = waiting.get(wait.target) ?? [];
        const facts = { ...observed, waitingOn: [...observed.waitingOn ?? [], ...openTargets] };
        const since = wait.deliveredAt ?? now;
        const judged = judgeAssignee(facts, { claimedAt: since, updatedAt: since }, settings, now);
        const verdict = judged?.kind === "prompt" || (judged?.kind === "quiet" && wait.deliveredAt !== null) ? judged : null;
        candidates.set(pair, { wait, facts, verdict });
      }
      return candidates;
    };

    let candidates = snapshot();
    const busy = new Map<string, boolean>();
    for (const { wait, verdict } of candidates.values()) {
      if (verdict?.kind === "quiet" && !busy.has(wait.target)) {
        busy.set(wait.target, await d.backgroundBusy(wait.target).catch(() => true));
      }
    }
    // A reply can arrive or a card can be claimed during the background probe.
    if (busy.size) candidates = snapshot();
    if (d.plannedRestart()) return;

    for (const episode of requests.ledger.listOpen()) {
      const candidate = candidates.get(episode.cardUuid);
      const facts = candidate?.facts;
      const sameEpisode = candidate && facts && facts.process === "running" && (episode.kind === "prompt"
        ? !!facts.prompt && (facts.prompt.since === episode.since || episode.since < d.startedAt())
        : candidate.wait.deliveredAt !== null && !facts.prompt && !facts.waitingOn?.length && !busy.get(episode.assignee) &&
          stillStopped(episode, facts, { claimedAt: 0, updatedAt: 0 }));
      if (sameEpisode) continue;
      if (episode.noticeKey) d.withdraw(episode.noticeKey, key => key === episode.noticeKey, "the request is no longer waiting in that episode");
      requests.ledger.close(episode.cardUuid);
    }

    for (const [pair, { wait, verdict }] of candidates) {
      if (!verdict || (verdict.kind === "quiet" && busy.get(wait.target) !== false)) continue;
      const open = requests.ledger.get(pair);
      if (open) continue;
      const digest = createHash("sha256").update(JSON.stringify([pair, verdict.kind, verdict.since])).digest("hex");
      const key = `request-liveness:${digest}`;
      try {
        if (!d.deliver(wait.sender, requestNotice(wait.target, verdict, now), key)) continue;
        requests.ledger.open({ cardUuid: pair, assignee: wait.target, dispatcher: wait.sender, dispatcherKind: "instance",
          kind: verdict.kind, since: verdict.since, detail: "", noticeKey: key, notifiedAt: now });
      } catch (err) {
        d.log("warn", "Request liveness notice failed", { sender: wait.sender, target: wait.target, err: (err as Error).message });
      }
    }
  }

  /** An episode is over: withdraw its notice if still waiting; `recovered` and already delivered → one "working again" line. */
  private end(ep: LivenessEpisode, recovered: boolean): void {
    const d = this.deps;
    d.ledger.close(ep.cardUuid);
    if (ep.dispatcherKind === "person") { d.personChanged?.(); return; }
    if (ep.needsYou) d.personChanged?.();
    if (!ep.noticeKey) return;
    const key = ep.noticeKey;
    // One notice may tell several cards: it is withdrawn only once none of them is still stopped.
    const withdrawn = d.ledger.openWithKey(key) === 0
      ? d.withdraw(key, (k) => k === key, recovered ? "the assignee is working again" : "the card moved on") : 0;
    if (withdrawn || !recovered) return;
    // Told, or still on its way (another card on it is still stopped — notices go out in order): the line follows it.
    // Withdrawn, failed or unknown: the dispatcher never read the news, so there is nothing to take back.
    const state = d.noticeState(key);
    if (!state || state === "cancelled" || state === "failed") return;
    const card = d.claimedCards().find((c) => c.uuid === ep.cardUuid);
    if (!card) return;
    d.deliver(ep.dispatcher, backMessage(card, ep.assignee), `task-liveness-back:${ep.dispatcher}:${ep.cardUuid}:${ep.since}`);
    d.log("info", "Dispatcher told: assignee working again", { dispatcher: ep.dispatcher, card: card.code });
  }
}
