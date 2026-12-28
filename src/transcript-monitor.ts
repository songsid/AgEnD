import { claudeSafeguardError } from "./claude-safeguards.js";
import { ClaudeTurnBoundaries, type ClaudeTurnBinding } from "./claude-turn-boundaries.js";
import { parseClaudeRequestObservation } from "./claude-request-observation.js";
import { claudeTranscriptRecord, claudeTranscriptLongHead } from "./transcript-records.js";
import { readStartupTailRecords } from "./log-steps.js";
import { parseClaudeModelRecord, type ClaudeModelLaunch } from "./claude-model-observation.js";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Logger } from "./logger.js";
import type { TranscriptCheckpoint, TranscriptSource } from "./transcript-sources.js";
import { validateRuntimeTranscriptReference, type RuntimeTranscriptReference } from "./runtime-pane-transcript-protocol.js";
import { LOOKS_PER_POLL, isClaudeAssistantHead, lastLineBoundary, readNewLines, readWholeLine, resolveLongLines } from "./transcript-jsonl.js";
import { StatuslineWindows, autocompactPointOf, type AutocompactPoint } from "./context-window.js";
import { claudeCompactionOf } from "./compaction-divider.js";

/** The main transcript identified by this Claude launch's status hook, including in rooms without a monitor. */
export function claudeStatuslineBinding(instanceDir: string, launch: ClaudeModelLaunch): ClaudeTurnBinding | null {
  try {
    const path = join(instanceDir, "statusline.json");
    if (statSync(path).size > 65536) return null;
    const hook = JSON.parse(readFileSync(path, "utf8"));
    if (hook._agendLaunchId !== launch.id || typeof hook.session_id !== "string"
      || typeof hook.transcript_path !== "string"
      || basename(hook.transcript_path) !== `${hook.session_id}.jsonl` || /[\\/]subagents[\\/]/.test(hook.transcript_path)) return null;
    return { launchId: launch.id, startedAt: launch.startedAt, sessionId: hook.session_id, transcriptPath: hook.transcript_path };
  } catch { return null; }
}

/**
 * How far before this monitor's attach boundary a record read from a file's start may still be this run's own: the CLI
 * can be spawned a moment before the monitor is built. A copied conversation's records are minutes to weeks older.
 */
export const HISTORY_SKEW_MS = 5_000;

/**
 * Emits tool_use / tool_result / assistant_text events off the CLI's own
 * conversation record.
 *
 * Two modes:
 *  - claude-code (default): follow the transcript JSONL named by
 *    statusline.json, with a persisted byte offset. Built in because it
 *    predates the pluggable sources.
 *  - other backends: delegate to a {@link TranscriptSource} (codex rollouts,
 *    kiro session JSONL, opencode sqlite — see transcript-sources.ts).
 */
export class TranscriptMonitor extends EventEmitter {
  private byteOffset: number = 0;
  /** #1218 P0: the offset is inside a long line being skipped (readNewLines `skipping`). */
  private skipping = false;
  /** #1218 P0: a long assistant line being skipped, to be read whole once its end is found. */
  private pendingLong: { offset: number } | null = null;
  private transcriptPath: string | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private offsetFile: string;
  private polling = false; // reentry guard for pollIncrement
  private generation = 0;
  private modelResetAt = 0;
  private readonly claudeTurns = new ClaudeTurnBoundaries();

  /**
   * #2834: since when a transcript counts as this run's own (read from its start): when this monitor began, moved to each
   * re-baseline (resetOffset) — a file born before that is history, already seen or not ours to replay (#2835 review).
   */
  private attachBoundary: number;
  /**
   * The quota spam after a profile switch: a file read from its START (a replaced transcript, or one created after the
   * attach boundary) can carry history — a resume or a profile switch writes a NEW file holding the whole conversation
   * so far. Claude's alarm records in it (its usage-limit pauses, its failed API calls) are not news: an alarm record
   * whose own timestamp is not after this is history and is not told. 0: nothing read from a start (no filter).
   */
  private historyBefore = 0;
  /** The newest record timestamp read from any transcript (what a replacement's copy of it already was). */
  private seenThrough = 0;

  /**
   * M-4083: the launch a credential request is proven against, read live (the daemon's current backend launch). Model
   * observation keeps its own launch; credentials must follow every wake and respawn. Unset: the model launch.
   */
  credentialLaunch?: () => ClaudeModelLaunch | undefined;

  constructor(
    private instanceDir: string,
    private logger: Logger,
    private source: TranscriptSource | null = null,
    private modelLaunch?: () => ClaudeModelLaunch | undefined,
    private requestContextTurnEvents = false,
  ) {
    super();
    this.attachBoundary = Date.now();
    this.offsetFile = join(instanceDir, "transcript-offset");
    // Persisted offsets are only meaningful for the claude-code transcript;
    // sources re-resolve and re-baseline themselves (a stale byte offset into
    // a codex rollout that no longer exists would be nonsense).
    if (!this.source) this.loadOffset();
  }

  private loadOffset(): void {
    try {
      if (existsSync(this.offsetFile)) {
        const data = JSON.parse(readFileSync(this.offsetFile, "utf-8"));
        this.byteOffset = data.offset ?? 0;
        this.skipping = false;
        this.pendingLong = null;
        this.transcriptPath = data.path ?? null;
      }
    } catch {
      // Start fresh if corrupt
    }
  }

  private saveOffset(): void {
    if (this.source) return;
    try {
      writeFileSync(this.offsetFile, JSON.stringify({
        offset: this.byteOffset,
        path: this.transcriptPath,
      }));
    } catch {
      // Non-critical — will re-read some entries on restart
    }
  }

  /** #1218: the transcript followed now — the source's, or claude-code's own — for the Log tab's on-demand read. */
  currentPath(): string | null { return this.source ? this.source.currentPath?.() ?? null : this.transcriptPath; }

  pinnedCodexThread(): string | null { return this.source?.pinnedCodexThread?.() ?? null; }

  observeCodexPaneThread(id: string): void {
    const previous = this.pinnedCodexThread();
    if (!previous || previous === id || !this.source?.forCodexPaneThread) return;
    // An old read can still be awaiting I/O. Its source and cursor stay isolated,
    // and both poll and checkpoint discard its result on the generation check.
    this.generation++;
    this.source = this.source.forCodexPaneThread(id);
    this.emit("reset");
    this.emit("workspace_reset");
  }

  /** M-4428: the statusline windows this monitor has read, to say which window an automatic compaction happened in. */
  private statuslineWindows = new StatuslineWindows();
  /**
   * The window in force when a point was written, only when this monitor's statusline reads bracket it (a replayed point
   * from before them, or one with a model switch around it, has none).
   */
  autocompactWindow(point: AutocompactPoint): number | null {
    return this.statuslineWindows.at(point.sessionId, point.at);
  }

  async resolveTranscriptPath(): Promise<string | null> {
    const statusFile = join(this.instanceDir, "statusline.json");
    if (existsSync(statusFile)) {
      try {
        const writtenAt = statSync(statusFile).mtimeMs;
        const data = JSON.parse(readFileSync(statusFile, "utf-8"));
        // M-4428: the window it reports and when it was written, when the read is not torn by a write in between.
        if (statSync(statusFile).mtimeMs === writtenAt) this.statuslineWindows.observe(data, writtenAt, Date.now());
        const launch = this.modelLaunch?.();
        if (launch && data._agendLaunchId === launch.id && typeof data.session_id === "string"
          && typeof data.transcript_path === "string" && basename(data.transcript_path) === `${data.session_id}.jsonl`
          && !/[\\/]subagents[\\/]/.test(data.transcript_path)) this.emit("model_context", data.session_id, data.model?.id);
        if (data.transcript_path) return data.transcript_path;
      } catch {
        // Status file may be partially written — retry on next poll
      }
    }
    return null;
  }

  /** Snapshot the active durable conversation before an outbox pane write. */
  async reconciliationRuntimeCheckpoint(): Promise<RuntimeTranscriptReference | null> {
    if (!this.source?.runtimeCheckpoint) return null;
    const generation = this.generation;
    const checkpoint = await this.source.runtimeCheckpoint();
    const turns = this.source.takeTurns?.() ?? [];
    if (turns.length && generation === this.generation) this.emit("turns", turns);
    if (generation !== this.generation || !checkpoint) return null;
    return validateRuntimeTranscriptReference(checkpoint);
  }

  /** Local checkpoint only. Native sources implement this as null and supply runtimeCheckpoint separately. */
  async reconciliationCheckpoint(): Promise<TranscriptCheckpoint | null> {
    if (this.source?.checkpoint) {
      const generation = this.generation;
      const previousPath = this.source.currentPath?.();
      const checkpoint = await this.source.checkpoint();
      if (generation !== this.generation) return null;
      // #1641 R3: what the checkpoint moved past (a switch's retract and carried-in start, a skipped boundary) reaches
      // the ledger before the delivery it guards — not at the next poll.
      const turns = this.source.takeTurns?.() ?? [];
      if (previousPath !== this.source.currentPath?.()) this.emit("workspace_reset");
      // Checkpoints skip tool records, but their consumed starts still end Follow's previous turn.
      // Normal polls use ordered workspace_follow records; do not reset again from their ledger batch.
      for (const turn of turns) {
        if (generation !== this.generation) return null;
        if (turn.kind === "start") this.emit("workspace_follow", { type: "turn" });
      }
      if (turns.length && generation === this.generation) this.emit("turns", turns);
      return generation === this.generation ? checkpoint : null;
    }
    const path = await this.resolveTranscriptPath();
    if (!path) return null;
    try {
      // A line boundary, not the size: a record being written now is read once complete (#1250).
      return { path, offset: await lastLineBoundary(path), sessionId: path };
    } catch {
      return null;
    }
  }

  /** #2834: the file was created after the attach boundary (its birth time; 0 or unavailable → not provable → false). */
  private createdThisRun(path: string): boolean {
    try {
      const born = statSync(path).birthtimeMs;
      // Born in a LATER millisecond than the boundary: Date.now() is whole ms while birthtimeMs keeps the fraction, so a
      // file written in the same millisecond the monitor began (or was reset) would otherwise count as new and replay its
      // history (main CI, #2835). Claude creates a session's file seconds after the spawn; a coarse kernel clock only
      // makes a file look older — the safe side (EOF baseline).
      return born > 0 && Math.floor(born) > this.attachBoundary;
    } catch {
      return false;
    }
  }

  async pollIncrement(): Promise<boolean> {
    // Reentry guard: setInterval keeps firing even when the previous poll is
    // still awaiting stat/read. Two concurrent runs would race on byteOffset
    // (both could read the same byte range and emit duplicate entries).
    if (this.polling) return false;
    this.polling = true;
    try {
      if (this.source) {
        await this.pollSource();
      } else {
        await this._doPoll();
      }
      return true;
    } finally {
      this.polling = false;
    }
  }

  private async pollSource(): Promise<void> {
    const generation = this.generation;
    try {
      const previousPath = this.source!.currentPath?.();
      const events = await this.source!.poll();
      if (generation !== this.generation) return;
      if (previousPath !== this.source!.currentPath?.()) this.emit("workspace_reset");
      for (const record of events.records ?? []) {
        if (generation !== this.generation) return;
        if (record[0] === "model_observation") {
          const session = this.source!.modelObservationSession?.();
          if (!session || record[1].sessionId !== session || record[1].at <= this.modelResetAt) continue;
          this.emit("model_context", session, undefined);
          if (generation !== this.generation || this.source!.modelObservationSession?.() !== session) continue;
        }
        this.emit(record[0], ...record.slice(1));
      }
      for (const use of events.toolUses) { if (generation !== this.generation) return; this.emit("tool_use", use.name, use.input); }
      for (const result of events.toolResults) { if (generation !== this.generation) return; this.emit("tool_result", result.name, undefined); }
      for (const text of events.assistantTexts) { if (generation !== this.generation) return; this.emit("assistant_text", text); }
      // #1510: one batch, in transcript order (the reply guard's turn ledger reads them together).
      if (events.turns?.length && generation === this.generation) this.emit("turns", events.turns);
      if (events.contextResets && generation === this.generation) this.emit("context_reset");
      for (const root of events.codexPackageMissingHost ?? []) { if (generation !== this.generation) return; this.emit("codex_package_missing_host", root); }
    } catch (err) {
      this.logger.debug({ err }, "TranscriptSource poll error");
    }
  }

  private async _doPoll(): Promise<void> {
    const generation = this.generation;
    // Always compare against the freshly resolved path — never just "do I
    // have a path". A resumed claude-code writes a NEW transcript after a
    // restart; a monitor pinned to the persisted previous path watches a file
    // that never grows again and reports nothing, with no error (#528 trap 1).
    const current = await this.resolveTranscriptPath();
    if (generation !== this.generation) return;
    if (current && current !== this.transcriptPath) {
      this.resetClaudeTurns();
      const replacedKnownTranscript = this.transcriptPath !== null;
      const fromStart = !replacedKnownTranscript && this.createdThisRun(current);
      let initialOffset = 0;
      if (!replacedKnownTranscript && !fromStart) {
        try { initialOffset = await lastLineBoundary(current); } catch { return; }
        if (generation !== this.generation) return;
      }
      this.emit("workspace_reset");
      if (generation !== this.generation) return;
      this.transcriptPath = current;
      if (replacedKnownTranscript) {
        // Work resumed during our own startup must be observable → read the
        // replacement from the top — but what it carries over is history for the alarms (historyBefore). One gap,
        // accepted: records the old file got after our last poll and before the switch are newer than seenThrough and
        // are told once from the copy (at most a poll interval's worth).
        this.historyBefore = Math.max(this.attachBoundary, this.seenThrough);
        this.byteOffset = 0;
        this.skipping = false;
        this.pendingLong = null;
        this.saveOffset();
      } else {
        // First-ever attach: baseline to EOF so history does not replay — to its last line boundary, so a
        // record being written right now is read once complete rather than lost (#1250). If the boundary cannot
        // be read, nothing is attached or saved and the next poll tries again (#1283 review): offset 0 would
        // replay the whole history. #2834: a transcript CREATED after this monitor began has no history — it is
        // this run's new session, whose first records (a failed first call, e.g. an exhausted credit balance) must
        // not be skipped: read it from the start. A filesystem without a creation time keeps the EOF baseline.
        try {
          this.byteOffset = initialOffset;
          if (!fromStart && this.modelLaunch?.()) {
            // Observation-only bounded tail: keep this launch's fast first metadata without replaying existing
            // text, tools, usage errors or status notes through their established EOF baseline.
            const tail = await readStartupTailRecords(current, { end: initialOffset, maxBytes: 8 * 1024 * 1024, maxLines: 2000 });
            if (generation !== this.generation || this.transcriptPath !== current) return;
            for (const item of tail.records) {
              let line = typeof item.record === "string" ? item.record : null;
              if (line === null && typeof item.record !== "string") line = await readWholeLine(current, item.at, item.record.bytes);
              if (generation !== this.generation || this.transcriptPath !== current) return;
              if (line !== null) { try { const entry = JSON.parse(line); this.processModelEntry(entry); this.processClaudeTurnEntry(entry);
                const autocompact = autocompactPointOf(entry); if (autocompact) this.emit("autocompact", autocompact); } catch { /* Malformed record. */ } }
            }
          }

          // A file created after the boundary can still be a COPY of an older conversation (a profile switch copies it
          // into the new profile): its records from before the boundary are history for the alarms. A new session's own
          // first records are written after the CLI started, which is after this monitor began (less a little skew).
          if (fromStart) this.historyBefore = Math.max(this.attachBoundary - HISTORY_SKEW_MS, this.seenThrough);
          this.skipping = false;
          this.pendingLong = null;
        } catch {
          this.transcriptPath = null;
          return;
        }
        this.saveOffset();
        return;
      }
    }
    if (!this.transcriptPath || !existsSync(this.transcriptPath)) return;

    try {
      // #1218 P0: bounded looks (READ_MAX_BYTES each), a few per poll, each awaited; the rest waits for the next poll.
      for (let look = 0; look < LOOKS_PER_POLL; look++) {
        const read = await readNewLines(this.transcriptPath, this.byteOffset, { skipping: this.skipping });
        if (generation !== this.generation) return;
        this.skipping = read.skipping;
        if (read.newOffset === this.byteOffset) break;
        this.byteOffset = read.newOffset;
        // An assistant line over the line limit (a long reply, a Write of a big file) is read whole (bounded):
        // its text and tool calls matter. A long tool result is known by its head.
        // C also needs the complete admitted user image to join its native terminal record. Keep the
        // existing whole-line byte bound, and leave legacy launches' long-tool-result behaviour alone.
        const resolved = await resolveLongLines(this.transcriptPath, read, this.pendingLong, head =>
          isClaudeAssistantHead(head) || this.requestContextTurnEvents &&
          (head.includes('"type":"user"') || /"message":\{[^{}]{0,400}?"role":"user"/.test(head)));
        if (generation !== this.generation) return;
        this.pendingLong = resolved.pending;
        for (const record of resolved.records) {
          if (generation !== this.generation) return;
          if ("long" in record) { this.processLongHead(record.long.head); continue; }
          try {
            const entry = JSON.parse(record.line);
            this.processEntry(entry);
          } catch {
            // Malformed complete JSONL line in transcript — skip
          }
        }
        this.saveOffset();
        if (!read.more) break;
      }
    } catch (err) {
      this.logger.debug({ err }, "TranscriptMonitor poll error");
    }
  }

  /**
   * #1218 P0: a line too long to parse (a tool result of MBs, a Write with a huge input) — what its head still says:
   * the results it carries (by tool_use_id) and the tools it calls (by name), so the bubble does not lose the step.
   */
  private processLongHead(head: string): void {
    claudeTranscriptLongHead(head, (...event) => { this.emit(event[0], ...event.slice(1)); });
  }

  /**
   * An alarm record (a usage-limit note, a failed API call): history when its own timestamp is not after `historyBefore`.
   * Claude stamps every record; one without a readable timestamp is judged as before (told) — `historyBefore` stays set
   * for the monitor's life, so treating it as history would silence every later live alarm of such a CLI.
   */
  private isHistoryAlarm(at: number): boolean {
    return this.historyBefore > 0 && Number.isFinite(at) && at <= this.historyBefore;
  }

  private processEntry(entry: any): void {
    const at = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
    const history = this.isHistoryAlarm(at);
    if (Number.isFinite(at) && at > this.seenThrough) this.seenThrough = at;
    if (!history && entry.type === "system" && entry.subtype === "compact_boundary" && entry.isSidechain !== true) {
      this.emit("context_reset");
      // M-4428 PR3: the chat's compaction line — live records only (history read at a start was told when it happened).
      const compaction = claudeCompactionOf(entry);
      if (compaction) this.emit("compaction", compaction);
    }
    // M-4428: where Claude last compacted on its own — history too (a real past compaction; the keeper keeps the newest).
    // Its window is only what this monitor's statusline reads show (autocompactWindow), never today's by default.
    const autocompact = autocompactPointOf(entry);
    if (autocompact) this.emit("autocompact", autocompact);
    // M-3791: private same-turn draft evidence; history is never a new answer.
    if (!history && Number.isFinite(at)) this.emit("reply_draft_record", entry);
    if (!history && !this.source && entry.isApiErrorMessage === true &&
        at > this.modelResetAt && at <= Date.now() + HISTORY_SKEW_MS) {
      const error = claudeSafeguardError(entry);
      const binding = error && this.claudeTurnBinding();
      if (error && binding && error.session === binding.sessionId && at >= binding.startedAt) {
        this.emit("claude_safeguard_stop", error);
      }
    }
    this.processModelEntry(entry);
    if(!history) { this.processCredentialEntry(entry); this.processClaudeTurnEntry(entry); }
    claudeTranscriptRecord(entry, (...event) => {
      // A copied record with no timestamp cannot prove that its file activity belongs to this launch.
      if (event[0] === "workspace_follow" && this.historyBefore > 0 && !Number.isFinite(at)) return;
      // Claude's alarm records (its status notes, its failed API calls) read from a start: history is not told again.
      if (history && (event[0] === "system_informational" || event[0] === "connector_auth_call" || event[0] === "api_error" || event[0] === "claude_session_refused" || event[0] === "workspace_follow")) {
        this.logger.debug({ at: entry.timestamp, event: event[0] }, "Transcript history: an old alarm record is not told again");
        return;
      }
      if (event[0] === "claude_session_refused") {
        const binding = this.claudeTurnBinding();
        if (!binding || binding.sessionId !== event[1] || event[2] < binding.startedAt ||
            event[2] <= this.modelResetAt || event[2] > Date.now() + HISTORY_SKEW_MS) return;
      }
      this.emit(event[0], ...event.slice(1));
    });
  }

  private resetClaudeTurns(): void {
    if (!this.requestContextTurnEvents) return;
    const events = this.claudeTurns.reset();
    if (events.length) this.emit("turns", events);
  }
  private claudeTurnBinding(): ClaudeTurnBinding | null {
    const launch = this.modelLaunch?.();
    if (!launch || !this.transcriptPath) return null;
    const binding = claudeStatuslineBinding(this.instanceDir, launch);
    return binding?.transcriptPath === this.transcriptPath ? binding : null;
  }
  private processClaudeTurnEntry(entry: unknown): void {
    if (!this.requestContextTurnEvents) return;
    const binding = this.claudeTurnBinding();
    if (!binding) { this.resetClaudeTurns(); return; }
    const at = typeof (entry as { timestamp?: unknown })?.timestamp === "string" ? Date.parse((entry as { timestamp: string }).timestamp) : NaN;
    if (Number.isFinite(at) && at <= this.modelResetAt) return;
    const events = this.claudeTurns.observe(entry, binding, Date.now());
    if (events.length) this.emit("turns", events);
  }

  private processCredentialEntry(entry:any):void {
    const record=parseClaudeRequestObservation(entry),launch=(this.credentialLaunch??this.modelLaunch)?.();
    if(!record||!launch||record.at<launch.startedAt||record.at<=this.modelResetAt||record.at>Date.now())return;
    try{
      const path=join(this.instanceDir,"statusline.json");if(statSync(path).size>65536)return;
      const hook=JSON.parse(readFileSync(path,"utf8"));
      if(hook._agendLaunchId!==launch.id||hook.session_id!==record.sessionId||typeof hook.transcript_path!=="string"||basename(hook.transcript_path)!==record.sessionId+".jsonl"||/[\\/]subagents[\\/]/.test(hook.transcript_path)||this.transcriptPath!==null&&this.transcriptPath!==hook.transcript_path)return;
      this.emit("claude_request",record,launch.id);
    }catch{/* No owned session proof, no credential promotion. */}
  }

  private processModelEntry(entry: any): void {
    // Independent of text/tool parsing: main-thread metadata only, under this launch's inherited hook marker.
    const observation = parseClaudeModelRecord(entry);
    if (observation && observation.at > this.modelResetAt && observation.at <= Date.now() + HISTORY_SKEW_MS) {
      try {
        const hook = JSON.parse(readFileSync(join(this.instanceDir, "statusline.json"), "utf-8"));
        const launch = this.modelLaunch?.();
        if (launch && observation.at >= launch.startedAt && hook._agendLaunchId === launch.id && hook.session_id === observation.sessionId
          && typeof hook.transcript_path === "string" && basename(hook.transcript_path) === `${observation.sessionId}.jsonl`
          && !/[\\/]subagents[\\/]/.test(hook.transcript_path)
          && (!this.transcriptPath || this.transcriptPath === hook.transcript_path)) {
          this.emit("model_observation", observation, hook.model?.id);
        }
      } catch { /* An old, partial or absent hook proves no active-session ownership. */ }
    }
  }

  startPolling(intervalMs = 2000): void {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => this.pollIncrement(), intervalMs);
  }

  async initialize(): Promise<void> { await this.source?.initialize?.(); }

  stop(): void {
    this.resetClaudeTurns();
    this.generation++;
    this.emit("workspace_reset");
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    // A paused instance must not keep a source's resources (kiro's store
    // handle, #1048); startPolling after wake lets the source reacquire them.
    this.source?.close?.();
    this.saveOffset();
  }

  /**
   * #1641: whether a transcript is being followed right now (its turn boundaries are evidence only then): polling, and
   * — for a source lane (codex's rollout) — the source's own word that its last poll found and read our transcript; a
   * source that cannot say is not following.
   */
  following(): boolean {
    if (this.source) return this.pollTimer !== null && this.source.following?.() === true;
    return this.transcriptPath !== null;
  }

  /** #1641 R2: whether the current turn's state is known (see TranscriptSource.turnStateKnown); a source that cannot say does not. */
  turnStateKnown(): boolean {
    return this.source ? this.source.turnStateKnown?.() === true : true;
  }

  setTranscriptPath(path: string): void {
    if (this.transcriptPath !== path) {
      this.resetOffset();
    }
    this.transcriptPath = path;
  }

  resetOffset(): void {
    this.resetClaudeTurns();
    this.generation++;
    this.modelResetAt = Date.now();
    this.attachBoundary = Date.now();
    // Read from the top again: what is there was written before this re-baseline.
    this.historyBefore = Math.max(this.attachBoundary - HISTORY_SKEW_MS, this.seenThrough);
    this.byteOffset = 0;
    this.skipping = false;
    this.pendingLong = null;
    this.transcriptPath = null;
    this.source?.reset();
    this.saveOffset();
    // #1641 R2: everything read before the re-baseline is about a transcript no longer followed from there.
    this.emit("reset");
  }
}
