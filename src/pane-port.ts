/** Terminal operations used by the daemon. A handle's object identity fences in-flight work. */
export interface PaneSize { columns: number; rows: number }
export type PaneKey = "Enter" | "Escape" | "Up" | "Down" | "Right" | "Left" | "C-c" | "C-q";
/** Internal only, never a runtime wire field: delivery means the daemon checked its backend's runtime dialogs;
 * composer callers and explicit identity-bound human card answers retain their separate policies. */
export interface PaneInputProof { kind: "composer" | "delivery" | "dialog"; screen: string; retryCount?: number; cancelTurn?: true;
  /** M-4399 PR2 (Prism #5158): the caller's own authority (a Hub link, its turn, its launch), checked again at the port's own
   *  send boundary — once its queue is ours — so a wait there cannot outlive it. */
  current?: () => boolean }
/** Metadata only: never includes pasted text, screen contents or credentials. */
export interface PaneInputDiagnostic { expectedSeq: number; observedSeq: number | null; operationId: string; commandSequence: number; action: "input" | "key" | "edit"; retryCount: number }
export interface PaneStatus { alive: boolean; exitCode?: number; pid?: number }
export interface PaneOutputEvent { paneId: string; windowId?: string; at: number }
export type PaneOutputEventName = `output:${string}`;

/**
 * M-5999: `dead`: the program ended, its window still shows its exit code and last output. `gone`: tmux answered, and the window is not there.
 * `unknown`: no answer that proves anything (a slow or cut read), so never a reason to call the program ended.
 */
export type WindowState = "alive" | "dead" | "gone" | "unknown";

export interface Pane {
  getLastInputDiagnostic?(): PaneInputDiagnostic | null;
  /** M-5063: leave the backend's faint input-box text (a prompt suggestion) out of plain captures. */
  setComposerFaint?(composer: import("./ansi-faint.js").ComposerFaint | null): void;
  createWindow(command: string, cwd: string, windowName?: string): Promise<string>;
  respawnWindow(command: string, cwd: string, admission?: () => void): Promise<void>;
  killWindow(): Promise<void>;
  killWindowConfirmed(): Promise<boolean>;
  isWindowAlive(): Promise<boolean>;
  /**
   * M-5413: whether a failed screen read means the window is gone (not that the read was slow or cut). A pane that can
   * tell needs no isWindowAlive() before its screen is read; one without it (a Windows agent's) is still asked first.
   */
  windowGone?(error: unknown): boolean;
  setRemainOnExit(): Promise<void>;
  getPaneStatus(): Promise<PaneStatus | null>;
  /** M-5999: what became of the program in this window. Optional: a pane without it is judged by getPaneStatus alone, never as "gone". */
  windowState?(): Promise<WindowState>;
  getWindowGeometry(): Promise<PaneSize & { mode: string }>;
  /**
   * M-5671: make the window this many rows for a while; null puts the configured size back. False: the window did not
   * take it (a person's own terminal is attached and sizes it). Optional: a pane without it keeps its size.
   */
  setTemporaryRows?(rows: number | null): Promise<boolean>;
  getPaneInputMode(): Promise<"raw" | "cooked" | "unknown">;
  /** M-2267: a tmux pane in copy-mode would take the Enter. Optional: a native pane has no tmux mode (absent = not in one). */
  paneInMode?(timeoutMs?: number): Promise<boolean | null>;
  sendKeys(text: string, proof?: PaneInputProof): Promise<boolean>;
  sendKeySequence(keys: readonly string[]): Promise<boolean>;
  sendSpecialKey(key: PaneKey, timeoutMs?: number, proof?: PaneInputProof): Promise<boolean>;
  deleteBackward(count: number, timeoutMs?: number, proof?: PaneInputProof): Promise<boolean>;
  getLastSendSpecialKeyError(): string | null;
  /** Positive zero-input evidence (local pre-write rejection or exact host ACK); a lost mutation ACK is never true. */
  lastInputWasNotSent?(): boolean;
  getLastPasteError(): string | null;
  isLastPasteFailureRecoverable(): boolean;
  pasteText(text: string, opts?: { retryEnter?: boolean }): Promise<boolean>;
  pasteBuffer(text: string, opts?: { guard?: () => boolean; timeoutMs?: number; proof?: PaneInputProof }): Promise<boolean>;
  pipeOutput(logPath: string): Promise<void>;
  /** M-3175: the pane process's pid (its shell). Optional: a native pane has none (a codex switch there is then never typed). */
  getPanePid?(): Promise<number | null>;
  capturePane(timeoutMs?: number): Promise<string>;
  /** M-5670: capture visible pane with SGR color attributes (`capture-pane -p -e`) for color-highlighted dialogs. */
  capturePaneStyled?(timeoutMs?: number): Promise<string>;
  capturePaneWithHistory(lines?: number, timeoutMs?: number): Promise<string>;
  capturePaneJoined(lines?: number): Promise<string>;
  getWindowId(): string;
  /** M-5388: the pane of the window this object just created, as tmux named it then; null when it must be looked up. */
  getCreatedPaneId?(): string | null;
}

/** Output timestamps are wall-clock times. Unknown/blind observations never prove idle. */
export interface PaneObservation {
  start(): void;
  stop(): void;
  registerWindow(id: string, paneId?: string): Promise<void>;
  unregisterWindow(id: string): void;
  getObservationResetAt(): number;
  isObservationBlind(): boolean;
  isIdle(id: string): boolean;
  getLastOutputAt(id: string): number | undefined;
  hasOutputSince(id: string, ts: number): boolean;
  waitForIdle(id: string, timeoutMs?: number): Promise<boolean>;
  waitUntilIdle(id: string, timeoutMs?: number, abandoned?: () => boolean): Promise<boolean>;
  waitForOutput(id: string, timeoutMs?: number): Promise<boolean>;
  on(event: PaneOutputEventName, listener: (event: PaneOutputEvent) => void): this;
  on(event: "safety_sweep", listener: (event: { at: number }) => void): this;
  removeListener(event: PaneOutputEventName, listener: (event: PaneOutputEvent) => void): this;
  removeListener(event: "safety_sweep", listener: (event: { at: number }) => void): this;
}

/** Session supervision stays with the host. PID methods refer only to host-local processes. */
export interface PaneHost {
  /** Only local hosts can prove a coordinator-local PID. */
  readonly executionHost?: "local" | "remote";
  bind(session: string, id: string, size?: PaneSize, observation?: PaneObservation): Pane;
  ensureSession(session: string): Promise<void>;
  sessionExists(session: string): Promise<boolean>;
  sessionExistsStrict(session: string): Promise<boolean>;
  killSession(session: string): Promise<void>;
  getServerPid(session: string): Promise<number | null>;
  listWindows(session: string, observation?: PaneObservation): Promise<Array<{ id: string; name: string }>>;
  listWindowsStrict(session: string, observation?: PaneObservation): Promise<Array<{ id: string; name: string }>>;
  getPanePid(session: string, id: string, timeoutMs?: number): Promise<number | null>;
  listPanePids(session: string, timeoutMs?: number): Promise<Array<{ pid: number; window: string }>>;
}
