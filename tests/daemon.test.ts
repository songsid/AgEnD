import { TEST_KIRO_COMPAT } from "./helpers/kiro-compat.js";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Daemon, PaneStateMachine } from "../src/daemon.js";
import type { InstanceConfig } from "../src/types.js";
import { ClaudeCodeBackend } from "../src/backend/claude-code.js";
import { AntigravityBackend } from "../src/backend/antigravity.js";
import { KiroBackend } from "../src/backend/kiro.js";
import { createBackend } from "../src/backend/factory.js";
import type { CliBackend } from "../src/backend/types.js";
import { mkdirSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import pino from "pino";
import { DeliveryStepLog } from "../src/delivery-steps.js";
import type { Logger } from "../src/logger.js";

const rootLogger = pino({ level: "silent" }) as Logger;

const makeConfig = (): InstanceConfig => ({
  working_directory: "/tmp/test",
  restart_policy: { max_retries: 10, backoff: "exponential", reset_after: 300 },
  context_guardian: { max_age_hours: 4, grace_period_ms: 600_000 },
  log_level: "info",
});

// M-5706: stop keys go only onto a screen that shows they are safe.
const AGY_IDLE = readFileSync("tests/fixtures/agy-1.3.1-idle-after-reply.pane.txt", "utf8");
const KIRO_IDLE = readFileSync("tests/fixtures/kiro-2.34.0-takeover-2682/legacy-idle.pane.txt", "utf8");
const KIRO_BUSY = "22% λ !> summarize the file\n\n⠹ Thinking...\n";

describe("Daemon", () => {
  it("creates transport-free children from one injected fleet logger", () => {
    const child = vi.fn(() => pino({ level: "silent" }));
    const sharedRoot = { child } as unknown as Logger;
    const before = process.listenerCount("exit");

    for (let i = 0; i < 30; i++) {
      new Daemon(`shared-${i}`, makeConfig(), `/tmp/shared-${i}`, false, undefined, undefined, sharedRoot);
    }

    expect(child).toHaveBeenCalledTimes(30);
    expect(child).toHaveBeenNthCalledWith(1, { instance: "shared-0" }, { level: "info" });
    expect(process.listenerCount("exit")).toBe(before);
  });

  it("constructs with valid config", () => {
    const backend = new ClaudeCodeBackend("/tmp/ccd-test-instance");
    const daemon = new Daemon("test", makeConfig(), "/tmp/ccd-test-instance", false, backend, undefined, rootLogger);
    expect(daemon).toBeDefined();
  });

  it("constructs with topic mode flag", () => {
    const backend = new ClaudeCodeBackend("/tmp/ccd-test-instance");
    const daemon = new Daemon("test", makeConfig(), "/tmp/ccd-test-instance", true, backend, undefined, rootLogger);
    expect(daemon).toBeDefined();
  });

  it("auto-confirms Kiro's clear prompt only after an armed /clear delivery", async () => {
    const backend = new KiroBackend("/tmp/kiro-clear-confirm-test", TEST_KIRO_COMPAT);
    const daemon = new Daemon(
      "kiro-clear-confirm",
      makeConfig(),
      "/tmp/kiro-clear-confirm-test",
      false,
      backend,
      undefined,
      rootLogger,
    );
    const tmux = {
      capturePane: vi.fn().mockResolvedValue(
        "Are you sure? This will erase the conversation history and cannot be undone. [y/n]:",
      ),
      sendKeys: vi.fn().mockResolvedValue(true),
      sendSpecialKey: vi.fn().mockResolvedValue(true),
    };
    (daemon as any).tmux = tmux;
    vi.spyOn(daemon as any, "wake").mockResolvedValue(undefined);
    const deliver = vi.spyOn(daemon as any, "deliverMessage").mockResolvedValue(true);

    (daemon as any).queueRawPaste("/clear", 0, true);
    await (daemon as any).pasteLock;

    expect(deliver).toHaveBeenCalledWith("/clear", undefined, expect.objectContaining({
      deliveryEpoch: 0,
      preserveExactBytes: true,
    }));
    expect(tmux.sendKeys).toHaveBeenCalledOnce();
    expect(tmux.sendKeys).toHaveBeenCalledWith("y");
    expect(tmux.sendSpecialKey).toHaveBeenCalledOnce();
    expect(tmux.sendSpecialKey).toHaveBeenCalledWith("Enter");

    tmux.sendKeys.mockClear();
    tmux.sendSpecialKey.mockClear();
    (daemon as any).queueRawPaste("/clear", 0, false);
    await (daemon as any).pasteLock;
    expect(tmux.sendKeys).not.toHaveBeenCalled();
    expect(tmux.sendSpecialKey).not.toHaveBeenCalled();
  });

  it("injects the effective runtime identity into backend instructions", () => {
    const instanceDir = "/tmp/codex-runtime-identity";
    const backend = createBackend("codex", instanceDir);
    const daemon = new Daemon(
      "classic-codex",
      { ...makeConfig(), backend: "codex", model: "gpt-5.6-sol" },
      instanceDir,
      true,
      backend,
      undefined,
      rootLogger,
      { kind: "classic", backend: "codex", model: "gpt-5.6-sol" },
    );

    const config = (daemon as any).buildBackendConfig();

    expect(config.instructions)
      .toContain("Runtime: kind=classic, backend=codex, model=gpt-5.6-sol.");
    expect(config.mcpServers.agend.env).toMatchObject({
      AGEND_INSTANCE_KIND: "classic",
      AGEND_BACKEND: "codex",
      AGEND_MODEL: "gpt-5.6-sol",
    });
  });

  it("sends agy's verified two-stage Ctrl+C shutdown sequence", async () => {
    const backend = new AntigravityBackend("/tmp/agy-test-instance");
    const daemon = new Daemon("agy-test", makeConfig(), "/tmp/agy-test-instance", false, backend, undefined, rootLogger);
    const sendSpecialKey = vi.fn().mockResolvedValue(true);
    (daemon as any).tmux = {
      sendKeys: vi.fn().mockResolvedValue(true),
      sendSpecialKey,
      capturePane: async () => AGY_IDLE,
    };

    await expect((daemon as any).sendQuitSequence()).resolves.toBe(true);

    expect(backend.getQuitCommand()).toBeNull();
    expect(sendSpecialKey.mock.calls).toEqual([["C-c"], ["C-c"]]);
  });

  it("stops agy gracefully with Ctrl+C twice before touching its process tree", async () => {
    const instanceDir = join(tmpdir(), `agy-graceful-stop-${Date.now()}-${Math.random()}`);
    mkdirSync(instanceDir, { recursive: true });
    const backend = new AntigravityBackend(instanceDir);
    const daemon = new Daemon(
      "agy-graceful-stop",
      { ...makeConfig(), working_directory: instanceDir },
      instanceDir,
      false,
      backend,
      undefined,
      rootLogger,
    );
    const sendSpecialKey = vi.fn().mockResolvedValue(true);
    const tmux = {
      sendKeys: vi.fn().mockResolvedValue(true),
      sendSpecialKey,
      getPaneStatus: vi.fn().mockResolvedValue({ alive: false, exitCode: 0 }),
      capturePane: async () => AGY_IDLE,
      getWindowId: vi.fn(() => "@agy"),
      killWindow: vi.fn().mockResolvedValue(undefined),
    };
    (daemon as any).tmux = tmux;
    const killProcessTree = vi.spyOn(daemon as any, "killProcessTree").mockResolvedValue(undefined);

    try {
      await daemon.stop();

      expect(sendSpecialKey.mock.calls).toEqual([["C-c"], ["C-c"]]);
      expect(tmux.getPaneStatus).toHaveBeenCalledOnce();
      expect(killProcessTree).not.toHaveBeenCalled();
      expect(tmux.killWindow).toHaveBeenCalledOnce();
    } finally {
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });

  it("cancels a busy Kiro turn, waits for readiness, then quits without a process signal", async () => {
    const instanceDir = join(tmpdir(), `kiro-graceful-stop-${Date.now()}-${Math.random()}`);
    mkdirSync(instanceDir, { recursive: true });
    const backend = new KiroBackend(instanceDir, {
      version: "kiro-cli 2.21.0",
      supportsLegacyUi: true,
      supportsTui: true,
      supportsV3: true,
      agentEngines: ["v2", "v1", "v3"],
      supportsEffortFlag: true,
      source: "version",
    });
    const daemon = new Daemon(
      "kiro-graceful-stop",
      { ...makeConfig(), backend: "kiro-cli", working_directory: instanceDir },
      instanceDir,
      false,
      backend,
      undefined,
      rootLogger,
    );
    // M-5706: the keys follow the screen: a turn, then (after the cancel key) the idle prompt, which shows the command.
    let screen = KIRO_BUSY;
    const sendKeys = vi.fn(async (text: string) => { screen = `${screen.trimEnd()} ${text}`; return true; });
    const sendSpecialKey = vi.fn(async (key: string) => { if (key === "C-c") screen = KIRO_IDLE; return true; });
    const tmux = {
      sendKeys,
      sendSpecialKey,
      getPaneStatus: vi.fn().mockResolvedValue({ alive: false, exitCode: 0 }),
      capturePane: async () => screen,
      getWindowId: vi.fn(() => "@kiro"),
      killWindow: vi.fn().mockResolvedValue(undefined),
    };
    (daemon as any).tmux = tmux;
    vi.spyOn(daemon as any, "paneReadinessForDelivery")
      .mockResolvedValueOnce("busy")
      .mockResolvedValueOnce("ready");
    const readyWait = vi.spyOn(daemon as any, "waitForPaneReadyForDelivery").mockResolvedValue(true);
    const killProcessTree = vi.spyOn(daemon as any, "killProcessTree").mockResolvedValue(undefined);

    try {
      await daemon.stop();

      expect(sendSpecialKey.mock.calls).toEqual([["C-c"], ["Enter"]]);
      expect(sendKeys).toHaveBeenCalledWith("/quit");
      expect(readyWait).toHaveBeenCalledWith("@kiro", 15_000);
      expect(killProcessTree).not.toHaveBeenCalled();
      expect(tmux.killWindow).toHaveBeenCalledOnce();
    } finally {
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });

  it("keeps Kiro stop bounded and escalates SIGTERM to SIGKILL when cancel cannot drain", async () => {
    vi.useFakeTimers();
    const instanceDir = join(tmpdir(), `kiro-stop-fallback-${Date.now()}-${Math.random()}`);
    mkdirSync(instanceDir, { recursive: true });
    const backend = new KiroBackend(instanceDir, {
      version: "kiro-cli 2.21.0",
      supportsLegacyUi: true,
      supportsTui: true,
      supportsV3: true,
      agentEngines: ["v2", "v1", "v3"],
      supportsEffortFlag: true,
      source: "version",
    });
    const daemon = new Daemon(
      "kiro-stop-fallback",
      { ...makeConfig(), backend: "kiro-cli", working_directory: instanceDir },
      instanceDir,
      false,
      backend,
      undefined,
      rootLogger,
    );
    const sendKeys = vi.fn().mockResolvedValue(true);
    const sendSpecialKey = vi.fn().mockResolvedValue(true);
    const tmux = {
      sendKeys,
      sendSpecialKey,
      getPaneStatus: vi.fn().mockResolvedValue({ alive: true }),
      capturePane: async () => KIRO_BUSY,
      getWindowId: vi.fn(() => "@kiro"),
      killWindow: vi.fn().mockResolvedValue(undefined),
    };
    (daemon as any).tmux = tmux;
    vi.spyOn(daemon as any, "paneReadinessForDelivery").mockResolvedValue("busy");
    vi.spyOn(daemon as any, "waitForPaneReadyForDelivery").mockResolvedValue(false);
    const killProcessTree = vi.spyOn(daemon as any, "killProcessTree").mockResolvedValue(undefined);

    try {
      const stopping = daemon.stop();
      await vi.runAllTimersAsync();
      await stopping;

      expect(sendSpecialKey.mock.calls).toEqual([["C-c"]]);
      expect(sendKeys).not.toHaveBeenCalled();
      // Signal order is the contract; each call also names why (#927).
      expect(killProcessTree.mock.calls.map((c: unknown[]) => c[0])).toEqual(["SIGTERM", "SIGKILL"]);
      expect(killProcessTree.mock.calls.every((c: unknown[]) => typeof c[1] === "string" && (c[1] as string).length > 0)).toBe(true);
      expect(tmux.killWindow).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });

  it("falls back from an unresponsive graceful quit to SIGTERM then SIGKILL", async () => {
    vi.useFakeTimers();
    const instanceDir = join(tmpdir(), `agy-stop-fallback-${Date.now()}-${Math.random()}`);
    mkdirSync(instanceDir, { recursive: true });
    const backend = new AntigravityBackend(instanceDir);
    const daemon = new Daemon(
      "agy-stop-fallback",
      { ...makeConfig(), working_directory: instanceDir },
      instanceDir,
      false,
      backend,
      undefined,
      rootLogger,
    );
    const tmux = {
      sendKeys: vi.fn().mockResolvedValue(true),
      sendSpecialKey: vi.fn().mockResolvedValue(true),
      getPaneStatus: vi.fn().mockResolvedValue({ alive: true }),
      capturePane: async () => AGY_IDLE,
      getWindowId: vi.fn(() => "@agy"),
      killWindow: vi.fn().mockResolvedValue(undefined),
    };
    (daemon as any).tmux = tmux;
    const killProcessTree = vi.spyOn(daemon as any, "killProcessTree").mockResolvedValue(undefined);

    try {
      const stopping = daemon.stop();
      await vi.runAllTimersAsync();
      await stopping;

      // Signal order is the contract; each call also names why (#927).
      expect(killProcessTree.mock.calls.map((c: unknown[]) => c[0])).toEqual(["SIGTERM", "SIGKILL"]);
      expect(killProcessTree.mock.calls.every((c: unknown[]) => typeof c[1] === "string" && (c[1] as string).length > 0)).toBe(true);
      expect(tmux.killWindow).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });

  it("enables MCP by default for Antigravity and preserves explicit CLI mode", () => {
    const instanceDir = "/tmp/agy-mcp-default";
    const backend = new AntigravityBackend(instanceDir);
    const mcpDaemon = new Daemon(
      "agy-mcp",
      { ...makeConfig(), backend: "antigravity" },
      instanceDir,
      true,
      backend,
      undefined,
      rootLogger,
    );
    expect((mcpDaemon as any).buildBackendConfig().mcpServers.agend).toBeDefined();
    // #1450 C5: the CLIs start AgEnD's MCP server on the Node this daemon runs on, never a `node` from their PATH.
    expect((mcpDaemon as any).buildBackendConfig().mcpServers.agend.command).toBe(process.execPath);

    const cliDaemon = new Daemon(
      "agy-cli",
      { ...makeConfig(), backend: "antigravity", agent_mode: "cli" },
      instanceDir,
      true,
      backend,
      undefined,
      rootLogger,
    );
    expect((cliDaemon as any).buildBackendConfig().mcpServers).toEqual({});
  });
});

describe("Daemon backend-native input queue delivery", () => {
  function makeDeliveryDaemon(backendName: "codex" | "claude-code" | "kiro-cli" | "antigravity" | "grok", idle: boolean, pane = "", paneBeforePaste?: string) {
    const instanceDir = join(tmpdir(), `agend-queued-input-${backendName}-${Date.now()}-${Math.random()}`);
    mkdirSync(instanceDir, { recursive: true });
    writeFileSync(join(instanceDir, "window-id"), "@queued");

    const backend: CliBackend = backendName === "kiro-cli" ? new KiroBackend(instanceDir, TEST_KIRO_COMPAT) : createBackend(backendName, instanceDir);
    // #3199: grok now reads its boxed prompt. These cases pin the no-native-queue /
    // readerless output-edge ladder (muse still takes it); the working reader is
    // grok-input-box-3199.test.ts.
    if (backendName === "grok") Object.assign(backend, { readInputRow: undefined });
    const control = {
      isIdle: vi.fn(() => idle),
      // Resolves true = the pane reached idle. It returns a boolean now so a wedged
      // pane can be reported as a delivery failure instead of silently absorbing
      // the queue; see the "wedged pane" case below.
      waitUntilIdle: vi.fn().mockResolvedValue(true),
      hasOutputSince: vi.fn(() => false),
      // Adaptive paste settle: no observable output → it degrades to the fixed
      // fallback delay, which these tests already zero via firstDeliveryDelay.
      getLastOutputAt: vi.fn((): number | undefined => undefined),
      getObservationResetAt: vi.fn(() => 0),
    };
    const daemon = new Daemon(
      `${backendName}-queue-test`,
      makeConfig(),
      instanceDir,
      false,
      backend,
      control as any,
      rootLogger,
    );
    // When a test supplies paneBeforePaste, the pane only shows `pane` once the
    // paste has happened — which is what the submission check needs, since it
    // judges by what the pane GAINED rather than by what it already held.
    let pasted = false;
    const tmux = {
      pasteBuffer: vi.fn(async () => { pasted = true; return true; }),
      sendSpecialKey: vi.fn().mockResolvedValue(true),
      capturePane: vi.fn(async () => (paneBeforePaste !== undefined && !pasted ? paneBeforePaste : pane)),
      // How a paste failure is read back off TmuxManager. A healthy paste
      // reports no error; the cases that need one reassign these.
      getLastPasteError: vi.fn((): string | null => null),
      isLastPasteFailureRecoverable: vi.fn(() => true),
    };
    (daemon as any).tmux = tmux;
    (daemon as any).firstDeliveryDelay = { consume: () => 0 };

    return { backend, control, daemon, instanceDir, tmux };
  }

  it("drops pre-cancel channel and raw deliveries but keeps post-cancel input", async () => {
    const { daemon, instanceDir } = makeDeliveryDaemon("claude-code", true);
    let releaseFirst!: () => void;
    let markFirstStarted!: () => void;
    const firstStarted = new Promise<void>(resolve => { markFirstStarted = resolve; });
    const firstBlocked = new Promise<void>(resolve => { releaseFirst = resolve; });
    const delivered: string[] = [];
    let calls = 0;
    (daemon as any).deliverMessage = vi.fn(async (text: string) => {
      delivered.push(text);
      if (++calls === 1) {
        markFirstStarted();
        await firstBlocked;
      }
      return true;
    });
    const meta = { from_instance: "sender", user: "sender", chat_id: "" };

    try {
      daemon.pushChannelMessage("already started", meta);
      await firstStarted;

      daemon.pushChannelMessage("queued before cancel", meta);
      (daemon as any).queueRawPaste("silent schedule before cancel");
      daemon.clearPendingDeliveries();

      // New input can arrive before the current PTY transaction finishes. It
      // captures the new epoch and must survive behind the invalidated entries.
      daemon.pushChannelMessage("late IPC delivery from old epoch", meta, undefined, 0);
      daemon.pushChannelMessage("user input after cancel", meta);
      (daemon as any).queueRawPaste("silent schedule after cancel");
      releaseFirst();
      await (daemon as any).pasteLock;

      expect(delivered.some(text => text.includes("already started"))).toBe(true);
      expect(delivered.some(text => text.includes("queued before cancel"))).toBe(false);
      expect(delivered.some(text => text.includes("late IPC delivery from old epoch"))).toBe(false);
      expect(delivered).not.toContain("silent schedule before cancel");
      expect(delivered.some(text => text.includes("user input after cancel"))).toBe(true);
      expect(delivered).toContain("silent schedule after cancel");
    } finally {
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });

  it("cancels a delivery that entered the idle wait but has not pasted yet", async () => {
    // A backend that waits for idle (grok; claude-code hands a busy delivery to its own queue since #1169).
    const { control, daemon, instanceDir, tmux } = makeDeliveryDaemon("grok", false);
    let releaseIdleWait!: (idle: boolean) => void;
    control.waitUntilIdle.mockImplementation(() => new Promise<boolean>(resolve => {
      releaseIdleWait = resolve;
    }));

    try {
      daemon.pushChannelMessage("waiting but not pasted", {
        from_instance: "sender", user: "sender", chat_id: "",
      });
      await vi.waitFor(() => expect(control.waitUntilIdle).toHaveBeenCalledOnce());

      daemon.clearPendingDeliveries();
      releaseIdleWait(true);
      await (daemon as any).pasteLock;

      expect(tmux.pasteBuffer).not.toHaveBeenCalled();
    } finally {
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });

  it("hands busy Codex input to its native queue with exactly one Enter when paste is visible", async () => {
    // A queued-input marker in a trusted Codex pane is positive proof. The old
    // synthetic "thinking…\n↳ queued work" pane had no live prompt/footer;
    // #910 correctly treats that unknown layout as unconfirmed instead.
    const before = [
      "• Working (9s • esc to interrupt)",
      "› Ask Codex to do anything",
      "  Context 63% left",
    ].join("\n");
    const after = [
      "• Working (9s • esc to interrupt)",
      "• Messages to be submitted after next tool call (press esc to interrupt and send immediately)",
      "  ↳ queued work",
      "› Ask Codex to do anything",
      "  Context 63% left",
    ].join("\n");
    const { backend, control, daemon, instanceDir, tmux } = makeDeliveryDaemon(
      "codex",
      false,
      after,
      before, // before the paste there is no queue marker to borrow
    );
    const queued = vi.fn();
    const delivered = vi.fn();
    const confirmed = vi.fn();
    daemon.on("message_queued", queued);
    daemon.on("message_delivered", delivered);
    daemon.on("message_confirmed", confirmed);

    try {
      expect(backend.supportsQueuedInput?.()).toBe(true);

      const result = await (daemon as any).deliverMessage("queued work", {
        chatId: "chat",
        messageId: "message",
      });

      expect(result).toBe(true);
      expect(control.waitUntilIdle).not.toHaveBeenCalled();
      expect(control.hasOutputSince).not.toHaveBeenCalled();
      expect(tmux.pasteBuffer).toHaveBeenCalledTimes(1);
      expect(tmux.pasteBuffer).toHaveBeenCalledWith("queued work");
      // Codex's update picker blocks delivery, so the dialog probe reads the
      // pane too — the exact number of captures is not a contract, but the
      // single paste and single Enter below are.
      expect(tmux.capturePane).toHaveBeenCalled();
      expect(tmux.sendSpecialKey).toHaveBeenCalledTimes(1);
      expect(tmux.sendSpecialKey).toHaveBeenCalledWith("Enter");
      expect(queued).toHaveBeenCalledOnce();
      expect(delivered).toHaveBeenCalledOnce();
      expect(confirmed).toHaveBeenCalledOnce();
    } finally {
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });

  it("does not re-paste an unproven busy Codex delivery", async () => {
    // Missing viewport evidence cannot prove Codex rejected a native-queue
    // paste. Do not duplicate an ambiguously accepted cross-instance request.
    const { control, daemon, instanceDir, tmux } = makeDeliveryDaemon(
      "codex",
      false,
      "working… redrawing…",
    );
    let pastes = 0;
    tmux.pasteBuffer.mockImplementation(async () => {
      if (++pastes >= 2) tmux.capturePane.mockResolvedValue("↳ queued work that was swallowed");
      return true;
    });
    const confirm = vi.fn().mockResolvedValue(true);
    (daemon as any).confirmBusyAfterEnter = confirm;
    const failed = vi.fn();
    const confirmed = vi.fn();
    daemon.on("message_failed", failed);
    daemon.on("message_confirmed", confirmed);

    try {
      const result = await (daemon as any).deliverMessage("queued work that was swallowed", {
        chatId: "chat",
        messageId: "message",
      });

      expect(result).toBe(false);
      expect(control.waitUntilIdle).toHaveBeenCalledOnce();
      expect(tmux.pasteBuffer).toHaveBeenCalledTimes(1);
      expect(confirmed).not.toHaveBeenCalled();
      expect(failed).not.toHaveBeenCalled();
    } finally {
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });

  it("does not emit a false failure for an unproven native-queue delivery", async () => {
    const { control, daemon, instanceDir, tmux } = makeDeliveryDaemon("codex", false, "still busy redraw");
    const confirm = vi.fn().mockResolvedValue(false);
    (daemon as any).confirmBusyAfterEnter = confirm;
    const failed = vi.fn();
    daemon.on("message_failed", failed);

    try {
      const result = await (daemon as any).deliverMessage("vanishing payload text", {
        chatId: "chat",
        messageId: "message",
      });

      expect(result).toBe(false);
      // No signature in the viewport is uncertainty, not permission to paste
      // a duplicate or tell the sender a definitive ❌.
      expect(control.waitUntilIdle).toHaveBeenCalled();
      expect(tmux.pasteBuffer).toHaveBeenCalledTimes(1);
      expect(failed).not.toHaveBeenCalled();
    } finally {
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });

  it("keeps the idle gate and confirmation path for backends without a native queue", async () => {
    // A backend with neither a native queue nor an input reader (grok here strips
    // the #3199 box reader; claude-code before #1200).
    const { backend, control, daemon, instanceDir, tmux } = makeDeliveryDaemon("grok", false);
    const confirm = vi.fn().mockResolvedValue(true);
    (daemon as any).confirmBusyAfterEnter = confirm;

    try {
      expect(backend.supportsQueuedInput?.()).toBeUndefined();

      const result = await (daemon as any).deliverMessage("wait for idle");

      expect(result).toBe(true);
      expect(control.waitUntilIdle).toHaveBeenCalledOnce();
      expect(tmux.sendSpecialKey).toHaveBeenCalledTimes(1);
      expect(confirm).toHaveBeenCalledOnce();
    } finally {
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });

  it("does not make Antigravity wait 30s for an unchanged periodic footer redraw", async () => {
    // #4948: agy's rules span the pane, and with its box reader a delivery is proven by the echo above the box after Enter.
    const rule = "─".repeat(120);
    const idlePane = `${rule}\n>\n${rule}\nContext 16% used`;
    const afterPane = `${rule}\n> deliver despite cosmetic redraw\n\n  ok\n\n${idlePane}`;
    const { backend, control, daemon, instanceDir, tmux } = makeDeliveryDaemon("antigravity", false, afterPane, idlePane);
    const machine = new PaneStateMachine(backend.getReadyPattern(), 600_000, 0, backend.getBusyPattern?.());
    machine.observe(idlePane, 500);
    (daemon as any).instanceStateMachine = machine;
    (daemon as any).instanceState = "idle";
    control.getLastOutputAt.mockReturnValue(1_000);
    const confirm = vi.fn().mockResolvedValue(true);
    (daemon as any).confirmBusyAfterEnter = confirm;

    try {
      expect(backend.hasPeriodicPaneRedraw?.()).toBe(true);
      // A stale idle observation must not bypass either newer output or a
      // control reconnect. Only a post-redraw capture makes the pane trusted.
      expect((daemon as any).isPaneIdleForDelivery("@queued")).toBe(false);
      machine.observe(idlePane, 2_000);
      expect((daemon as any).isPaneIdleForDelivery("@queued")).toBe(true);
      control.getObservationResetAt.mockReturnValue(2_500);
      expect((daemon as any).isPaneIdleForDelivery("@queued")).toBe(false);
      control.getObservationResetAt.mockReturnValue(0);

      expect(await (daemon as any).deliverMessage("deliver despite cosmetic redraw")).toBe(true);
      expect(control.waitUntilIdle).not.toHaveBeenCalled();
      expect(tmux.pasteBuffer).toHaveBeenCalledOnce();
    } finally {
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });

  it("keeps Codex structural idle proof behind the active state monitor", async () => {
    const { backend, control, daemon, instanceDir } = makeDeliveryDaemon("codex", false, "› Ask Codex to do anything");
    try {
      expect(backend.isPeriodicRedrawIdlePane?.("› Ask Codex to do anything\n  Context 16% left")).toBe(true);
      expect(await (daemon as any).waitForPaneIdleForDelivery("@queued", 100)).toBe(true);
      expect(control.waitUntilIdle).toHaveBeenCalledOnce();
    } finally {
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });

  it("always retries the first post-restart Enter for Kiro before trusting redraw output", async () => {
    // The pane shows Kiro's legacy prompt: the Enter-drop gate fails closed on
    // anything else (a blank stub is "not ready", not "nothing to strand into").
    const { backend, daemon, instanceDir, tmux } = makeDeliveryDaemon("kiro-cli", true, "51% !>");
    // Simulate the regression: Kiro's final startup redraw makes the pane look
    // busy even though it swallowed the first Enter. The ordinary conditional
    // confirmation would therefore return true and never send the retry.
    const confirm = vi.fn().mockResolvedValue(true);
    (daemon as any).confirmBusyAfterEnter = confirm;
    (daemon as any).firstDeliveryDelay = { consume: () => 501 };

    try {
      expect(backend.supportsQueuedInput?.()).toBeUndefined();
      expect(backend.requiresDeliveryEnterRetry?.()).toBe(true);

      const result = await (daemon as any).deliverMessage("first message after restart");

      expect(result).toBe(true);
      expect(tmux.pasteBuffer).toHaveBeenCalledOnce();
      expect(tmux.sendSpecialKey.mock.calls.filter((call: string[]) => call[0] === "Enter")).toHaveLength(2);
      expect(confirm).toHaveBeenCalledOnce();
    } finally {
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });

  it("retries Enter on later Kiro deliveries too — the swallow is not startup-only", async () => {
    // DELIBERATE ASSERTION FLIP (was: "does not add the Kiro-only retry to later
    // deliveries"). v2.1.2 stable field report: on a slow WSL2 host a large paste
    // is still rendering when the single Enter lands, kiro's legacy input swallows
    // it, and the paste's own late output satisfies confirmBusyAfterEnter — the
    // message is confirmed while its text sits unsubmitted. A bare extra Enter is
    // a no-op for kiro at an empty prompt AND during generation (verified live),
    // so every delivery gets the defensive retry.
    const { daemon, instanceDir, tmux } = makeDeliveryDaemon("kiro-cli", true, "51% !>");
    const confirm = vi.fn().mockResolvedValue(true);
    (daemon as any).confirmBusyAfterEnter = confirm;
    (daemon as any).firstDeliveryDelay = { consume: () => 500 };

    try {
      expect(await (daemon as any).deliverMessage("later message")).toBe(true);
      expect(tmux.sendSpecialKey.mock.calls.filter((call: string[]) => call[0] === "Enter")).toHaveLength(2);
    } finally {
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });

  it("does not add the Kiro retry to backends without the capability", async () => {
    const { daemon, instanceDir, tmux } = makeDeliveryDaemon("grok", true);
    const confirm = vi.fn().mockResolvedValue(true);
    (daemon as any).confirmBusyAfterEnter = confirm;
    (daemon as any).firstDeliveryDelay = { consume: () => 500 };

    try {
      expect(await (daemon as any).deliverMessage("plain message")).toBe(true);
      expect(tmux.sendSpecialKey.mock.calls.filter((call: string[]) => call[0] === "Enter")).toHaveLength(1);
    } finally {
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });

  it("reports a delivery failure when the pane never frees up", async () => {
    // waitUntilIdle used to have no timeout at all: a wedged pane held the
    // pasteLock forever and every message behind it queued silently, with no ❌ and
    // no log — the caller believed delivery was merely slow.
    const { control, daemon, instanceDir, tmux } = makeDeliveryDaemon("grok", false); // a backend that waits for idle (claude-code queues since #1169)
    control.waitUntilIdle.mockResolvedValue(false);
    const failed = vi.fn();
    daemon.on("message_failed", failed);

    try {
      const result = await (daemon as any).deliverMessage("into a wedged pane", {
        chatId: "chat",
        messageId: "message",
      });

      expect(result).toBe(false);
      expect(failed).toHaveBeenCalledOnce();
      // Nothing was pasted into the wedged CLI, where it would have sat
      // unsubmitted and had the next message land on top of it.
      expect(tmux.pasteBuffer).not.toHaveBeenCalled();
    } finally {
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });

  it("reports an accepted cross-instance paste failure back over IPC with its reason", async () => {
    const { daemon, instanceDir, tmux } = makeDeliveryDaemon("claude-code", true);
    tmux.pasteBuffer.mockResolvedValue(false);
    tmux.getLastPasteError = vi.fn(() => "load-buffer failed: ENOSPC");
    tmux.isLastPasteFailureRecoverable = vi.fn(() => false);
    const broadcast = vi.fn();
    (daemon as any).ipcServer = { broadcast };

    try {
      daemon.pushChannelMessage("handoff", {
        from_instance: "sender-session",
        correlation_id: "cid-large",
        user: "instance:sender-session",
        chat_id: "",
        message_id: "xmsg",
        thread_id: "",
      });
      await (daemon as any).pasteLock;
      expect(tmux.pasteBuffer).toHaveBeenCalledOnce();
      expect(broadcast).toHaveBeenCalledWith({
        type: "cross_instance_delivery_failed",
        senderSession: "sender-session",
        targetInstance: "claude-code-queue-test",
        correlationId: "cid-large",
        error: "delivery failed: phase=paste; proof=non-retryable-tmux-error",
      });
    } finally {
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });

  it("reports a failure when both Enters are swallowed instead of claiming success", async () => {
    // The message is sitting UNSUBMITTED in the CLI's input box. This used to
    // return true, leaving the reaction at 👀 forever while the next delivery
    // pasted on top — submitting two messages as one. (The output-edge ladder of a readerless backend: grok here strips
    // the #3199 box reader; claude-code reads its input box since #1200 and is covered in claude-input-box-1200.test.ts.)
    const { daemon, instanceDir, tmux } = makeDeliveryDaemon("grok", true);
    (daemon as any).confirmBusyAfterEnter = vi.fn().mockResolvedValue(false);
    const failed = vi.fn();
    const confirmed = vi.fn();
    daemon.on("message_failed", failed);
    daemon.on("message_confirmed", confirmed);

    try {
      const result = await (daemon as any).deliverMessage("never submitted", {
        chatId: "chat",
        messageId: "message",
      });

      expect(result).toBe(false);
      expect(failed).toHaveBeenCalledOnce();
      expect(confirmed).not.toHaveBeenCalled();
      expect(tmux.sendSpecialKey).toHaveBeenCalledTimes(2); // original + one retry
    } finally {
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });

  it("recovers a swallowed first Enter for Codex when it starts idle", async () => {
    // The first Enter is dropped and the text sits in the input row; the retry
    // submits it. Codex can be read, so the recovery is proven by the pane
    // rather than by "the pane printed something after Enter" — which, on a
    // freshly woken instance, is satisfied by the redraw that ate the Enter.
    const { control, daemon, instanceDir, tmux } = makeDeliveryDaemon("codex", true, "› Ask Codex to do anything\n  Context 63% left");
    const STRANDED = "› normal idle submission\n  Context 63% left";
    const SUBMITTED = "› normal idle submission\n• Working (1s)\n› Ask Codex to do anything\n  Context 63% left";
    let enters = 0;
    tmux.pasteBuffer.mockImplementation(async () => { tmux.capturePane.mockResolvedValue(STRANDED); return true; });
    tmux.sendSpecialKey.mockImplementation(async (key: string) => {
      if (key === "Enter" && ++enters >= 2) tmux.capturePane.mockResolvedValue(SUBMITTED);
      return true;
    });

    try {
      const result = await (daemon as any).deliverMessage("normal idle submission");

      expect(result).toBe(true);
      expect(enters, "one Enter swallowed, one that landed").toBe(2);
      // The wait belongs to the RETRY — an Enter is only re-sent once the
      // prompt is back. It is not an idle gate on the delivery itself, which
      // still pastes immediately into an idle pane (asserted above by the
      // paste happening before any wait).
      expect(control.waitUntilIdle).toHaveBeenCalledTimes(1);
    } finally {
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });
});

describe("Daemon snapshot", () => {
  let tmpDir: string;
  let daemon: Daemon;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `ccd-daemon-snap-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
    const backend = new ClaudeCodeBackend(tmpDir);
    daemon = new Daemon("test-snap", makeConfig(), tmpDir, false, backend, undefined, rootLogger);
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("writeRotationSnapshot creates rotation-state.json", () => {
    const snapshot = daemon.writeRotationSnapshot("context_full");
    const filePath = join(tmpDir, "rotation-state.json");
    expect(existsSync(filePath)).toBe(true);
    const written = JSON.parse(readFileSync(filePath, "utf-8"));
    expect(written.instance).toBe("test-snap");
    expect(written.reason).toBe("context_full");
    expect(snapshot.instance).toBe("test-snap");
  });

  it("buildSnapshotPrompt reads snapshot and deletes file", () => {
    // Write a snapshot file
    const snapshotData = {
      instance: "test-snap",
      reason: "max_age",
      created_at: new Date().toISOString(),
      working_directory: "/tmp/test",
      context_pct: 75,
      recent_user_messages: [{ text: "hello", ts: new Date().toISOString() }],
    };
    const filePath = join(tmpDir, "rotation-state.json");
    writeFileSync(filePath, JSON.stringify(snapshotData));
    expect(existsSync(filePath)).toBe(true);

    const result = (daemon as any).buildSnapshotPrompt();
    expect(result).toContain("Previous Session Snapshot");
    expect(result).toContain("max_age");
    expect(result).toContain("hello");

    // File is deleted after consumption to prevent stale re-injection on restart
    expect(existsSync(filePath)).toBe(false);
    // In-memory flag prevents re-injection within same daemon lifecycle
    expect((daemon as any).snapshotConsumed).toBe(true);
  });

  it("buildSnapshotPrompt returns null when no snapshot exists", () => {
    const result = (daemon as any).buildSnapshotPrompt();
    expect(result).toBeNull();
  });

  it("snapshotConsumed flag resets when new snapshot is written", () => {
    daemon.writeRotationSnapshot("context_full");
    const first = (daemon as any).buildSnapshotPrompt();
    expect(first).not.toBeNull();
    expect((daemon as any).snapshotConsumed).toBe(true);
    // Writing a new snapshot resets the flag
    daemon.writeRotationSnapshot("crash");
    expect((daemon as any).snapshotConsumed).toBe(false);
    const second = (daemon as any).buildSnapshotPrompt();
    expect(second).not.toBeNull();
  });
});

describe("Daemon failover cooldown", () => {
  let tmpDir: string;
  let daemon: Daemon;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `ccd-daemon-failover-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
    const backend = new ClaudeCodeBackend(tmpDir);
    daemon = new Daemon("test-failover", makeConfig(), tmpDir, false, backend, undefined, rootLogger);
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("suppresses failover errors within cooldown window", () => {
    // Simulate a recent failover
    (daemon as any).lastFailoverAt = Date.now();

    // The cooldown should be active (5 minutes)
    const cooldownMs = (Daemon as any).FAILOVER_COOLDOWN_MS;
    expect(cooldownMs).toBe(5 * 60_000);
    expect(Date.now() - (daemon as any).lastFailoverAt).toBeLessThan(cooldownMs);
  });

  it("allows failover after cooldown expires", () => {
    // Simulate a failover that happened 6 minutes ago
    (daemon as any).lastFailoverAt = Date.now() - 6 * 60_000;

    const cooldownMs = (Daemon as any).FAILOVER_COOLDOWN_MS;
    expect(Date.now() - (daemon as any).lastFailoverAt).toBeGreaterThan(cooldownMs);
  });

  it("lastFailoverAt starts at 0 (no cooldown on fresh daemon)", () => {
    expect((daemon as any).lastFailoverAt).toBe(0);
  });
});

describe("Daemon error monitor recovery", () => {
  let tmpDir: string;
  let daemon: Daemon;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `agend-error-monitor-${process.pid}-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
    const backend = new ClaudeCodeBackend(tmpDir);
    daemon = new Daemon("test-errors", makeConfig(), tmpDir, false, backend, undefined, rootLogger);
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("re-notifies after the recovery deadline when ready never matches", () => {
    const errors: unknown[] = [];
    daemon.on("pty_error", error => errors.push(error));
    // Not auth_error: since #2795 an auth match arms no gate until the token-free check confirms it.
    const pattern = {
      pattern: /AUTH_EXPIRED/,
      type: "model_error",
      action: "notify",
      message: "login required",
    };
    const now = 1_000_000;
    const timeout = (Daemon as any).ERROR_RECOVERY_TIMEOUT_MS;

    (daemon as any).evaluateErrorPatterns("AUTH_EXPIRED", [pattern], /READY/, now);
    expect(errors).toHaveLength(1);
    expect((daemon as any).errorWaitingForRecovery).toBe(true);

    (daemon as any).evaluateErrorPatterns("AUTH_EXPIRED", [pattern], /READY/, now + timeout);
    expect(errors).toHaveLength(1);

    (daemon as any).evaluateErrorPatterns("AUTH_EXPIRED", [pattern], /READY/, now + timeout + 1);
    expect(errors).toHaveLength(2);
    expect((daemon as any).errorRecoveryDeadlineAt).toBe(now + 2 * timeout + 1);
  });

  it("emits the real Codex quota pattern's formatted message through pty_error", () => {
    // Drives the actual daemon emit path with the actual backend pattern, so
    // neither the regex nor the message formatting is a test-local copy.
    const messages: string[] = [];
    daemon.on("pty_error", ({ message }) => messages.push(message));
    const patterns = createBackend("codex", tmpDir).getErrorPatterns!();
    const pane = "⚠ Heads up, you have less than 5% of your monthly limit left. Run /status for a\nbreakdown.";

    (daemon as any).evaluateErrorPatterns(pane, patterns, /READY/, 1_000_000);

    expect(messages).toEqual(["Codex monthly limit: less than 5% left"]);
  });

  it("keeps the seeded capacity baseline through an empty restart frame before stale resume history (#949)", () => {
    const backend = createBackend("codex", tmpDir);
    const patterns = backend.getErrorPatterns!();
    const capacity = patterns.find(pattern => pattern.type === "model_error" && pattern.action === "nudge_continue");
    expect(capacity).toBeDefined();
    const stale = "⚠ Selected model is at capacity. Please try a different model.";
    const first = new Daemon("test-capacity-baseline", makeConfig(), tmpDir, false, backend, undefined, rootLogger);
    const oldErrors: unknown[] = [];
    first.on("pty_error", error => oldErrors.push(error));

    (first as any).evaluateErrorPatterns(stale, patterns, /NEVER_READY/, 1_000_000);
    expect(oldErrors).toHaveLength(1);
    const count = first.getErrorPatternOccurrenceCount("model_error", capacity!.pattern);
    expect(count).toBe(1);

    const replacementBackend = createBackend("codex", tmpDir);
    const replacement = new Daemon("test-capacity-baseline", makeConfig(), tmpDir, false, replacementBackend, undefined, rootLogger);
    replacement.seedErrorPatternOccurrenceCount("model_error", capacity!.pattern, count);
    const newErrors: unknown[] = [];
    replacement.on("pty_error", error => newErrors.push(error));

    const readyPattern = replacementBackend.getReadyPattern();
    const busyPattern = replacementBackend.getBusyPattern?.();
    (replacement as any).evaluateErrorPatterns(
      ">_ OpenAI Codex (v0.157.0)\n  Resuming session…",
      replacementBackend.getErrorPatterns!(), readyPattern, 1_000_050, busyPattern,
    );
    expect(replacement.getErrorPatternOccurrenceCount("model_error", capacity!.pattern)).toBe(count);

    const resumedWithOldHistory = `${stale}\n› Ask Codex to do anything\n  Context 100% left`;
    (replacement as any).evaluateErrorPatterns(resumedWithOldHistory, replacementBackend.getErrorPatterns!(), readyPattern, 1_000_100, busyPattern);
    expect(newErrors, "old scrollback line must not burn a second backoff attempt").toHaveLength(0);
    expect(replacement.getErrorPatternOccurrenceCount("model_error", capacity!.pattern)).toBe(1);
  });

  it("rebases an absent stale line on the first live resume prompt so later capacity is new (#949)", () => {
    const backend = createBackend("codex", tmpDir);
    const capacity = backend.getErrorPatterns!().find(pattern => pattern.type === "model_error" && pattern.action === "nudge_continue");
    expect(capacity).toBeDefined();
    const replacementBackend = createBackend("codex", tmpDir);
    const replacement = new Daemon("test-capacity-baseline-zero", makeConfig(), tmpDir, false, replacementBackend, undefined, rootLogger);
    replacement.seedErrorPatternOccurrenceCount("model_error", capacity!.pattern, 1);
    const newErrors: unknown[] = [];
    replacement.on("pty_error", error => newErrors.push(error));

    const patterns = replacementBackend.getErrorPatterns!();
    const readyPattern = replacementBackend.getReadyPattern();
    const busyPattern = replacementBackend.getBusyPattern?.();
    (replacement as any).evaluateErrorPatterns(">_ OpenAI Codex (v0.157.0)\n  Resuming session…", patterns, readyPattern, 2_000_000, busyPattern);
    expect(replacement.getErrorPatternOccurrenceCount("model_error", capacity!.pattern)).toBe(1);

    const resumedWithoutOldHistory = "› Ask Codex to do anything\n  Context 100% left";
    (replacement as any).evaluateErrorPatterns(resumedWithoutOldHistory, patterns, readyPattern, 2_000_100, busyPattern);
    expect(replacement.getErrorPatternOccurrenceCount("model_error", capacity!.pattern)).toBe(0);

    const genuinelyNewCapacity = `${staleCapacityLine()}\n› Ask Codex to do anything\n  Context 100% left`;
    (replacement as any).evaluateErrorPatterns(genuinelyNewCapacity, patterns, readyPattern, 2_000_200, busyPattern);
    expect(newErrors, "a new capacity line after ready must still be detected").toHaveLength(1);
  });

  it("does not absorb a new capacity line already present on the first live resume scan (#949)", () => {
    const backend = createBackend("codex", tmpDir);
    const capacity = backend.getErrorPatterns!().find(pattern => pattern.type === "model_error" && pattern.action === "nudge_continue");
    expect(capacity).toBeDefined();
    const replacementBackend = createBackend("codex", tmpDir);
    const replacement = new Daemon("test-capacity-baseline-race", makeConfig(), tmpDir, false, replacementBackend, undefined, rootLogger);
    replacement.seedErrorPatternOccurrenceCount("model_error", capacity!.pattern, 1);
    const newErrors: unknown[] = [];
    replacement.on("pty_error", error => newErrors.push(error));

    const patterns = replacementBackend.getErrorPatterns!();
    const readyPattern = replacementBackend.getReadyPattern();
    const busyPattern = replacementBackend.getBusyPattern?.();
    (replacement as any).evaluateErrorPatterns(">_ OpenAI Codex (v0.157.0)\n  Resuming session…", patterns, readyPattern, 3_000_000, busyPattern);

    // The old row, queued work, new capacity row and live composer can all be
    // visible in the first post-resume scan. Only the transferred occurrence
    // is history; the extra matching line must remain actionable.
    const oldPlusNew = [
      staleCapacityLine(),
      "› queued follow-up after capacity retry",
      staleCapacityLine(),
      "› Ask Codex to do anything",
      "  Context 100% left",
    ].join("\n");
    (replacement as any).evaluateErrorPatterns(oldPlusNew, patterns, readyPattern, 3_000_100, busyPattern);

    expect(newErrors, "a post-restart capacity row beyond the seed must still trigger backoff").toHaveLength(1);
    expect(replacement.getErrorPatternOccurrenceCount("model_error", capacity!.pattern)).toBe(2);
  });

  function staleCapacityLine(): string { return "⚠ Selected model is at capacity. Please try a different model."; }

  // #2834: the hard usage pause (#816) comes from Claude's own transcript note, never the pane — quoted text paused agents.
  const USAGE_PAUSE_NOTE = "Usage limit reached · continuing automatically at 1:50pm · esc to cancel";
  it("surfaces Claude's hard usage pause from its own informational record, with the resume time", () => {
    const errors: any[] = [];
    daemon.on("pty_error", (e: any) => errors.push(e));
    (daemon as any).noteClaudeInformational(USAGE_PAUSE_NOTE);
    expect(errors).toEqual([expect.objectContaining({ type: "quota", action: "notify", verifyQuota: true, skipCooldown: true, skipRecoveryWait: true,
      message: "Claude Code usage limit reached — paused; continuing automatically at 1:50pm" })]);
  });

  it("the same line on the pane — Claude's or quoted — surfaces nothing (#2834)", () => {
    const errors: any[] = [];
    daemon.on("pty_error", (e: any) => errors.push(e));
    const patterns = createBackend("claude-code", tmpDir).getErrorPatterns!();
    for (const pane of [`● ${USAGE_PAUSE_NOTE}`, `⚠ ${USAGE_PAUSE_NOTE}`, `The pane says: ⚠ ${USAGE_PAUSE_NOTE}`,
      "  ⎿  Credit balance too low · Add funds: https://platform.claude.com/settings/billing", "Your credit balance is too low to access the Anthropic API."]) {
      (daemon as any).evaluateErrorPatterns(pane, patterns, /NEVER_READY/, 1_000_000 + errors.length);
    }
    expect(errors).toEqual([]);
  });

  it("one notice per pause: its later records (again / re-armed) collapse into it until Claude says the limit reset; other notes are not", () => {
    // Was: each "again" record was a new notice — the repeats of one pause, and (replayed) the 14-notice spam of 2026-11-06.
    const messages: string[] = [];
    daemon.on("pty_error", ({ message }) => messages.push(message));
    (daemon as any).noteClaudeInformational(USAGE_PAUSE_NOTE);
    (daemon as any).noteClaudeInformational("Usage limit reached again · continuing automatically at 6:53pm · esc to cancel");
    (daemon as any).noteClaudeInformational("Automatic continue cancelled · /rate-limit-options to re-arm");
    (daemon as any).noteClaudeInformational("Usage limit reached · continuing automatically at 1:50pm");   // not the whole note
    expect(messages).toEqual(["Claude Code usage limit reached — paused; continuing automatically at 1:50pm"]);
    (daemon as any).noteClaudeInformational("Usage limit reset · continuing automatically");
    (daemon as any).noteClaudeInformational("Usage limit reached again · continuing automatically at 6:53pm · esc to cancel");
    expect(messages).toEqual([
      "Claude Code usage limit reached — paused; continuing automatically at 1:50pm",
      "Claude Code usage limit reached — paused; continuing automatically at 6:53pm",
    ]);
  });

  it("falls back to the static message when a formatter throws", () => {
    const messages: string[] = [];
    daemon.on("pty_error", ({ message }) => messages.push(message));
    const pattern = {
      pattern: /BOOM (\d+)/,
      type: "quota",
      action: "notify",
      message: "static fallback",
      formatMessage: () => { throw new Error("bad formatter"); },
    };

    (daemon as any).evaluateErrorPatterns("BOOM 42", [pattern], /READY/, 1_000_000);

    expect(messages).toEqual(["static fallback"]);
  });

  it("emits a pty_error for the Codex workspace-credits line", () => {
    // Real backend patterns + the real emit path, including the wrapped tail.
    const events: { type: string; action: string; message: string }[] = [];
    daemon.on("pty_error", (e: any) => events.push(e));
    const patterns = createBackend("codex", tmpDir).getErrorPatterns!();
    const pane = "■ Your workspace is out of credits. Ask your workspace owner to refill in\norder to continue.";
    // #2844: occurrences count from the spawn's first live composer (a resumed row is history); this one came after it.
    const [credits] = patterns.filter(p => p.message.startsWith("Codex workspace credits"));
    (daemon as any).nudgeBaselines = new Map([[`${credits.type}:${credits.pattern.source}`, 0]]);

    (daemon as any).evaluateErrorPatterns(pane, patterns, /READY/, 1_000_000);

    expect(events).toHaveLength(1);
    // pause: instance-lifecycle pauses (or defers to idle) on this action, so the
    // instance stops re-sending context into a CLI that can only fail.
    expect(events[0].action).toBe("pause");
    expect(events[0].message).toBe("Codex workspace credits exhausted — workspace owner must refill");
  });

  it("tracks count and cooldown independently for patterns with the same type", () => {    const messages: string[] = [];
    daemon.on("pty_error", ({ message }) => messages.push(message));
    const patterns = [
      { pattern: /LOGIN_EXPIRED/, type: "auth_error", action: "notify", message: "login", skipRecoveryWait: true },
      { pattern: /API_UNAUTHORIZED/, type: "auth_error", action: "notify", message: "api", skipRecoveryWait: true },
    ];
    const now = 1_000_000;

    (daemon as any).evaluateErrorPatterns("LOGIN_EXPIRED", patterns, /READY/, now);
    (daemon as any).evaluateErrorPatterns("API_UNAUTHORIZED", patterns, /READY/, now + 1);

    expect(messages).toEqual(["login", "api"]);
    expect((daemon as any).lastErrorCount.size).toBe(2);
    expect((daemon as any).lastErrorNotifiedAt.size).toBe(2);
  });

  it("absorbs the exact active pattern on recovery when types are shared", () => {
    const patterns = [
      { pattern: /LOGIN_EXPIRED/, type: "auth_error", action: "notify", message: "login" },
      { pattern: /API_UNAUTHORIZED/, type: "auth_error", action: "notify", message: "api" },
    ];
    const now = 1_000_000;
    const loginKey = (Daemon as any).errorPatternKey(patterns[0]);
    const apiKey = (Daemon as any).errorPatternKey(patterns[1]);

    (daemon as any).evaluateErrorPatterns("API_UNAUTHORIZED", patterns, /READY/, now);
    (daemon as any).evaluateErrorPatterns("API_UNAUTHORIZED\nREADY", patterns, /READY/, now + 1);

    expect((daemon as any).lastErrorCount.get(apiKey)).toBe(1);
    expect((daemon as any).lastErrorCount.has(loginKey)).toBe(false);
    expect((daemon as any).errorWaitingForRecovery).toBe(false);
  });

  it("continues to later patterns when the first is in cooldown", () => {
    const messages: string[] = [];
    daemon.on("pty_error", ({ message }) => messages.push(message));
    const patterns = [
      { pattern: /FIRST_ERROR/, type: "auth_error", action: "notify", message: "first", skipRecoveryWait: true },
      { pattern: /SECOND_ERROR/, type: "model_error", action: "notify", message: "second", skipRecoveryWait: true },
    ];
    const now = 1_000_000;
    const firstKey = (Daemon as any).errorPatternKey(patterns[0]);
    (daemon as any).lastErrorNotifiedAt.set(firstKey, now);

    (daemon as any).evaluateErrorPatterns("FIRST_ERROR\nSECOND_ERROR", patterns, /READY/, now + 1);

    expect(messages).toEqual(["second"]);
    expect((daemon as any).lastErrorCount.has(firstKey)).toBe(false);
  });

  it("clears the recovery gate after a crash respawn reaches running", () => {
    (daemon as any).errorWaitingForRecovery = true;
    (daemon as any).errorDetectedAt = 100;
    (daemon as any).errorRecoveryDeadlineAt = 200;
    (daemon as any).activeErrorPatternKey = "auth_error:AUTH";

    (daemon as any).setProcessStatus("crashed");
    (daemon as any).setProcessStatus("running");

    expect((daemon as any).errorWaitingForRecovery).toBe(false);
    expect((daemon as any).errorRecoveryDeadlineAt).toBe(0);
    expect((daemon as any).activeErrorPatternKey).toBeNull();
  });
});

const CLAUDE_BUSY = readFileSync(join(__dirname, "fixtures", "claude-2.1.293-busy-empty.pane.txt"), "utf8");
/** CLAUDE_BUSY with `text` taken into Claude's queue (2.1.293): the block above the spinner, the placeholder in the box. */
const claudeQueued = (text: string) => {
  const [first, ...rest] = text.split("\n");
  const block = [`❯ ${first}`, ...rest.map(row => `  ${row}`), "  ctrl+x ctrl+s to send now"].join("\n");
  return CLAUDE_BUSY.replace(/^(✻ Spelunking)/m, `${block}\n$1`).replace(/^❯\u00a0$/m, "❯\u00a0Press up to edit queued messages");
};

describe("Daemon /steer delivery", () => {
  function makeSteerDaemon(backendName: "claude-code" | "codex" | "grok", idle: boolean, pane = "", paneBeforePaste?: string) {
    const instanceDir = join(tmpdir(), `agend-steer-${backendName}-${Date.now()}-${Math.random()}`);
    mkdirSync(instanceDir, { recursive: true });
    writeFileSync(join(instanceDir, "window-id"), "@steer");

    const backend = createBackend(backendName, instanceDir);
    // #3199: grok now reads its boxed prompt. Steer cases here pin the readerless
    // no-queue path (muse still takes it); the working reader is grok-input-box-3199.test.ts.
    if (backendName === "grok") Object.assign(backend, { readInputRow: undefined });
    const control = {
      isIdle: vi.fn(() => idle),
      waitUntilIdle: vi.fn().mockResolvedValue(true),
      hasOutputSince: vi.fn(() => true),
      getLastOutputAt: vi.fn((): number | undefined => undefined),
      getObservationResetAt: vi.fn(() => 0),
    };
    const daemon = new Daemon(
      `${backendName}-steer-test`,
      makeConfig(),
      instanceDir,
      false,
      backend,
      control as any,
      rootLogger,
    );
    // See makeDeliveryDaemon: with paneBeforePaste the steered text only shows
    // up after the paste, so the pre-paste frame can serve as the baseline.
    let pasted = false;
    const tmux = {
      pasteBuffer: vi.fn(async () => { pasted = true; return true; }),
      sendSpecialKey: vi.fn().mockResolvedValue(true),
      capturePane: vi.fn(async () => (paneBeforePaste !== undefined && !pasted ? paneBeforePaste : pane)),
      // How a paste failure is read back off TmuxManager. A healthy paste
      // reports no error; the cases that need one reassign these.
      getLastPasteError: vi.fn((): string | null => null),
      isLastPasteFailureRecoverable: vi.fn(() => true),
    };
    (daemon as any).tmux = tmux;
    (daemon as any).firstDeliveryDelay = { consume: () => 0 };
    return { control, daemon, tmux };
  }

  it("pastes into a BUSY non-queue CLI immediately instead of waiting for idle", async () => {
    // The point of /steer: grok has no supportsQueuedInput, so a normal
    // delivery would block on waitUntilIdle. steer takes the immediate-paste
    // transaction (the same one codex native-queue handoff uses), whose pane
    // visibility check confirms the text landed. (claude-code queues natively
    // since #1169 and needs its box readable to hand off: see below.)
    const { control, daemon, tmux } = makeSteerDaemon(
      "grok", false,
      "✻ thinking…\n[STEERING — mid-task course correction. Fold this into the CURRENT work if one is active.]",
      "✻ thinking…",
    );
    const confirmed = vi.fn();
    daemon.on("message_confirmed", confirmed);

    const result = await (daemon as any).deliverMessage(
      "[STEERING — mid-task course correction. Fold this into the CURRENT work if one is active.]\n[user:han] focus",
      { chatId: "c", messageId: "m" },
      { steer: true },
    );

    expect(result).toBe(true);
    expect(control.waitUntilIdle).not.toHaveBeenCalled();
    expect(tmux.pasteBuffer).toHaveBeenCalledTimes(1);
    expect(confirmed).toHaveBeenCalled();
  }, 15_000);

  it("falls back to the idle-gated queue when the busy TUI swallows the paste", async () => {
    // kiro-style swallow: the pasted text never shows up in the pane. The steer
    // must degrade to "next message after this turn", not vanish silently.
    // A readerless CLI (grok here strips the #3199 box reader; claude-code before #1200,
    // which now reads its box: claude-input-box-1200.test.ts).
    const { control, daemon, tmux } = makeSteerDaemon("grok", false, "✻ thinking… nothing else");
    const confirmed = vi.fn();
    daemon.on("message_confirmed", confirmed);

    const result = await (daemon as any).deliverMessage(
      "[STEERING] steer that will be swallowed by the TUI redraw",
      { chatId: "c", messageId: "m" },
      { steer: true },
    );

    expect(result).toBe(true);
    expect(control.waitUntilIdle).toHaveBeenCalled(); // the fallback path
    expect(tmux.pasteBuffer).toHaveBeenCalledTimes(2); // busy paste + idle re-paste
    expect(confirmed).toHaveBeenCalled();
  }, 15_000);

  it("M-5381: that second paste is timed as one of its own, into an idle prompt; what else runs before a paste ran once", async () => {
    const { daemon, tmux } = makeSteerDaemon("grok", false, "✻ thinking… nothing else"), lines: string[] = [], before = vi.fn();
    const steps = new DeliveryStepLog(daemon, { agent: "worker", cli: () => "grok", log: (l) => { lines.push(l); } }).begin({ chatId: "c", messageId: "m" }, { source: "web" });
    await (daemon as any).deliverMessage("[STEERING] steer that will be swallowed by the TUI redraw", { chatId: "c", messageId: "m" },
      { steer: true, verdict: { reached: false, steps }, beforePaneWrite: () => { before(); steps!.mark("ready"); } });
    expect(tmux.pasteBuffer).toHaveBeenCalledTimes(2); expect(before).toHaveBeenCalledTimes(1); expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/ outcome=confirmed busy=0 ready=\d+ pasted=\d+ enter=\d+ sent=\d+ confirmed=\d+ pastes=2 /);
    const at = Object.fromEntries(lines[0]!.split(" ").slice(2).map((x) => x.split("="))); expect(Number(at.sent)).toBeLessThan(Number(at.ready)); expect(Number(at.enter)).toBeGreaterThanOrEqual(Number(at.pasted));
  }, 15_000);

  it("delivers steer to an IDLE pane exactly like a normal message", async () => {
    const { control, daemon, tmux } = makeSteerDaemon("grok", true);
    const result = await (daemon as any).deliverMessage("steer while idle", undefined, { steer: true });
    expect(result).toBe(true);
    expect(control.waitUntilIdle).not.toHaveBeenCalled();
    expect(tmux.pasteBuffer).toHaveBeenCalledTimes(1);
  }, 15_000);

  it("steerMessage wraps content with the STEERING banner and the normal [user:] format", async () => {
    const { daemon } = makeSteerDaemon("claude-code", true);
    const seen: Array<{ formatted: string; opts: unknown }> = [];
    (daemon as any).deliverMessage = vi.fn(async (formatted: string, _s: unknown, opts: unknown) => {
      seen.push({ formatted, opts });
      return true;
    });
    (daemon as any).wake = vi.fn(async () => {});

    (daemon as any).steerMessage("focus on tests", {
      chat_id: "chat-9", message_id: "msg-9", user: "han", user_id: "u1",
      thread_id: "topic-9", adapter_id: "discord-main", source: "discord",
    });
    await (daemon as any).steerLock;

    expect(seen).toHaveLength(1);
    const { formatted, opts } = seen[0];
    expect(opts).toMatchObject({ steer: true });
    expect(formatted).toContain("[STEERING");
    // Identical wrapper to a queued inbound (#528 trap 6): user prefix with
    // source and id, handoff metadata, and the reply-tool instruction.
    expect(formatted).toContain("[user:han via discord, id:u1] focus on tests");
    expect(formatted).toContain("(message_id: msg-9)");
    expect(formatted).toContain("(Answer with the reply tool; terminal text does not reach them.)");
  });

  it("reports a cross-instance steer that fails after queue acceptance", async () => {
    const { daemon, tmux } = makeSteerDaemon("claude-code", true);
    // A real failure records a verdict in the caller's holder — that is what
    // separates "could not land" from "never attempted", and only the first is
    // reported to the sender (#826). The stub has to model that contract.
    (daemon as any).deliverMessage = vi.fn(
      async (_text: string, _status: unknown, opts?: { verdict?: { reached: boolean; phase?: string; proof?: string } }) => {
        if (opts?.verdict) Object.assign(opts.verdict, { reached: true, phase: "paste", proof: "non-retryable-tmux-error" });
        return false;
      });
    (daemon as any).wake = vi.fn(async () => {});
    (tmux as any).getLastPasteError = vi.fn(() => "load-buffer failed: ENOSPC");
    const broadcast = vi.fn();
    (daemon as any).ipcServer = { broadcast };

    (daemon as any).steerMessage("correct the task", {
      from_instance: "sender-session",
      correlation_id: "cid-steer",
      chat_id: "",
      message_id: "xmsg-steer",
      user: "instance:sender-session",
      user_id: "instance:sender-session",
      thread_id: "",
    });
    await (daemon as any).steerLock;

    expect(broadcast).toHaveBeenCalledWith({
      type: "cross_instance_delivery_failed",
      senderSession: "sender-session",
      targetInstance: "claude-code-steer-test",
      correlationId: "cid-steer",
      error: "delivery failed: phase=paste; proof=non-retryable-tmux-error",
    });
  });

  it("queues a steer behind an earlier pane delivery instead of overtaking it", () => {
    const { daemon } = makeSteerDaemon("claude-code", true);
    const queued = vi.spyOn(daemon, "pushChannelMessage").mockImplementation(() => {});
    (daemon as any).pasteQueueDepth = 1;
    const meta = {
      from_instance: "sender-session",
      correlation_id: "cid-steer-order",
      chat_id: "",
      message_id: "xmsg-steer-order",
      user: "instance:sender-session",
      user_id: "instance:sender-session",
      thread_id: "",
    };

    (daemon as any).steerMessage("amend the queued task", meta, 0);

    expect(queued).toHaveBeenCalledWith("amend the queued task", meta, undefined, 0);
    expect((daemon as any).pendingWork.hasPendingWork()).toBe(false);
  });

  it("btwMessage submits a reply-capable side-question wrapper instead of native /btw", async () => {
    const { daemon } = makeSteerDaemon("claude-code", true);
    const deliverMessage = vi.fn().mockResolvedValue(true);
    (daemon as any).deliverMessage = deliverMessage;
    (daemon as any).wake = vi.fn(async () => {});

    (daemon as any).btwMessage("what changed?", {
      chat_id: "chat-9", message_id: "msg-9", user: "han", user_id: "u1",
      thread_id: "topic-9", adapter_id: "discord-main", source: "discord",
    });
    await (daemon as any).steerLock;

    expect(deliverMessage).toHaveBeenCalledOnce();
    expect(deliverMessage).toHaveBeenCalledWith(
      expect.any(String),
      { chatId: "chat-9", messageId: "msg-9", threadId: "topic-9" },
      expect.objectContaining({ steer: true }),
    );
    const pasted = String(deliverMessage.mock.calls[0][0]);
    expect(pasted).toContain("[BTW — side question from the user.");
    expect(pasted).toContain("[user:han via discord, id:u1] what changed?");
    expect(pasted).toContain("(Answer with the reply tool; terminal text does not reach them.)");
    expect(pasted).not.toContain("/btw what changed?");
    expect(pasted).not.toContain("[STEERING");
  });

  it("submits the BTW wrapper immediately to a busy Claude pane", async () => {
    const formatted = "[BTW — side question from the user.]\n[user:han] side question";
    // A live busy frame (its box is readable — #1169 hands off only then), and the same frame with the wrapper queued.
    const { control, daemon, tmux } = makeSteerDaemon("claude-code", false, claudeQueued(formatted), CLAUDE_BUSY);

    const result = await (daemon as any).deliverMessage(
      formatted,
      undefined,
      { steer: true },
    );

    expect(result).toBe(true);
    expect(control.waitUntilIdle).not.toHaveBeenCalled();
    expect(tmux.pasteBuffer).toHaveBeenCalledWith(formatted);
  }, 15_000);
});
