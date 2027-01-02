/**
 * M-4350 PR 2 (docs/design/sub-topic-chats.md §4, §8, §9, §11): the sub-topic lifecycle, behind a small host interface
 * so FleetManager only wires it. States: open → closing → archived → deleted, and archived → open (reopen).
 *
 * - Start (§4): caps and depth, the child created as its parent's copy (handleCreate's `subTopic`), its own worktree or
 *   folder, the parent's soul.md and skills copied in, then the handoff as its first message. The parent's chat gets a
 *   line, and the parent agent a held note.
 * - Close (§9): `closing` persisted, one conclusion turn (10 minutes), then the conclusion card in the parent's chat and a
 *   held note; the child pauses, `archived`. A failed or late turn closes without a conclusion.
 * - Idle: 7 days with no activity archives without a conclusion turn. Reopen wakes it in the same folder (caps again).
 * - Retention: 30 days from activity and at least 7 days since archive, or over 20 archived per agent. Clean-only removal: uncommitted
 *   work raises Needs you instead (Keep, Commit to the branch, Discard), and nothing is removed until a person chooses.
 * - A child whose parent is gone is archived and deleted by the same rule. At start, a `closing` child finishes its close.
 *
 * Held notes (§9): the last 10 per parent, delivered with the parent's next eligible message and consumed only once that
 * delivery is accepted.
 */
import { conversionPlan, conversionSource, conversionSummary, type ConversionHost, type ConversionPreview } from "./sub-topic-conversion.js";
import { checkWorkspace, MAIN_BRANCH_REFUSAL, ownWorkspace, resolveMainCommit, workspaceHead, WORKSPACE_REFUSAL } from "./sub-topic-workspace.js";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import type { InstanceConfig } from "./types.js";
import type { LifecycleCreateArgs } from "./instance-lifecycle.js";
import {
  activeSince, capRefusalOf, childName, childrenOf, cleanTitle, conclusionPrompt, handoffText, handoffWindow, notesBlock, subTopicBranch, subTopicKeyOf, subTopicOf,
  SUB_TOPIC_ARCHIVED_PER_AGENT, SUB_TOPIC_BRIEF_MAX, SUB_TOPIC_CONCLUSION_TIMEOUT_MS, SUB_TOPIC_DEPTH_REFUSAL, SUB_TOPIC_IDLE_ARCHIVE_MS, SUB_TOPIC_IDLE_REMIND_MS,
  SUB_TOPIC_INHERITED_KEYS, SUB_TOPIC_MIN_ARCHIVE_MS, SUB_TOPIC_NOTES_HELD, SUB_TOPIC_RETENTION_MS, SUB_TOPIC_SUMMARY_MAX, SUB_TOPIC_TITLE_REFUSAL,
  type HandoffMessage, type SubTopicCapRefusal, type SubTopicNote, type SubTopicRefusal, type SubTopicRecord,
} from "./sub-topic.js";
import { copyParentFiles, present } from "./sub-topic-files.js";
import { WEB_CHAT_FILE } from "./web-chat-store.js";

/** What a status line in a web chat may carry for the page (sub-topic cards). */
export interface SubTopicLineMeta {
  kind: "converted" | "started" | "closed" | "archived_idle" | "reopened" | "proposal" | "idle_reminder";
  child?: string;
  title: string;
  /** "closed": the conclusion, or null when the turn didn't finish. */
  conclusion?: string | null;
  /** "closed": its worktree, when it holds uncommitted changes (the page words the line, C8). */
  uncommitted?: string;
  /** "proposal": its id. */
  proposal?: string;
  /** "idle_reminder": the idle stretch it was for (its buttons answer only while that stretch is current). */
  stretch?: string;
}

export interface SubTopicHost {
  conversion?: ConversionHost;
  classicParent?(name: string): InstanceConfig | undefined;
  verifyRoom?(name: string): Promise<boolean>;
  foldOrigin?(child: string, parent: string): void;
  instances(): Record<string, InstanceConfig>;
  save(): void;
  dataDir: string;
  agendHome: string;
  instanceDir(name: string): string;
  now(): number;
  /** Create the child through handleCreate's `subTopic` path. `admit` is asked at the commit itself (no await between it
   *  and the save): a refusal text stops the create. `beforeStart` runs after its commit, before its CLI starts. */
  create(args: LifecycleCreateArgs, subTopic: { parent: string; name: string; record: SubTopicRecord; inherited: Partial<InstanceConfig>;
    admit: () => string | null; beforeStart: (workDir: string) => void }): Promise<{ name: string } | { error: string }>;
  /** A Fleet message to an agent (the handoff, the conclusion prompt), as a record; true once accepted. */
  tell(name: string, text: string, opts?: SubTopicTell): Promise<boolean>;
  proposalChanged?(proposal: SubTopicProposal): void;
  /** #5733: post the idle reminder in the child's own chat (and its Discord thread, with buttons, when shared). */
  idleReminder?(child: string, title: string, stretch: string): void;
  /** #5733: the reminder was answered (kept open) or the child archived: its Discord buttons go. */
  settleIdleReminder?(child: string, outcome: "kept" | "archived"): void;
  /** A status line in an agent's web chat. */
  chatLine(instance: string, text: string, link: { label: string; route: string } | null, meta: SubTopicLineMeta): void;
  /** The agent's web chat up to and including `upTo` (`<boot>-<id>`), or all of it; oldest first. */
  history(instance: string, upTo?: string): HandoffMessage[] | null;
  /** Where a held note's carrying delivery stands: `key` is "human:<receipt id>" or "delivery:<outbox id>". */
  carryState(key: string): "delivered" | "failed" | "pending";
  /** The agent's first reply after `sinceMs`, or null. */
  replyAfter(instance: string, sinceMs: number): string | null;
  /** Pause an agent. A busy agent's pause takes no effect (the daemon pauses only an idle one): check `paused`. */
  pause(name: string): Promise<void>;
  /** Whether the agent is paused (or not running at all). */
  paused(name: string): boolean;
  wake(name: string): Promise<void>;
  lastActive(name: string): number;
  /** Delete a child by the clean-only rule; throws UncommittedWorktreeError (and the other refusals) as a delete does.
   *  `stillGranted` is asked through the removal itself (its stop, its worktree check, its delete), as a creator's delete is.
   *  A discard names what the person reviewed (`expectedWorktree`, the card's digest; "" when none could be made): the
   *  worktree is checked against it, and anything else there keeps it all (M-4539). */
  remove(name: string, discard: boolean, stillGranted: () => boolean, expectedWorktree?: string): Promise<void>;
  /** `git -C <cwd> <args>`: stdout, or throws. */
  git(cwd: string, args: string[]): Promise<string>;
  event(instance: string, kind: "sub_topic_started" | "sub_topic_closed" | "sub_topic_archived" | "sub_topic_reopened" | "sub_topic_deleted", data: Record<string, unknown>): void;
  cancelArchivedDeliveries?(child: string): void;
  needsYouChanged(): void;
  /** Tests: the conclusion turn's poll interval without real time. */
  sleep?(ms: number): Promise<void>;
  logger: { info(o: unknown, m: string): void; warn(o: unknown, m: string): void };
}

/** How the Fleet hands the conclusion prompt over: past an archived/closing child's delivery gate, after its running
 *  turn (waitForIdle), and `onInput` with the moment it goes into the pane, the fence for the conclusion reply. */
export interface SubTopicTell { system?: boolean; onInput?: (ms: number) => void; /** How long the hand-off waits for the child to be quiet. */ quietWaitMs?: number;
  /** This close still the current one (the same child, the same close, within its time): asked through the hand-off. */ stillCurrent?: () => boolean }

export interface SubTopicStart {
  discord?: false;
  parent: string;
  title: unknown;
  brief?: unknown;
  /** Who started it (a person's name). */
  startedBy: string;
  /** The parent's web message it branched from (`<boot>-<id>`). */
  branchMessage?: string;
  /** Agent-proposed: the parent's own summary (replaces the quoted history). */
  summary?: string;
  /** The web request's admission, asked again at the create's commit. */
  stillAdmitted?: () => boolean;
  /** Git worktree start point: "head" (default, chat sub-topics) or "main" (task card sub-topics). */
  startFrom?: "head" | "main";
}

export interface SubTopicProposal { discordMessage?: import("./sub-topic-proposal-discord.js").ProposalMessage; id: string; parent: string; title: string; brief: string; summary: string; at: number; state: "pending" | "starting" | "started" | "declined"; child?: string; by?: string }

/** A child whose deletion is waiting on a person: its worktree holds uncommitted work (§8). */
export interface SubTopicPendingDelete { child: string; parent: string; title: string; path: string; branch?: string; files?: string[]; changes: number | null; since: number;
  /** M-4539: the digest of the worktree as this card shows it (worktree-changes' discard preview). Discard removes only
   *  that: a worktree changed since keeps everything, and the card is made again from what is there now. */
  preview?: string;
  /** The archived child this choice is about: its start and archive times (a reopened or replaced child is another). */
  identity: string;
  /** This card's own id: a click names it, so an old card's click never answers a newer card for the same name. */
  id: string }

type UncommittedLike = Error & { code?: string; path?: string; changes?: number | null };

/** A carrying delivery that says nothing for this long holds its notes again. */
const SUB_TOPIC_CARRY_WAIT_MS = 15 * 60_000;

export class SubTopicController {
  private previews = new Map<string, ConversionPreview>();
  private notes = new Map<string, SubTopicNote[]>();
  private proposals = new Map<string, SubTopicProposal & { parentNonce: string }>();
  private pendingDeletes = new Map<string, SubTopicPendingDelete>();
  private closing = new Set<string>();
  private pausing = new Set<string>();
  /** Children with a deletion (or a pending choice's commit) under way: Reopen waits for it to end. */
  private removing = new Set<string>();
  /** Held notes a delivery carries, until its receipt says delivered (dropped) or failed (held again). In memory: a
   *  restart holds them all again — a note may then be told twice, never lost. */
  private carried = new Map<SubTopicNote, { key: string; at: number }>();
  private sweeping = false;

  constructor(private readonly host: SubTopicHost) {
    this.notes = this.load<SubTopicNote[]>("sub-topic-notes.json");
    this.proposals = this.load<SubTopicProposal & { parentNonce: string }>("sub-topic-proposals.json");
  }

  // ── persistence (two small files in the data folder) ─────────────────────────
  private load<T>(file: string): Map<string, T> {
    try {
      const raw: unknown = JSON.parse(readFileSync(join(this.host.dataDir, file), "utf8"));
      return raw && typeof raw === "object" && !Array.isArray(raw) ? new Map(Object.entries(raw as Record<string, T>)) : new Map();
    } catch { return new Map(); }
  }
  private store(file: string, map: Map<string, unknown>): void {
    const path = join(this.host.dataDir, file), tmp = `${path}.${process.pid}.tmp`;
    try { writeFileSync(tmp, JSON.stringify(Object.fromEntries(map)), { mode: 0o600 }); renameSync(tmp, path); }
    catch (err) { this.host.logger.warn({ err, file }, "Sub-topic state could not be saved"); }
  }

  private config(name: string): InstanceConfig | undefined {
    const all = this.host.instances();
    return Object.hasOwn(all, name) ? all[name] : this.host.classicParent?.(name);
  }
  private record(name: string): SubTopicRecord | null { return subTopicOf(this.config(name)); }
  private setRecord(name: string, change: (r: SubTopicRecord) => void): void {
    const config = this.config(name), record = subTopicOf(config);
    if (!config || !record) return;
    const next = structuredClone(record); change(next);
    config.sub_topic = next;
    try { this.host.save(); }
    catch (error) {
      if (config.sub_topic === next) config.sub_topic = record;
      throw error;
    }
    if (record.state !== "archived" && next.state === "archived") {
      this.host.cancelArchivedDeliveries?.(name);
      this.host.needsYouChanged();
    }
  }
  private iso(): string { return new Date(this.host.now()).toISOString(); }
  /** When a child was last active (its activity, else its start or reopen). */
  private active = (name: string): number => { const r = this.record(name); return r ? activeSince(r, this.host.lastActive(name)) : this.host.lastActive(name); };

  // ── held notes (§9) ─────────────────────────────────────────────────────────
  private ensureParentNonce(config: InstanceConfig): string {
    if (!config.agent_nonce) {
      config.agent_nonce = randomBytes(16).toString("hex");
      try { this.host.save(); }
      catch (error) { delete config.agent_nonce; throw error; }
    }
    return config.agent_nonce;
  }

  private parentCurrent(child: InstanceConfig): boolean {
    const room = subTopicOf(child)?.room;
    if (room !== undefined) return !!room && this.host.classicParent?.(child.parent!)?.agent_nonce === room;
    if (!Object.hasOwn(this.host.instances(), child.parent!)) return false;
    const parent = this.config(child.parent!);
    return !!parent && (!child.creator_nonce || child.creator_nonce === parent.agent_nonce);
  }

  private hold(parent: string, note: Omit<SubTopicNote, "at">): void {
    const config = this.config(parent);
    if (!config) return;
    const key = "nonce:" + this.ensureParentNonce(config);
    const list = [...(this.notes.get(key) ?? []), { ...note, at: this.host.now() }].slice(-SUB_TOPIC_NOTES_HELD);
    this.notes.set(key, list);
    this.store("sub-topic-notes.json", this.notes);
  }
  /**
   * The block for the parent's next eligible message: the notes no delivery is carrying. `carry(key)` binds them to that
   * delivery's receipt; they are dropped only once it says delivered, and held again when it fails (or says nothing for
   * 15 minutes). `rebind` moves a carry to the receipt made for it; `release` holds them again at once.
   */
  heldNotes(parent: string): { block: string; carry: (key: string) => void; rebind: (from: string, to: string) => void; release: (key: string) => void } {
    const owner = this.config(parent)?.agent_nonce;
    const nonce = owner && "nonce:" + owner;
    if (nonce) this.settleCarries(nonce);
    const held = nonce ? (this.notes.get(nonce) ?? []).filter(n => !this.carried.has(n)) : [];
    return {
      block: held.length ? notesBlock(held) : "",
      carry: key => { for (const n of held) this.carried.set(n, { key, at: this.host.now() }); },
      rebind: (from, to) => this.rebindCarry(from, to),
      release: key => this.releaseCarry(key),
    };
  }
  /** M-5518: the children whose conclusion hasn't reached `parent` yet: held, or in a delivery that isn't delivered. */
  waitingConclusions(parent: string): string[] {
    const owner = this.config(parent)?.agent_nonce;
    if (!owner) return [];
    this.settleCarries("nonce:" + owner);
    return [...new Set((this.notes.get("nonce:" + owner) ?? []).filter(n => n.kind === "closed").map(n => n.child))];
  }
  /** A carry moves to the receipt made for its delivery. */
  rebindCarry(from: string, to: string): void { for (const c of this.carried.values()) if (c.key === from) c.key = to; }
  /** The delivery didn't go: its notes are held again. */
  releaseCarry(key: string): void { for (const [n, c] of [...this.carried]) if (c.key === key) this.carried.delete(n); }
  private settleCarries(nonce: string): void {
    const list = this.notes.get(nonce) ?? [];
    const delivered = new Set<SubTopicNote>();
    for (const n of list) {
      const c = this.carried.get(n);
      if (!c) continue;
      const state = c.key.startsWith("pending:") ? "pending" : this.host.carryState(c.key);
      if (state === "delivered") delivered.add(n);
      else if (state === "failed" || this.host.now() - c.at > SUB_TOPIC_CARRY_WAIT_MS) this.carried.delete(n);
    }
    if (!delivered.size) return;
    for (const n of delivered) this.carried.delete(n);
    const rest = list.filter(n => !delivered.has(n));
    if (rest.length) this.notes.set(nonce, rest); else this.notes.delete(nonce);
    this.store("sub-topic-notes.json", this.notes);
  }

  // ── start (§4) ──────────────────────────────────────────────────────────────
  /**
   * M-4759: every refusal reaches the page with a code. Those it words by their own (a cap, a missing title, a message
   * gone) keep theirs; any other (a create refused, a folder, the parent changed) is "sub_topic_not_created", worded
   * without an id or an internal rule, and its text is logged.
   */
  async start(input: SubTopicStart): Promise<{ child: string } | SubTopicRefusal> {
    const r = await this.startOnce(input);
    if (!("error" in r) || r.code) return r;
    this.host.logger.warn({ parent: input.parent, err: r.error }, "A sub-topic could not be started");
    return { error: r.error, code: r.error === WORKSPACE_REFUSAL ? "sub_topic_workspace" : "sub_topic_not_created" };
  }

  private async startOnce(input: SubTopicStart): Promise<{ child: string } | SubTopicRefusal> {
    const parentConfig = this.config(input.parent);
    if (!parentConfig) return { error: `unknown agent: ${input.parent}` };
    if (parentConfig.workspace_read_only || subTopicOf(parentConfig) || parentConfig.parent) return { error: SUB_TOPIC_DEPTH_REFUSAL };
    if (parentConfig.runtime === "windows") return { error: "sub-topics are not available for Windows agents" };
    const classic = !Object.hasOwn(this.host.instances(), input.parent);
    if (classic && (!parentConfig.agent_nonce || !await this.host.verifyRoom?.(input.parent)
      || this.host.classicParent?.(input.parent)?.agent_nonce !== parentConfig.agent_nonce)) return { error: "Room unavailable" };
    const title = cleanTitle(input.title);
    if (!title) return { error: SUB_TOPIC_TITLE_REFUSAL, code: "sub_topic_title" };
    const brief = typeof input.brief === "string" ? input.brief.trim().slice(0, SUB_TOPIC_BRIEF_MAX) : "";
    const capped = capRefusalOf(this.host.instances(), input.parent, this.active);
    if (capped) return capped;
    // The history it starts from, up to the chosen message, read now: never past that point, and never a message that is gone.
    let history: HandoffMessage[] | undefined;
    if (input.summary === undefined) {
      const upTo = this.host.history(input.parent, input.branchMessage);
      if (!upTo) return { error: "That message is no longer in the chat.", code: "sub_topic_message_gone" };
      history = handoffWindow(upTo);
    }
    // Its nonce, else (an agent from before nonces) its very entry: a removed and re-made parent is another, whatever its folder.
    const pin = parentConfig.agent_nonce;
    const samePinned = (now: InstanceConfig | undefined): boolean => !!now && (pin ? now.agent_nonce === pin : now === parentConfig);
    // The cap refusal met at the commit, kept whole: its code and idle child go back to the page.
    let admitCap: SubTopicCapRefusal | null = null;
    const admit = (): string | null => {
      if (input.stillAdmitted && !input.stillAdmitted()) return "admin_only";
      if (!samePinned(this.config(input.parent))) return `${input.parent} changed while the sub-topic was starting.`;
      // M-4759 (Fable on #5472): the parent's tool_set as the start copied it, still, at the commit (one lowered meanwhile
      // creates nothing: the child is never above its parent).
      if (managed && this.config(input.parent)?.working_directory !== parentDir) return WORKSPACE_REFUSAL;
      if (this.config(input.parent)?.tool_set !== inherited.tool_set) return `${input.parent}'s tool_set changed while the sub-topic was starting.`;
      admitCap = capRefusalOf(this.host.instances(), input.parent, this.active);
      return admitCap?.error ?? null;
    };

    const instances = this.host.instances();
    // A name whose folder is still there (for example after a failed cleanup) is skipped too: never a
    // previous child's files or CLI session.
    const subTopicsRoot = join(this.host.agendHome, "sub-topics");
    let name: string;
    try { name = childName(instances, input.parent, n => existsSync(this.host.instanceDir(n)) || present(join(subTopicsRoot, n))); }
    catch { return { error: WORKSPACE_REFUSAL }; }
    const parentDir = parentConfig.working_directory.replace(/^~/, process.env.HOME || "~");
    const startFrom = input.startFrom === "main" ? "main" : "head";
    let top: string | null = null;
    const managed = ownWorkspace(this.host.agendHome, input.parent, parentDir);
    let resolvedStartPoint: string | null = null;
    if (managed) {
      try {
        resolvedStartPoint = await workspaceHead(this.host.agendHome, input.parent, name, (cwd, args) => this.host.git(cwd, args), startFrom);
        if (resolvedStartPoint) top = parentDir;
      } catch (err) {
        if ((err as Error)?.message === MAIN_BRANCH_REFUSAL) return { error: MAIN_BRANCH_REFUSAL, code: "sub_topic_main_missing" };
        return { error: WORKSPACE_REFUSAL };
      }
    } else {
      try { top = (await this.host.git(parentDir, ["rev-parse", "--show-toplevel"])).trim() || null; } catch { top = null; }
      if (top && startFrom === "main") {
        resolvedStartPoint = await resolveMainCommit(top, (cwd, args) => this.host.git(cwd, args));
        if (!resolvedStartPoint) {
          // Only an unborn repository (no commits at all) falls through to the empty-folder path;
          // never fall back to the parent's current HEAD when main is missing.
          const hasHead = await this.host.git(top, ["rev-parse", "--verify", "HEAD^{commit}"]).then(s => !!s.trim()).catch(() => false);
          const hasRefs = await this.host.git(top, ["for-each-ref", "--count=1"]).then(s => !!s.trim()).catch(() => true);
          if (!hasHead && !hasRefs) top = null;
          else return { error: MAIN_BRANCH_REFUSAL, code: "sub_topic_main_missing" };
        }
      }
    }

    const inherited: Partial<InstanceConfig> = {};
    for (const key of SUB_TOPIC_INHERITED_KEYS) if (parentConfig[key] !== undefined) (inherited as Record<string, unknown>)[key] = structuredClone(parentConfig[key]);
    const args: LifecycleCreateArgs = { topic_name: name, description: title };
    let folder: SubTopicRecord["folder"], branch: string | undefined, childDir: string;
    if (top) {
      folder = "worktree";
      branch = subTopicBranch(input.parent, title, name);
      try { await this.host.git(top, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]); branch = `${branch}-${name}`; } catch { /* free */ }
      const head = resolvedStartPoint ?? (await this.host.git(parentDir, ["rev-parse", "HEAD"]).catch(() => "")).trim();
      childDir = managed ? join(subTopicsRoot, name) : join(dirname(top), `${basename(top)}-${name}`);
      Object.assign(args, { directory: top, branch, worktree_path: childDir, ...(head ? { start_point: head } : {}) });
    } else {
      folder = "folder";
      childDir = join(subTopicsRoot, name);
      // A new folder of its own: the root is a real folder (not a link), and the child's folder is made here, fresh.
      try {
        if (managed) checkWorkspace(this.host.agendHome, input.parent, name, false);
        if (!present(subTopicsRoot)) mkdirSync(subTopicsRoot, { mode: 0o700 });
        if (lstatSync(subTopicsRoot).isSymbolicLink() || !lstatSync(subTopicsRoot).isDirectory()) return { error: `${subTopicsRoot} is not a folder` };
        mkdirSync(childDir, { mode: 0o700 });
      } catch (err) { return { error: managed ? WORKSPACE_REFUSAL : `the sub-topic's folder could not be made: ${(err as Error).message}` }; }
      args.directory = childDir;
    }
    if (classic) inherited.channel_id = parentConfig.channel_id;
    const record: SubTopicRecord = {
      ...(classic ? { room: pin } : {}),
      ...(input.discord === false ? { discord: false } : {}),
      title, started_by: input.startedBy, started_at: this.iso(), key: randomBytes(12).toString("base64url"), state: "open", folder,
      ...(branch ? { branch } : {}), ...(input.branchMessage ? { branch_message: input.branchMessage } : {}),
    };
    // Tracked paths aren't copied: the worktree has them from git.
    let trackedPaths = new Set<string>();
    if (top) {
      try { trackedPaths = new Set((await this.host.git(parentDir, ["ls-files", "-z", "--", "soul.md", ".claude/skills", ".agents/skills", ".grok/skills", ".kiro/skills"])).split("\0").filter(Boolean)); }
      catch { /* unknown: everything counts as tracked, nothing is copied */ trackedPaths = new Set(["*"]); }
    }
    const tracked = (rel: string): boolean => trackedPaths.has("*") || trackedPaths.has(rel) || [...trackedPaths].some(p => p.startsWith(`${rel}/`));
    const created = await this.host.create(args, {
      parent: input.parent, name, record, inherited, admit,
      beforeStart: (workDir) => {
        const copied = copyParentFiles(parentDir, workDir, this.host.instanceDir(name), tracked,
          (what, err) => this.host.logger.warn({ err, what, child: name }, "A sub-topic file was not copied"));
        if (copied.length) this.setRecord(name, r => { r.copied = copied; });
      },
    });
    if ("error" in created) { const cap = admitCap as SubTopicCapRefusal | null; return cap && cap.error === created.error ? cap : created; }

    if (!samePinned(this.config(input.parent))) return { child: name };
    const handoff = handoffText({
      parent: input.parent, startedBy: input.startedBy, title, ...(brief ? { brief } : {}),
      ...(input.summary !== undefined ? { summary: input.summary.slice(0, SUB_TOPIC_SUMMARY_MAX) } : { history: history ?? [] }),
      folder: top ? { kind: "worktree", path: childDir, branch: branch! } : { kind: "folder", path: childDir, parentPath: parentDir },
      historyPath: join(this.host.agendHome, "workspaces", input.parent, WEB_CHAT_FILE),
    });
    if (!await this.host.tell(name, handoff).catch(() => false)) this.host.logger.warn({ child: name }, "The sub-topic's handoff was not accepted");
    if (!samePinned(this.config(input.parent))) return { child: name };
    this.host.chatLine(input.parent, `Sub-topic started: ${title}`, { label: title, route: `/ui/chat/${encodeURIComponent(name)}` }, { kind: "started", child: name, title });
    this.hold(input.parent, { kind: "started", title, child: name });
    this.host.event(name, "sub_topic_started", { parent: input.parent, title, by: input.startedBy, folder, ...(branch ? { branch } : {}) });
    return { child: name };
  }

  // ── proposals (§4: an agent proposes, a person's click starts) ──────────────
  propose(parent: string, input: { title: unknown; brief?: unknown; summary?: unknown }): { id: string } | { error: string } {
    const config = this.config(parent);
    if (!config) return { error: `unknown agent: ${parent}` };
    if (subTopicOf(config) || config.parent) return { error: SUB_TOPIC_DEPTH_REFUSAL };
    if (!Object.hasOwn(this.host.instances(), parent)) return { error: "Room proposals are unavailable" };
    const title = cleanTitle(input.title);
    if (!title) return { error: SUB_TOPIC_TITLE_REFUSAL };
    const id = randomBytes(9).toString("base64url");
    const proposal = {
      parentNonce: this.ensureParentNonce(config),
      id, parent, title, at: this.host.now(), state: "pending" as const,
      brief: typeof input.brief === "string" ? input.brief.trim().slice(0, SUB_TOPIC_BRIEF_MAX) : "",
      summary: typeof input.summary === "string" ? input.summary.slice(0, SUB_TOPIC_SUMMARY_MAX) : "",
    };
    this.proposals.set(id, proposal);
    // Only the newest 100 are kept: an old card's click then finds nothing and starts nothing.
    for (const old of [...this.proposals.keys()].slice(0, Math.max(0, this.proposals.size - 100))) this.proposals.delete(old);
    this.store("sub-topic-proposals.json", this.proposals);
    this.host.chatLine(parent, `${parent} proposes a sub-topic: ${title}`, null, { kind: "proposal", title, proposal: id });
    return { id };
  }
  /** Sending to Discord can finish after a web answer. Bind only once and reconcile the latest state. */
  bindProposalMessage(id: string, card: import("./sub-topic-proposal-discord.js").ProposalMessage): void {
    const p = this.proposals.get(id);
    if (!p || !this.proposal(id) || p.discordMessage) return;
    p.discordMessage = card;
    this.store("sub-topic-proposals.json", this.proposals);
    if (p.state === "started" || p.state === "declined") this.host.proposalChanged?.(p);
  }

  proposal(id: string): SubTopicProposal | null {
    const p = this.proposals.get(id);
    return p?.parentNonce && p.parentNonce === this.config(p.parent)?.agent_nonce ? p : null;
  }
  proposalsOf(parent: string): SubTopicProposal[] { return [...this.proposals.values()].filter(p => p.parent === parent && this.proposal(p.id)); }
  /** A person's Start or Not now on a proposal card. `parent` is the chat the click came from. */
  async answer(id: string, parent: string, action: "start" | "decline", person: string, stillAdmitted?: () => boolean, discord?: false): Promise<{ child?: string } | SubTopicRefusal> {
    const p = this.proposals.get(id);
    if (!p || !this.proposal(id) || p.parent !== parent) return { error: "unknown proposal" };
    if (p.state !== "pending") return { error: "already answered" };
    if (action === "decline") {
      this.proposals.set(id, { ...p, state: "declined", by: person });
      this.store("sub-topic-proposals.json", this.proposals);
      this.host.proposalChanged?.(this.proposals.get(id)!);
      return {};
    }
    // Claimed while it starts: a Not now (or a second Start) meanwhile is "already answered", never overwritten.
    this.proposals.set(id, { ...p, state: "starting", by: person });
    const started = await this.start({ parent: p.parent, title: p.title, brief: p.brief, startedBy: `${person} (proposed by ${p.parent})`, summary: p.summary, discord,
      ...(stillAdmitted ? { stillAdmitted } : {}) }).catch((err: unknown) => ({ error: (err as Error).message }));
    // A Discord message may have been bound while start was awaiting creation.
    const claimed = this.proposals.get(id);
    if (!claimed) return started;
    if ("error" in started) {
      this.proposals.set(id, { ...p, discordMessage: claimed.discordMessage, state: "pending" });
      this.store("sub-topic-proposals.json", this.proposals);
      return started;
    }
    this.proposals.set(id, { ...claimed, state: "started", child: started.child, by: person });
    this.store("sub-topic-proposals.json", this.proposals);
    this.host.proposalChanged?.(this.proposals.get(id)!);
    return started;
  }

  // ── close (§9) ──────────────────────────────────────────────────────────────
  previewConversion(child: string, path: unknown = "") {
    const host = this.host.conversion, config = this.config(child), record = subTopicOf(config);
    if (!host || !config || !record || record.state !== "open" || !this.parentCurrent(config)
      || !host.idle(child)) return { error: "conversionBusy" };
    const source = conversionSource(child, config, this.config(config.parent!)!, host);
    if (!source.profiles.length) return { error: "conversionProfile" };
    if (typeof path !== "string") return { error: "conversionFolder" };
    const selected = path;
    if (selected && !source.canReference) return { error: "conversionFolder" };
    const folder = selected ? host.folder(selected) : undefined;
    if (folder === null) return { error: "conversionFolder" };
    const token = randomBytes(16).toString("hex");
    for (const [id, p] of this.previews) if (p.expires <= this.host.now() || this.previews.size >= 100) this.previews.delete(id);
    this.previews.set(token, { child, source, selected, folder, expires: this.host.now() + 600_000 });
    return { token, ...source, summary: conversionSummary(child, record.started_at, host.rows(child)) };
  }

  async convert(child: string, body: Record<string, unknown>, admitted: () => boolean) {
    const request = typeof body.token === "string" ? body.token : "";
    const record = this.record(child), host = this.host.conversion, preview = this.previews.get(request);
    if (!host || !admitted() || !record) return { error: "conversionBusy" };
    const prior = record.converted_to;
    if (prior && prior.request === request && this.config(prior.name)?.agent_nonce === prior.nonce) return { name: prior.name };
    if (!preview || preview.child !== child || record.state !== "open" || this.closing.has(child)
      || preview.expires <= this.host.now()) return { error: "conversionBusy" };
    if (preview.selected !== (body.path === undefined ? "" : body.path)) return { error: "conversionFolder" };
    if (!this.parentCurrent(this.config(child)!) || preview.source.key !== subTopicKeyOf(record)
      || preview.source.reopened !== record.reopened_at) return { error: "conversionBusy" };
    const plan = conversionPlan(preview, body);
    if (!plan) return { error: "conversionProfile" };
    const { name, nonce } = plan;
    const current = () => {
      const config = this.config(child), live = subTopicOf(config);
      if (!config || !live || !this.parentCurrent(config) || !admitted() || !host.idle(child)) return false;
      if (live.state !== "closing" || live.conversion?.nonce !== nonce || !this.host.paused(child)) return false;
      return JSON.stringify(conversionSource(child, config, this.config(config.parent!)!, host)) === JSON.stringify(preview.source)
        && (!preview.folder || !!host.folder(preview.selected!, preview.folder, nonce));
    };
    if (!host.idle(child)) return { error: "conversionBusy" };
    if (preview.folder && !host.folder(preview.selected!, preview.folder)) return { error: "conversionFolder" };
    if (this.config(name)) return { error: "conversionBusy" };
    this.closing.add(child);
    const marker = { name, nonce, request, wake: !this.host.paused(child) };
    try {
      this.setRecord(child, r => { r.state = "closing"; r.conversion = marker; });
      if (record.room && !await this.host.verifyRoom?.(preview.source.parent!)) return { error: "conversionBusy" };
      if (!admitted() || this.record(child)?.conversion?.nonce !== nonce || !host.idle(child)) return { error: "conversionBusy" };
      if (marker.wake) await this.host.pause(child);
      if (!current()) return { error: preview.folder ? "conversionFolder" : "conversionBusy" };
      if (!await host.launch({ ...plan, current })) return { error: preview.folder ? "referenceCancelled" : "conversionBusy" };
      const ready = () => current() && this.config(name)?.agent_nonce === nonce;
      if (!ready() || !await this.host.tell(name, plan.context, { stillCurrent: ready })
        || this.record(child)?.conversion?.nonce !== nonce || this.config(name)?.agent_nonce !== nonce) return { error: "conversionBusy" };
      this.setRecord(child, r => { if (r.conversion?.nonce === nonce) r.conversion.accepted = true; });
      this.previews.delete(request);
      return { name };
    } finally {
      try {
        const live = this.record(child)?.conversion;
        if (live?.nonce === nonce) await this.recoverConversion(child, live);
      } finally { this.closing.delete(child); }
    }
  }

  private async recoverConversion(child: string, marker: NonNullable<SubTopicRecord["conversion"]>) {
    const host = this.host.conversion;
    if (!host) return;
    const { name, nonce, request } = marker;
    if (!marker.accepted || this.config(name)?.agent_nonce !== nonce) {
      if (!await host.rollback(name, nonce) || this.record(child)?.conversion?.nonce !== nonce) return;
      this.setRecord(child, r => { r.state = "open"; delete r.conversion; });
      if (marker.wake && this.host.paused(child)) await this.host.wake(child);
      return;
    }
    const config = this.config(child)!;
    this.setRecord(child, r => {
      r.state = "archived"; r.archived_at = r.retention_from = this.iso(); r.archived_by = "converted";
      r.converted_to = { name, nonce, request };
      delete r.conversion; delete r.keep_open; delete r.idle_from; delete r.reminded_for;
    });
    if (this.record(child)?.reminder_message) {
      this.host.settleIdleReminder?.(child, "archived");
      this.setRecord(child, r => { delete r.reminder_message; });
    }
    if (this.parentCurrent(config)) this.host.chatLine(config.parent!, "Converted to " + name,
      { label: name, route: "/ui/chat/" + encodeURIComponent(name) }, { kind: "converted", child, title: name });
    this.host.event(child, "sub_topic_archived", { parent: config.parent, reason: "converted" });
  }

  /** Preserve the clock even if the daemon and chat history are gone at the next sweep. */
  private archive(child: string, reason: "close" | "idle" | "orphan", last = 0): void {
    // A failed history read must not strand a manual close or shorten retention.
    if (reason === "close") {
      try { last = this.active(child); }
      catch (err) { this.host.logger.warn({ err, child }, "Using the archive time because activity was unavailable"); }
    }
    this.setRecord(child, rec => {
      rec.state = "archived";
      rec.archived_at = this.iso();
      rec.archived_by = reason;
      rec.retention_from = last > 0 && last <= this.host.now() ? new Date(last).toISOString() : rec.archived_at;
      delete rec.closing_at;
      // #5733: Keep open is for an open child; once archived it follows normal retention.
      delete rec.keep_open; delete rec.idle_from; delete rec.reminded_for;
    });
    if (this.record(child)?.reminder_message) {
      this.host.settleIdleReminder?.(child, "archived");
      this.setRecord(child, rec => { delete rec.reminder_message; });
    }
  }

  /** #5733: an open child's title and its idle reminder's Discord message (null: not open, or no reminder bound). */
  idleReminderOf(child: string): { title: string; message: NonNullable<SubTopicRecord["reminder_message"]> } | null {
    const r = this.record(child);
    if (!r || r.state !== "open" || r.keep_open || !r.reminder_message || r.reminded_for !== this.stretchOf(child, r)) return null;
    return { title: r.title, message: r.reminder_message };
  }

  /** #5733: the current idle stretch (its last activity), as the reminder records it. */
  private stretchOf(child: string, r: SubTopicRecord): string {
    return new Date(activeSince(r, this.host.lastActive(child))).toISOString();
  }

  /** #5733: remember the reminder's Discord message, so only its buttons answer it. Only while that reminder still stands. */
  bindIdleReminder(child: string, stretch: string, message: NonNullable<SubTopicRecord["reminder_message"]>): boolean {
    const r = this.record(child);
    // Only while that reminder still stands: not kept open, not archived, no activity since (Prism on #5735).
    if (!r || r.state !== "open" || r.keep_open || r.reminded_for !== stretch || this.stretchOf(child, r) !== stretch) return false;
    this.setRecord(child, rec => { rec.reminder_message = message; });
    return true;
  }

  /** #5733 (Prism on #5735): a reminder's own Keep open / Archive now, from the web card. Acts only while that reminder
   *  still stands — open, not kept open, and its stretch the recorded and the live one — checked right before acting
   *  (after any confirmation). The ⋯ menu's Keep open and Archive don't come through here. */
  answerIdleReminder(child: string, stretch: string, action: "keep" | "archive"): { ok: true } | SubTopicRefusal {
    const r = this.record(child);
    if (!r || r.state !== "open" || r.keep_open || r.reminded_for !== stretch || this.stretchOf(child, r) !== stretch)
      return { error: "This reminder no longer applies.", code: "sub_topic_reminder_stale" };
    return action === "keep" ? this.setKeepOpen(child, true) : this.close(child);
  }

  /** #5733: a Fleet admin's Keep open on an open child. Off restarts the idle clock from now. */
  setKeepOpen(child: string, on: boolean): { ok: true } | SubTopicRefusal {
    const r = this.record(child);
    if (!r) return { error: `not a sub-topic: ${child}` };
    if (r.state !== "open") return { error: `${child} is ${r.state}`, code: "sub_topic_not_open" };
    // A repeated request changes nothing (Prism on #5735): a second off must not restart the clock again.
    if (!!r.keep_open === on) return { ok: true };
    this.setRecord(child, rec => {
      if (on) { rec.keep_open = true; delete rec.idle_from; }
      else { delete rec.keep_open; rec.idle_from = this.iso(); }
      delete rec.reminded_for;
    });
    if (this.record(child)?.reminder_message) {
      this.host.settleIdleReminder?.(child, on ? "kept" : "archived");
      this.setRecord(child, rec => { delete rec.reminder_message; });
    }
    return { ok: true };
  }

  /** A person's Close: returns at once; the conclusion turn runs in the background. */
  close(child: string): { ok: true } | { error: string } {
    const r = this.record(child);
    if (!r) return { error: `not a sub-topic: ${child}` };
    if (r.room !== undefined && !this.parentCurrent(this.config(child)!)) return { error: "Room unavailable" };
    if (r.state !== "open") return { error: `${child} is already ${r.state}` };
    this.setRecord(child, rec => { rec.state = "closing"; rec.closing_at = this.iso(); });
    this.startClose(child);
    return { ok: true };
  }

  private async runClose(child: string): Promise<void> {
    if (this.closing.has(child)) return;
    this.closing.add(child);
    try {
      const config = this.config(child), r = subTopicOf(config);
      if (!config || !r || r.state !== "closing") return;
      const asked = this.host.now(), deadline = asked + SUB_TOPIC_CONCLUSION_TIMEOUT_MS, pin = closeIdentity(r);
      // This close of this child, within its time: a reopen, a replacement or the deadline ends it.
      const stillClosing = (): boolean => { const now = this.record(child); return !!now && now.state === "closing" && closeIdentity(now) === pin && this.host.now() < deadline; };
      // The fence: the moment the prompt goes into the pane, after the child's running turn. A reply to that earlier
      // turn is never taken for the conclusion.
      let since: number | null = null;
      let conclusion: string | null = null;
      try {
        await this.host.wake(child);
        // The Fleet holds the prompt at the hand-off until the child is quiet (idle, observed after its last delivery,
        // nothing queued for its pane), within the conclusion's time: a message the person sent before Close is answered
        // first, never taken for the conclusion.
        const told = await this.host.tell(child, conclusionPrompt(config.parent!), { system: true, onInput: ms => { since = ms; },
          quietWaitMs: Math.max(0, deadline - this.host.now()), stillCurrent: stillClosing });
        if (told && since !== null) {
          while (stillClosing()) {
            conclusion = this.host.replyAfter(child, since!);
            if (conclusion !== null) break;
            await (this.host.sleep ?? (ms => new Promise<void>(res => setTimeout(res, ms))))(2000);
          }
        }
      } catch (err) { this.host.logger.warn({ err, child }, "The sub-topic's conclusion turn failed"); }
      await this.finishCloseOrArchive(child, conclusion, pin);
    } finally { this.closing.delete(child); }
  }

  /**
   * M-4572 (GrokCore on M-4571): a close in the background, never an unhandled rejection. Its failure is logged; the
   * child is archived by finishCloseOrArchive, so it never stays "closing" (each sweep would ask it again).
   */
  private startClose(child: string): void {
    void this.runClose(child).catch(err => this.host.logger.warn({ err, child }, "A sub-topic's close failed"));
  }
  /** finishClose of the close `pin` names, and when it throws, that close archived without a conclusion (the line may be
   *  missing). Another close of the same child (replaced, reopened and closed again) is never touched. */
  private async finishCloseOrArchive(child: string, conclusion: string | null, pin: string): Promise<void> {
    try { await this.finishClose(child, conclusion, pin); }
    catch (err) {
      this.host.logger.warn({ err, child }, "A sub-topic's close could not finish; it is archived without a conclusion");
      const now = this.record(child);
      if (!now || now.state !== "closing" || closeIdentity(now) !== pin) return;
      this.archive(child, "close");
      this.startPause(child);
    }
  }
  /** pauseArchived in the background, never an unhandled rejection. */
  private startPause(child: string): void {
    void this.pauseArchived(child).catch(err => this.host.logger.warn({ err, child }, "An archived sub-topic could not be paused"));
  }

  /** The child's worktree, when it holds uncommitted changes (or they can't be read). */
  private async uncommittedPath(child: string): Promise<string | undefined> {
    const config = this.config(child);
    if (!config?.worktree_source) return undefined;
    try {
      const { worktreeChanges } = await import("./worktree-changes.js");
      const state = await worktreeChanges(config, this.host.instanceDir(child));
      return state && state.changes !== 0 ? state.path : undefined;
    } catch { return undefined; }
  }

  private async finishClose(child: string, conclusion: string | null, pin?: string): Promise<void> {
    const config = this.config(child), r = subTopicOf(config);
    if (!config || !r || r.state !== "closing" || (pin !== undefined && closeIdentity(r) !== pin)) return;
    const closePin = closeIdentity(r);
    const parent = config.parent!;
    const uncommitted = await this.uncommittedPath(child);
    // Still this close of this child after the worktree read (a reopen or a replacement meanwhile ends it here).
    const now = this.record(child);
    if (!now || now.state !== "closing" || closeIdentity(now) !== closePin) return;
    // The text is the line as it reads without the page (search, the public link); the page words it from `meta`.
    const text = `Sub-topic archived: ${r.title}\n${conclusion ?? "It was archived without a conclusion, because the conclusion turn didn't finish."}`;
    if (this.parentCurrent(config)) {
      if (r.room && conclusion !== null) this.host.foldOrigin!(child, parent);
      this.host.chatLine(parent, text, { label: r.title, route: `/ui/chat/${encodeURIComponent(child)}` }, { kind: "closed", child, title: r.title, conclusion, ...(uncommitted ? { uncommitted } : {}) });
      this.hold(parent, conclusion !== null ? { kind: "closed", title: r.title, child, text: conclusion } : { kind: "closed_no_conclusion", title: r.title, child });
    }
    this.archive(child, "close");
    this.host.event(child, "sub_topic_closed", { parent, title: r.title, conclusion: conclusion !== null });
    // The conclusion reply is seen while the child's turn is still ending, and a busy agent's pause takes no effect.
    this.startPause(child);
  }

  /** Pause an archived child once it is idle: every 5 s for up to 2 minutes, until paused or reopened; the sweep retries. */
  private async pauseArchived(child: string): Promise<void> {
    if (this.pausing.has(child)) return;
    this.pausing.add(child);
    const sleep = this.host.sleep ?? (ms => new Promise<void>(res => setTimeout(res, ms)));
    try {
      for (let attempt = 0; attempt < 24; attempt++) {
        if (subTopicOf(this.config(child))?.state !== "archived" || this.host.paused(child)) return;
        await this.host.pause(child).catch(err => this.host.logger.warn({ err, child }, "An archived sub-topic could not be paused"));
        if (this.host.paused(child)) return;
        await sleep(5000);
      }
      this.host.logger.info({ child }, "An archived sub-topic is still busy; the next sweep pauses it");
    } finally { this.pausing.delete(child); }
  }

  // ── reopen ──────────────────────────────────────────────────────────────────
  async reopen(child: string): Promise<{ ok: true } | SubTopicRefusal> {
    const config = this.config(child), r = subTopicOf(config);
    if (!config || !r) return { error: `not a sub-topic: ${child}` };
    if (r.state !== "archived") return { error: `${child} is ${r.state}` };
    if (this.removing.has(child)) return { error: `${child} is being deleted` };
    if (!this.parentCurrent(config)) return { error: `${config.parent} is gone` };
    const capped = capRefusalOf(this.host.instances(), config.parent!, this.active, child);
    if (capped) return capped;
    this.setRecord(child, rec => { rec.state = "open"; rec.reopened_at = this.iso(); delete rec.archived_at; delete rec.retention_from; delete rec.archived_by; delete rec.converted_to; delete rec.keep; delete rec.keep_open; delete rec.idle_from; delete rec.reminded_for; delete rec.reminder_message; });
    this.pendingDeletes.delete(child);
    await this.host.wake(child);
    if (!this.parentCurrent(config)) return { ok: true };
    this.host.chatLine(config.parent!, `Sub-topic reopened: ${r.title}`, { label: r.title, route: `/ui/chat/${encodeURIComponent(child)}` }, { kind: "reopened", child, title: r.title });
    this.host.event(child, "sub_topic_reopened", { parent: config.parent });
    return { ok: true };
  }

  // ── the sweep: idle archive, orphans, retention (every 30 minutes, and at start) ──
  async sweep(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const now = this.host.now(), instances = this.host.instances();
      const children = Object.entries(instances).flatMap(([name, c]) => { const r = subTopicOf(c); return r ? [[name, r] as const] : []; });
      // M-4572 (GrokCore on M-4571): each child on its own — one that throws is logged, and the sweep goes on to the rest.
      for (const [name, r] of children) {
        try { await this.sweepChild(name, r); }
        catch (err) { this.host.logger.warn({ err, child: name }, "A sub-topic's sweep step failed; the sweep goes on"); }
      }
      // Orphans and the oldest archives over the cap are independent of time-based retention.
      // Each due child with its identity as selected (Prism on #5364): one replaced meanwhile is another, left alone.
      const due = new Map<string, string>();
      const byParent = new Map<string, Array<[string, SubTopicRecord]>>();
      for (const [name, config] of Object.entries(this.host.instances())) {
        const r = subTopicOf(config);
        if (!r || r.state !== "archived" || r.keep) continue;
        if (!this.parentCurrent(config)) { due.set(name, identityOf(r)); continue; }
        // After downtime a child may already be 30 days idle when first archived.
        // Leave a week to reopen it. Legacy archives keep their full 30 days from archive.
        if (r.archived_at) {
          const archived = Date.parse(r.archived_at);
          const last = r.retention_from == null ? archived : Date.parse(r.retention_from);
          const deadline = Math.max(last + SUB_TOPIC_RETENTION_MS, archived + SUB_TOPIC_MIN_ARCHIVE_MS);
          if (now >= deadline) due.set(name, identityOf(r));
        }
        byParent.set(config.parent!, [...(byParent.get(config.parent!) ?? []), [name, r]]);
      }
      for (const list of byParent.values()) {
        list.sort((a, b) => String(a[1].archived_at ?? "").localeCompare(String(b[1].archived_at ?? "")));
        for (const [name, r] of list.slice(0, Math.max(0, list.length - SUB_TOPIC_ARCHIVED_PER_AGENT))) due.set(name, identityOf(r));
      }
      for (const [name, identity] of due) {
        try {
          // Still the archive selected (not replaced, reopened or kept since): removed by that identity only.
          const r = this.record(name);
          if (r && r.state === "archived" && !r.keep && identityOf(r) === identity && !this.pendingDeletes.has(name)) await this.deleteChild(name, false, identity);
        } catch (err) { this.host.logger.warn({ err, child: name }, "A sub-topic's retention step failed; the sweep goes on"); }
      }
    } finally { this.sweeping = false; }
  }

  /**
   * One child's turn in the sweep: a cut-short close finishes; an idle (or orphaned) open child is archived. `r` is the
   * sweep's first read and other children were awaited since (Prism on #5364): every step acts only on the same child in
   * the same state now — the same close (its close identity), the same open spell (its start and reopen) — and judges
   * orphaned and idle from what is there now.
   */
  private async sweepChild(name: string, r: SubTopicRecord): Promise<void> {
    const liveConfig = this.config(name), live = subTopicOf(liveConfig);
    if (!liveConfig || !live || live.state !== r.state) return;
    if (live.conversion) {
      if (!this.closing.has(name)) await this.recoverConversion(name, live.conversion);
      return;
    }
    const orphan = !this.parentCurrent(liveConfig);
    if (r.state === "closing" && !this.closing.has(name)) {
      if (closeIdentity(live) !== closeIdentity(r)) return;
      // At start (or a close that was cut short): the close finishes. A closing child whose parent is gone closes
      // without a conclusion turn — this close only (its pin).
      if (orphan) await this.finishCloseOrArchive(name, null, closeIdentity(r)); else this.startClose(name);
      return;
    }
    if (r.state === "open") {
      if (live.started_at !== r.started_at || live.reopened_at !== r.reopened_at) return;
      // #5733: Keep open skips the idle archive (and with it the reminder); an orphan is still archived.
      if (!orphan && live.keep_open) return;
      const last = orphan ? 0 : activeSince(live, this.host.lastActive(name));
      const idle = this.host.now() - last;
      if (!orphan && idle < SUB_TOPIC_IDLE_ARCHIVE_MS) {
        // #5733: once per idle stretch, a day before the archive. Already 7 days idle (a late sweep): archived as before.
        const stretch = new Date(last).toISOString();
        // New activity since the reminder: it no longer applies. Its buttons go, on both surfaces (Prism on #5735).
        if (live.reminded_for && live.reminded_for !== stretch) {
          if (live.reminder_message) this.host.settleIdleReminder?.(name, "archived");
          this.setRecord(name, rec => { delete rec.reminded_for; delete rec.reminder_message; });
        }
        if (idle >= SUB_TOPIC_IDLE_REMIND_MS && this.record(name)?.reminded_for !== stretch) {
          this.setRecord(name, rec => { rec.reminded_for = stretch; });
          this.host.idleReminder?.(name, live.title, stretch);
        }
        return;
      }
      this.archive(name, orphan ? "orphan" : "idle", last);
      this.startPause(name);
      if (!orphan) {
        this.host.chatLine(liveConfig.parent!, `Sub-topic archived after 7 days idle: ${live.title}`, { label: live.title, route: `/ui/chat/${encodeURIComponent(name)}` }, { kind: "archived_idle", child: name, title: live.title });
        this.hold(liveConfig.parent!, { kind: "archived_idle", title: live.title, child: name });
      }
      this.host.event(name, "sub_topic_archived", { parent: liveConfig.parent, reason: orphan ? "orphan" : "idle" });
      return;
    }
    if (r.state === "archived" && !this.host.paused(name)) this.startPause(name);
  }

  /**
   * Delete by the clean-only rule; uncommitted work holds it for a person's choice (Needs you). Only the archived child
   * `identity` names (its start and archive): a reopened or replaced one is left alone. Reopen waits while it runs.
   */
  private async deleteChild(name: string, discard: boolean, identity: string, stillAdmitted?: () => boolean, expected?: string): Promise<{ ok: true } | { error: string }> {
    if (this.removing.has(name)) return { error: `${name} is being deleted` };
    this.removing.add(name);
    try { return await this.deleteNow(name, discard, identity, stillAdmitted, expected); } finally { this.removing.delete(name); }
  }
  private async deleteNow(name: string, discard: boolean, identity: string, stillAdmitted?: () => boolean, expected?: string): Promise<{ ok: true } | { error: string }> {
    const config = this.config(name), r = subTopicOf(config);
    if (!config || !r) return { error: `not a sub-topic: ${name}` };
    // Asked now and all through the removal: the same archived child (a Settings removal or a replacement meanwhile
    // makes it another), and the person's admission for a choice they made.
    const stillGranted = (): boolean => { const now = this.record(name); return !!now && now.state === "archived" && identityOf(now) === identity && (!stillAdmitted || stillAdmitted()); };
    if (!stillGranted()) return { error: `${name} changed; it was not deleted` };
    try {
      await this.host.remove(name, discard, stillGranted, ...(discard ? [expected ?? ""] : []));
      this.pendingDeletes.delete(name);
      const key = subTopicKeyOf(r);
      this.host.event(name, "sub_topic_deleted", { parent: config.parent, title: r.title, ...(key ? { key } : {}) });
      this.host.needsYouChanged();
      return { ok: true };
    } catch (err) {
      const e = err as UncommittedLike;
      if (e?.code === "uncommitted_changes") {
        const { files, preview } = await this.reviewed(config, name, !!r.branch);
        if (!stillGranted()) return { error: e.message };
        this.pendingDeletes.set(name, { ...(files.length ? { files } : {}), ...(preview ? { preview } : {}), child: name, parent: config.parent!, title: r.title, path: e.path ?? config.working_directory, ...(r.branch ? { branch: r.branch } : {}), changes: e.changes ?? null, since: this.host.now(), identity, id: randomBytes(9).toString("base64url") });
        this.host.needsYouChanged();
        return { error: e.message };
      }
      this.host.logger.warn({ err, child: name }, "A sub-topic could not be deleted; retention asks again later");
      return { error: (err as Error).message };
    }
  }

  /** The Needs you items: children whose deletion waits on a person. */
  pendingDeletions(): SubTopicPendingDelete[] {
    for (const name of this.pendingDeletes.keys()) if (!this.record(name)) this.pendingDeletes.delete(name);
    return [...this.pendingDeletes.values()];
  }

  /**
   * What the card shows: the worktree's discard digest (M-4539), then the files a commit would take (with a branch). The
   * digest is read first: a file that appears in between is listed but not in the digest, so a Discard then keeps it all.
   */
  private async reviewed(config: InstanceConfig, child: string, branch: boolean): Promise<{ files: string[]; preview?: string }> {
    const { worktreeChanges } = await import("./worktree-changes.js");
    // A worktree that can't be previewed (a nested repository) gets no digest: its Discard then keeps everything.
    const preview = (await worktreeChanges(config, this.host.instanceDir(child), undefined, true).catch(() => null))?.preview;
    const files = branch ? await this.commitPaths(config, child) : [];
    return { files, ...(preview ? { preview } : {}) };
  }

  private async commitPaths(config: InstanceConfig, child: string): Promise<string[]> {
    const { worktreeChanges } = await import("./worktree-changes.js");
    const paths: string[] = [];
    const state = await worktreeChanges(config, this.host.instanceDir(child), paths);
    const copied = new Set(config.sub_topic?.copied ?? []);
    return state?.changes != null ? paths.filter(file => !copied.has(file)) : [];
  }

  /** A person's choice on the uncommitted-work card: Keep, Commit to the branch, or Discard. */
  async resolvePendingDelete(child: string, action: "keep" | "commit" | "discard", id: string, stillAdmitted?: () => boolean): Promise<{ ok: true } | { error: string }> {
    const pending = this.pendingDeletes.get(child);
    const config = this.config(child), r = subTopicOf(config);
    if (!pending || pending.id !== id || !config || !r) return { error: "nothing is waiting for this sub-topic" };
    if (r.state !== "archived" || identityOf(r) !== pending.identity) {
      this.pendingDeletes.delete(child);
      this.host.needsYouChanged();
      return { error: `${child} changed; nothing was done` };
    }
    if (this.removing.has(child)) return { error: `${child} is being deleted` };
    if (action === "keep") {
      this.setRecord(child, rec => { rec.keep = true; });
      this.pendingDeletes.delete(child);
      this.host.needsYouChanged();
      return { ok: true };
    }
    if (action === "commit") {
      this.removing.add(child);
      try {
        // The person's click, with the repo's own identity and hooks. The copied files stay out: they are the parent's.
        // Preserve the manual review requirement for copies already staged. Limit both Git writes to the card.
        // The grant (the same archived child, the person's admission) is asked before each write: ended before `add`,
        // nothing is written; ended between `add` and `commit`, the work stays staged, uncommitted, and nothing is deleted.
        const dir = config.working_directory, copied = new Set(r.copied ?? []);
        const granted = (): boolean => { const now = this.record(child); return !!now && now.state === "archived" && identityOf(now) === pending.identity && (!stillAdmitted || stillAdmitted()); };
        try {
          const staged = (await this.host.git(dir, ["diff", "--cached", "--name-only", "-z"])).split("\0").filter(Boolean);
          const mixed = staged.filter(p => copied.has(p));
          if (mixed.length) return { error: `copied files are staged in ${dir} (${mixed.join(", ")}): commit there yourself, or Discard` };
          if (!granted()) return { error: `${child} changed; nothing was done` };
          const shown = new Set(pending.files);
          const paths = (await this.commitPaths(config, child)).filter(file => shown.has(file));
          if (!paths.length) return { error: "private_worktree_files" };
          const specs = paths.map(file => `:(literal)${file}`);
          if (!granted()) return { error: `${child} changed; nothing was done` };
          await this.host.git(dir, ["add", "--", ...specs]);
          if (!granted()) return { error: `${child} changed: its work is staged in ${dir}, not committed, and nothing was deleted` };
          await this.host.git(dir, ["commit", "-q", "-m", `Sub-topic ${r.title}: work left uncommitted when it was deleted`, "--only", "--", ...specs]);
        } catch (err) { return { error: `the commit failed: ${(err as Error).message}` }; }
        // The card stays until the removal is done: a removal that fails another way leaves it as it was (M-4539).
        const result = await this.deleteNow(child, false, pending.identity, stillAdmitted);
        const now = this.pendingDeletes.get(child);
        return now && now !== pending ? { error: "private_worktree_files" } : result;
      } finally { this.removing.delete(child); }
    }
    // M-4539: Discard removes the worktree the person reviewed on this card, checked against its digest. Changed since,
    // nothing is removed and the card is made again from what is there now; any other failure leaves the card as it was.
    // The card goes only once the removal is done.
    return this.deleteChild(child, true, pending.identity, stillAdmitted, pending.preview ?? "");
  }
}

/** An archived child's identity for a deletion: its start and archive times (a reopen or a new child changes it). */
function identityOf(r: SubTopicRecord): string { return `${r.started_at}|${r.archived_at ?? ""}`; }
/** This close of a child: its start and close times (a reopen and a new Close is another close). */
function closeIdentity(r: SubTopicRecord): string { return `${r.started_at}|${r.closing_at ?? ""}`; }
