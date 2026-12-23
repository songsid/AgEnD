import { afterEach, describe, expect, it, vi } from "vitest";
import { GrammyError } from "grammy";
import { PROGRESS_THROTTLE_MS, RestartProgress, TERMINAL_BACKGROUND_WINDOW_MS } from "../src/restart-progress.js";
import type { ChannelAdapter } from "../src/channel/types.js";
import { setLocale } from "../src/locale.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setLocale("en");
});

/** Build a real GrammyError with error_code 429 and retry_after seconds. */
function grammy429(retryAfterSeconds: number): GrammyError {
  return new GrammyError(
    "Too Many Requests: retry after",
    { ok: false, error_code: 429, description: `Too Many Requests: retry after ${retryAfterSeconds}`, parameters: { retry_after: retryAfterSeconds } },
    "editMessageText",
    {},
  );
}

function setup(total: number) {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const sendText = vi.fn().mockResolvedValue({ messageId: "progress-1", chatId: "fleet" });
  const editMessage = vi.fn().mockResolvedValue(undefined);
  const adapter = { sendText, editMessage } as unknown as ChannelAdapter;
  const logger = { warn: vi.fn() };
  const progress = new RestartProgress(total, 0, logger);
  return { progress, adapter, sendText, editMessage };
}

function health(isReady: boolean) {
  return {
    id: "discord",
    type: "discord",
    status: isReady ? "connected" : "starting",
    generation: 1,
    isReady,
    wsStatus: null,
    lastHeartbeatAckAt: null,
    heartbeatAgeMs: null,
    shards: [],
    lastDispatchAt: null,
    lastReconnectAt: null,
    lastReconnectReason: null,
    reconnectCount: 0,
  } as const;
}

describe("RestartProgress", () => {
  it("does not post for fleets with five or fewer runnable instances", async () => {
    const { progress, adapter, sendText } = setup(5);

    expect(await progress.start({ adapter, chatId: "fleet", threadId: "general" })).toBe(false);
    progress.markReady();
    expect(await progress.finish()).toBe(false);
    expect(sendText).not.toHaveBeenCalled();
  });

  it("edits one message every five ready instances and completes with elapsed time", async () => {
    const { progress, adapter, sendText, editMessage } = setup(6);
    await progress.start({ adapter, chatId: "fleet", threadId: "general" });

    for (let i = 0; i < 5; i++) progress.markReady();
    await vi.advanceTimersByTimeAsync(0);
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(sendText).toHaveBeenCalledWith(
      "fleet",
      "🔄 Fleet restarting — 6 instances starting...",
      { threadId: "general", editable: true },
    );
    expect(editMessage).toHaveBeenLastCalledWith(
      "fleet",
      "progress-1",
      "🔄 Fleet restarting — 5/6 ready...",
      "general",
    );

    progress.markReady();
    vi.setSystemTime(75_000);
    expect(await progress.finish({
      running: 6,
      total: 9,
      version: "2.1.2-beta.50",
      pausedNames: ["paused-one", "paused-two"],
      failedNames: ["failed-one"],
    })).toBe(true);
    expect(editMessage).toHaveBeenLastCalledWith(
      "fleet",
      "progress-1",
      [
        "✅ Fleet ready — 6/9 instances running (1m 15s) · v2.1.2-beta.50",
        "⏸ Paused (2): paused-one, paused-two",
        "⚠️ Failed (1): failed-one",
      ].join("\n"),
      "general",
    );
    expect(sendText).toHaveBeenCalledTimes(1);
  });

  it("refreshes the same message after 30 seconds even below the five-ready threshold", async () => {
    const { progress, adapter, editMessage } = setup(8);
    progress.markReady();
    progress.markReady();
    await progress.start({ adapter, chatId: "fleet" });

    await vi.advanceTimersByTimeAsync(30_000);

    expect(editMessage).toHaveBeenCalledWith(
      "fleet",
      "progress-1",
      "🔄 Fleet restarting — 2/8 ready...",
      undefined,
    );
    await progress.finish();
  });

  it("adopts the pre-update message, reports every second, and finishes it in place", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const editMessage = vi.fn().mockResolvedValue(undefined);
    const adapter = { editMessage } as unknown as ChannelAdapter;
    const progress = new RestartProgress(2, 0, { warn: vi.fn() }, { mode: "update" });

    progress.markReady();
    expect(await progress.resume({ adapter, chatId: "fleet", threadId: "general" }, "update-1")).toBe(true);
    expect(editMessage).toHaveBeenLastCalledWith(
      "fleet",
      "update-1",
      "🚀 Starting fleet... (10s)",
      "general",
    );

    vi.setSystemTime(11_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(editMessage).toHaveBeenLastCalledWith(
      "fleet",
      "update-1",
      "⏳ Starting... 1/2 instances (12s)",
      "general",
    );

    progress.markReady();
    vi.setSystemTime(25_000);
    expect(await progress.finish({
      running: 2,
      total: 3,
      version: "2.1.4-beta.2",
      pausedNames: ["sleeping"],
    })).toBe(true);
    expect(editMessage).toHaveBeenLastCalledWith(
      "fleet",
      "update-1",
      [
        "✅ Update complete — v2.1.4-beta.2 · 2/3 agents ready (25s)",
        "⏸ Paused (1): sleeping",
      ].join("\n"),
      "general",
    );
  });

  it("localizes update progress through the existing fleet locale", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(3_000);
    setLocale("zh-TW");
    const editMessage = vi.fn().mockResolvedValue(undefined);
    const adapter = { editMessage } as unknown as ChannelAdapter;
    const progress = new RestartProgress(1, 0, { warn: vi.fn() }, { mode: "update" });

    await progress.resume({ adapter, chatId: "fleet" }, "update-zh");
    expect(editMessage).toHaveBeenLastCalledWith(
      "fleet",
      "update-zh",
      "🚀 啟動 Fleet...（3s）",
      undefined,
    );
    await progress.finish({ running: 1, total: 1, version: "2.1.4", pausedNames: [] });
    expect(editMessage).toHaveBeenLastCalledWith(
      "fleet",
      "update-zh",
      "✅ 更新完成 — v2.1.4 · 1/1 個 Agent 已就緒（3s）",
      undefined,
    );
  });

  it("keeps a full process reload enabled for a small fleet", async () => {
    vi.useFakeTimers();
    const sendText = vi.fn().mockResolvedValue({ messageId: "restart-full", chatId: "fleet" });
    const adapter = { sendText, editMessage: vi.fn().mockResolvedValue(undefined) } as unknown as ChannelAdapter;
    const progress = new RestartProgress(1, 0, { warn: vi.fn() }, { mode: "reload" });

    expect(await progress.start({ adapter, chatId: "fleet" })).toBe(true);
    expect(sendText).toHaveBeenCalledOnce();
    await progress.finish({ running: 1, total: 1, version: "2.1.5", pausedNames: [] });
  });

  it("posts a fresh terminal update when the adopted message edit fails after 7/8", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const editMessage = vi.fn()
      .mockResolvedValueOnce(undefined) // resume: starting
      .mockResolvedValueOnce(undefined) // threshold: 5/8
      .mockResolvedValueOnce(undefined) // periodic: 7/8
      .mockRejectedValueOnce(new Error("provider rejected terminal edit"));
    const sendText = vi.fn().mockResolvedValue({ messageId: "completion-2", chatId: "fleet" });
    const adapter = { editMessage, sendText } as unknown as ChannelAdapter;
    const logger = { warn: vi.fn(), error: vi.fn() };
    const progress = new RestartProgress(8, 0, logger, { mode: "update" });

    await progress.resume({ adapter, chatId: "fleet", threadId: "general" }, "update-1");
    for (let i = 0; i < 7; i++) progress.markReady();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(editMessage).toHaveBeenLastCalledWith(
      "fleet", "update-1", "⏳ Starting... 7/8 instances (1s)", "general",
    );

    progress.markReady();
    expect(await progress.finish({ running: 8, total: 8, version: "2.1.5-beta.3", pausedNames: [] })).toBe(true);
    expect(sendText).toHaveBeenCalledWith(
      "fleet",
      "✅ Update complete — v2.1.5-beta.3 · 8/8 agents ready (1s)",
      { threadId: "general", editable: true },
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      "Failed to edit fleet restart progress terminal state",
    );
  });

  it("waits for and follows a replacement adapter generation before completing", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const oldAdapter = {
      editMessage: vi.fn(),
      sendText: vi.fn(),
      getHealthSnapshot: () => health(false),
    } as unknown as ChannelAdapter;
    const replacementEdit = vi.fn().mockResolvedValue(undefined);
    const replacement = {
      editMessage: replacementEdit,
      sendText: vi.fn(),
      getHealthSnapshot: () => health(true),
    } as unknown as ChannelAdapter;
    let current: ChannelAdapter = oldAdapter;
    const progress = new RestartProgress(1, 0, { warn: vi.fn(), error: vi.fn() }, { mode: "update" });

    await progress.resume({
      adapter: oldAdapter,
      resolveAdapter: () => current,
      chatId: "fleet",
    }, "update-1");
    const finishing = progress.finish({ running: 1, total: 1, version: "2.1.5", pausedNames: [] });
    let settled = false;
    void finishing.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(oldAdapter.editMessage).not.toHaveBeenCalled();

    current = replacement;
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(finishing).resolves.toBe(true);
    expect(replacementEdit).toHaveBeenCalledWith(
      "fleet", "update-1", "✅ Update complete — v2.1.5 · 1/1 agents ready (0s)", undefined,
    );
    expect(replacement.sendText).not.toHaveBeenCalled();
  });

  it("bounds a terminal edit that never settles", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const adapter = {
      sendText: vi.fn().mockResolvedValue({ messageId: "progress-1", chatId: "fleet" }),
      editMessage: vi.fn().mockReturnValue(new Promise<void>(() => {})),
    } as unknown as ChannelAdapter;
    const logger = { warn: vi.fn(), error: vi.fn() };
    const progress = new RestartProgress(6, 0, logger);

    await progress.start({ adapter, chatId: "fleet" });
    const finishing = progress.finish({ running: 6, total: 6, version: "2.1.5", pausedNames: [] });
    let settled = false;
    void finishing.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    // #2213: it may still land — no fresh post beside it (a duplicate); its outcome is awaited, not given up.
    await expect(finishing).resolves.toBe(true);
    expect(adapter.sendText).toHaveBeenCalledTimes(1); // initial progress only
    expect(logger.warn).toHaveBeenCalledWith({ timeout_ms: 30_000 }, "Fleet completion call did not settle in time — waiting for its outcome before any other write");
    expect(progress.terminalDeferred).toBe(true);
  });

  it("coalesces slow periodic edits to the latest frame before terminal delivery", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    let releaseFirst!: () => void;
    const editMessage = vi.fn()
      .mockImplementationOnce(() => new Promise<void>(resolve => { releaseFirst = resolve; }))
      .mockResolvedValue(undefined);
    const sendText = vi.fn().mockResolvedValue({ messageId: "completion-2", chatId: "fleet" });
    const adapter = { editMessage, sendText } as unknown as ChannelAdapter;
    const progress = new RestartProgress(8, 0, { warn: vi.fn(), error: vi.fn() }, { mode: "update" });

    await progress.resume({ adapter, chatId: "fleet" }, "update-1");
    progress.markReady();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(editMessage).toHaveBeenCalledTimes(1);

    releaseFirst();
    await vi.advanceTimersByTimeAsync(0);
    expect(editMessage).toHaveBeenCalledTimes(2);
    expect(editMessage).toHaveBeenLastCalledWith(
      "fleet", "update-1", "⏳ Starting... 1/8 instances (20s)", undefined,
    );

    await expect(progress.finish({ running: 1, total: 8, version: "2.1.5", pausedNames: [] }))
      .resolves.toBe(true);
    expect(editMessage).toHaveBeenCalledTimes(3);
    expect(sendText).not.toHaveBeenCalled();
  });

  it("waits for a healthy in-flight progress edit before editing the terminal state in place", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const editMessage = vi.fn()
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(() => new Promise<void>(resolve => setTimeout(resolve, 400)))
      .mockResolvedValue(undefined);
    const sendText = vi.fn();
    const adapter = { editMessage, sendText } as unknown as ChannelAdapter;
    const progress = new RestartProgress(8, 0, { warn: vi.fn(), error: vi.fn() }, { mode: "update" });

    await progress.resume({ adapter, chatId: "fleet" }, "update-1");
    progress.markReady();
    await vi.advanceTimersByTimeAsync(1_000);
    const finishing = progress.finish({ running: 8, total: 8, version: "2.1.5", pausedNames: [] });
    await vi.advanceTimersByTimeAsync(399);
    expect(editMessage).toHaveBeenCalledTimes(2);
    expect(sendText).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    await expect(finishing).resolves.toBe(true);
    expect(editMessage).toHaveBeenCalledTimes(3);
    expect(editMessage).toHaveBeenLastCalledWith(
      "fleet", "update-1", "✅ Update complete — v2.1.5 · 8/8 agents ready (1s)", undefined,
    );
    expect(sendText).not.toHaveBeenCalled();
  });

  it("rechecks gateway readiness after edit failure before the single fresh send", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    let oldReady = true;
    let current: ChannelAdapter;
    const oldAdapter = {
      editMessage: vi.fn()
        .mockResolvedValueOnce(undefined)
        .mockImplementationOnce(() => {
          oldReady = false;
          setTimeout(() => { current = replacement; }, 1_000);
          return Promise.reject(new Error("gateway dropped"));
        }),
      sendText: vi.fn(),
      getHealthSnapshot: () => health(oldReady),
    } as unknown as ChannelAdapter;
    const replacement = {
      editMessage: vi.fn(),
      sendText: vi.fn().mockResolvedValue({ messageId: "completion-2", chatId: "fleet" }),
      getHealthSnapshot: () => health(true),
    } as unknown as ChannelAdapter;
    current = oldAdapter;
    const progress = new RestartProgress(1, 0, { warn: vi.fn(), error: vi.fn() }, { mode: "update" });

    await progress.resume({ adapter: oldAdapter, resolveAdapter: () => current, chatId: "fleet" }, "update-1");
    const finishing = progress.finish({ running: 1, total: 1, version: "2.1.5", pausedNames: [] });
    await vi.advanceTimersByTimeAsync(999);
    expect(oldAdapter.sendText).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    await expect(finishing).resolves.toBe(true);
    expect(oldAdapter.sendText).not.toHaveBeenCalled();
    expect(replacement.sendText).toHaveBeenCalledTimes(1);
  });

  it("waits for the first adapter generation to be registered", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    let current: ChannelAdapter | undefined;
    const adapter = {
      editMessage: vi.fn().mockResolvedValue(undefined),
      sendText: vi.fn(),
      getHealthSnapshot: () => health(true),
    } as unknown as ChannelAdapter;
    const progress = new RestartProgress(1, 0, { warn: vi.fn(), error: vi.fn() }, { mode: "update" });

    await progress.resume({ resolveAdapter: () => current, chatId: "fleet" }, "update-1");
    const finishing = progress.finish({ running: 1, total: 1, version: "2.1.5", pausedNames: [] });
    setTimeout(() => { current = adapter; }, 5_000);
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(finishing).resolves.toBe(true);
    expect(adapter.editMessage).toHaveBeenCalledTimes(1);
  });

  it("attempts a fresh completion only once and logs loudly when delivery stays unavailable", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const adapter = {
      editMessage: vi.fn().mockRejectedValue(new Error("edit down")),
      sendText: vi.fn().mockRejectedValue(new Error("send down")),
    } as unknown as ChannelAdapter;
    const logger = { warn: vi.fn(), error: vi.fn() };
    const progress = new RestartProgress(1, 0, logger, { mode: "update" });

    await progress.resume({ adapter, chatId: "fleet" }, "update-1");
    const finishing = progress.finish({ running: 1, total: 1, version: "2.1.5", pausedNames: [] });

    // #2213: refused (nothing landed): once within the startup budget, then the background retry owns it — edit
    // first, a new message after — until its window, then one loud error.
    await expect(finishing).resolves.toBe(true);
    expect(adapter.editMessage).toHaveBeenCalled();
    expect(adapter.sendText).toHaveBeenCalledTimes(1);
    expect(progress.terminalDeferred).toBe(true);
    await vi.advanceTimersByTimeAsync(TERMINAL_BACKGROUND_WINDOW_MS + 60_000);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      { window_ms: TERMINAL_BACKGROUND_WINDOW_MS },
      "Fleet completion could not be delivered in the background window",
    );
    expect(progress.terminalDeferred).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  // ── #965: throttle + 429 handling ───────────────────────────────────────────

  it("throttles rapid markReady calls to at most one edit per PROGRESS_THROTTLE_MS (#965)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const editMessage = vi.fn().mockResolvedValue(undefined);
    const sendText = vi.fn().mockResolvedValue({ messageId: "progress-1", chatId: "fleet" });
    const adapter = { sendText, editMessage } as unknown as ChannelAdapter;
    const progress = new RestartProgress(20, 0, { warn: vi.fn() });
    await progress.start({ adapter, chatId: "fleet", threadId: "general" });

    // Fire 20 markReady() calls at t=0 (simulates all agents completing instantly).
    // With the >= 5 threshold: triggers at 5/10/15/20. With throttle: only the
    // first trigger (5/20) fires immediately; the rest are coalesced.
    for (let i = 0; i < 20; i++) progress.markReady();
    await vi.advanceTimersByTimeAsync(0);

    // Only 1 edit should have fired (throttled), not 4 (20/5)
    expect(editMessage).toHaveBeenCalledTimes(1);
    // Text captures ready at the moment the first throttle-gate opens (ready=5)
    expect(editMessage).toHaveBeenCalledWith("fleet", "progress-1", "🔄 Fleet restarting — 5/20 ready...", "general");

    // After throttle window: deferred fire with the latest ready count (20/20)
    await vi.advanceTimersByTimeAsync(PROGRESS_THROTTLE_MS);
    expect(editMessage).toHaveBeenCalledTimes(2);
    expect(editMessage).toHaveBeenLastCalledWith("fleet", "progress-1", "🔄 Fleet restarting — 20/20 ready...", "general");

    await progress.finish({ running: 20, total: 20, version: "2.1.5", pausedNames: [] });
  });

  it("schedules a deferred edit when markReady fires within the throttle window (#965)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const editMessage = vi.fn().mockResolvedValue(undefined);
    const sendText = vi.fn().mockResolvedValue({ messageId: "progress-1", chatId: "fleet" });
    const adapter = { sendText, editMessage } as unknown as ChannelAdapter;
    const progress = new RestartProgress(12, 0, { warn: vi.fn() });
    await progress.start({ adapter, chatId: "fleet" });

    // First burst: fires immediately
    for (let i = 0; i < 6; i++) progress.markReady();
    await vi.advanceTimersByTimeAsync(0);
    expect(editMessage).toHaveBeenCalledTimes(1); // one immediate edit

    // Second burst within throttle window: deferred
    for (let i = 0; i < 6; i++) progress.markReady();
    await vi.advanceTimersByTimeAsync(0);
    expect(editMessage).toHaveBeenCalledTimes(1); // still 1 — deferred not yet fired

    // Advance past the throttle window: deferred fires
    await vi.advanceTimersByTimeAsync(PROGRESS_THROTTLE_MS);
    expect(editMessage).toHaveBeenCalledTimes(2);
    expect(editMessage).toHaveBeenLastCalledWith("fleet", "progress-1", "🔄 Fleet restarting — 12/12 ready...", undefined);

    await progress.finish({ running: 12, total: 12, version: "2.1.5", pausedNames: [] });
  });

  it("backs off in drainProgressEdits when a non-terminal edit returns 429 (#965)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const editMessage = vi.fn()
      .mockRejectedValueOnce(grammy429(2))  // 429 on first attempt, retry after 2s
      .mockResolvedValue(undefined);         // succeeds after backoff
    const sendText = vi.fn().mockResolvedValue({ messageId: "progress-1", chatId: "fleet" });
    const adapter = { editMessage, sendText } as unknown as ChannelAdapter;
    const logger = { warn: vi.fn() };
    const progress = new RestartProgress(8, 0, logger);

    await progress.start({ adapter, chatId: "fleet" });
    for (let i = 0; i < 5; i++) progress.markReady();
    await vi.advanceTimersByTimeAsync(0);

    // First call gets 429
    expect(editMessage).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ retryAfterMs: 2_000 }),
      expect.stringMatching(/429/),
    );

    // Worker is in 2s backoff — no retry yet
    await vi.advanceTimersByTimeAsync(1_999);
    expect(editMessage).toHaveBeenCalledTimes(1);

    // After 2s retry-after, the worker retries
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(editMessage).toHaveBeenCalledTimes(2);

    await progress.finish({ running: 8, total: 8, version: "2.1.5", pausedNames: [] });
  });

  it("retries terminal delivery with 429-aware backoff until deadline (#965)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const editMessage = vi.fn()
      .mockResolvedValueOnce(undefined)     // resume: starting
      .mockRejectedValueOnce(grammy429(3))  // terminal: 429, retry after 3s
      .mockResolvedValue(undefined);         // terminal: success after backoff
    const adapter = { editMessage } as unknown as ChannelAdapter;
    const logger = { warn: vi.fn(), error: vi.fn() };
    const progress = new RestartProgress(1, 0, logger, { mode: "update" });

    await progress.resume({ adapter, chatId: "fleet", threadId: "general" }, "update-1");

    const finishing = progress.finish({ running: 1, total: 1, version: "2.1.5", pausedNames: [] });

    // Still in 3s backoff after the 429
    await vi.advanceTimersByTimeAsync(2_999);
    expect(editMessage).toHaveBeenCalledTimes(2); // resume + failed terminal

    // After retry-after, retries terminal edit and succeeds
    await vi.advanceTimersByTimeAsync(1);
    await expect(finishing).resolves.toBe(true);
    expect(editMessage).toHaveBeenCalledTimes(3);
    expect(editMessage).toHaveBeenLastCalledWith(
      "fleet", "update-1", "✅ Update complete — v2.1.5 · 1/1 agents ready (0s)", "general",
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ retryAfterMs: 3_000 }),
      expect.stringMatching(/429.*retry/i),
    );
    expect(logger.error).not.toHaveBeenCalled();
  });

  // P1 (dev-claude B1): retry_after > former MAX_RETRY_AFTER_MS (26s > 20s).
  // Terminal must still retry (deadline is the only cap), not fall through to sendText.
  it("retries terminal edit when retry_after (26s) exceeds the old 20s cap — P1 (#965)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const editMessage = vi.fn()
      .mockResolvedValueOnce(undefined)     // resume: starting (edit #1)
      .mockRejectedValueOnce(grammy429(26)) // terminal: 429 retry_after=26s
      .mockResolvedValue(undefined);         // terminal: success after backoff (edit #3)
    // sendText would also be 429'd (same chat window), so must NOT be called
    const sendText = vi.fn().mockRejectedValue(grammy429(26));
    const adapter = { editMessage, sendText } as unknown as ChannelAdapter;
    const logger = { warn: vi.fn(), error: vi.fn() };
    const progress = new RestartProgress(1, 0, logger, { mode: "update" });

    await progress.resume({ adapter, chatId: "fleet" }, "update-1");
    const finishing = progress.finish({ running: 1, total: 1, version: "2.1.5", pausedNames: [] });

    // 26s backoff in progress — not done yet
    await vi.advanceTimersByTimeAsync(25_999);
    expect(editMessage).toHaveBeenCalledTimes(2); // resume + first terminal attempt

    // After 26s backoff, edit retries and succeeds
    await vi.advanceTimersByTimeAsync(1);
    await expect(finishing).resolves.toBe(true);
    expect(editMessage).toHaveBeenCalledTimes(3);
    // sendText must never have been called
    expect(sendText).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  // P2 (dev-claude B2): finish() called while drainProgressEdits is sleeping through a 429 backoff.
  // The backoff sleep must be interrupted so deliverTerminal doesn't wait 30s for the worker.
  it("interrupts drainProgressEdits backoff sleep when finish() is called — P2 (#965)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const editMessage = vi.fn()
      .mockRejectedValueOnce(grammy429(35)) // non-terminal 429, retry after 35s
      .mockResolvedValue(undefined);         // terminal succeeds
    const sendText = vi.fn().mockResolvedValue({ messageId: "progress-1", chatId: "fleet" });
    const adapter = { editMessage, sendText } as unknown as ChannelAdapter;
    const logger = { warn: vi.fn(), error: vi.fn() };
    const progress = new RestartProgress(8, 0, logger);

    await progress.start({ adapter, chatId: "fleet" });
    for (let i = 0; i < 5; i++) progress.markReady();
    await vi.advanceTimersByTimeAsync(0);

    // Non-terminal edit got 429 with 35s retry_after; worker is sleeping
    expect(editMessage).toHaveBeenCalledTimes(1);

    // finish() is called while the worker is in its 35s backoff sleep.
    // Without the wakeBackoff fix, deliverTerminal would wait up to 30s for the
    // worker to drain before attempting the terminal edit.
    const finishing = progress.finish({ running: 8, total: 8, version: "2.1.5", pausedNames: [] });

    // The backoff is interrupted immediately — but the provider named a 35s window, longer than the terminal budget:
    // the terminal edit is not sent into it (#2168); finish() returns at once and the background retry owns it.
    await vi.advanceTimersByTimeAsync(0);
    await expect(finishing).resolves.toBe(true);
    expect(editMessage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(35_000);
    expect(editMessage).toHaveBeenCalledTimes(2); // non-terminal (429) + terminal (success, after the window)
    expect(editMessage).toHaveBeenLastCalledWith("fleet", "progress-1", expect.stringContaining("8/8"), undefined);
    expect(logger.error).not.toHaveBeenCalled();
  });
});
