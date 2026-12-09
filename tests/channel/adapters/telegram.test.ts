import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// ── Mock node:fs createReadStream to avoid real file I/O in sendFile tests ─
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    createReadStream: vi.fn(() => {
      // Return a minimal readable-stream-like object; grammy is mocked so it
      // never actually reads from this.
      const { Readable } = require("node:stream");
      return new Readable({ read() { this.push(null); } });
    }),
  };
});

// ── Mock grammy ───────────────────────────────────────────────────────────
// vi.mock is hoisted to top of file; all references must be inside the factory.

vi.mock("grammy", () => {
  const { EventEmitter } = require("node:events");

  // Registered message handlers – keyed by event name
  const handlers: Record<string, Array<(ctx: unknown) => Promise<void>>> = {};

  class MockBot extends EventEmitter {
    token: string;
    api: Record<string, any>;

    constructor(token: string) {
      super();
      this.token = token;
      this.api = {
        raw: {},
        sendMessage: vi.fn().mockResolvedValue({ message_id: 1 }),
        editMessageText: vi.fn().mockResolvedValue(undefined),
        sendPhoto: vi.fn().mockResolvedValue({ message_id: 2 }),
        sendDocument: vi.fn().mockResolvedValue({ message_id: 3 }),
        setMessageReaction: vi.fn().mockResolvedValue(undefined),
        getFile: vi.fn().mockResolvedValue({ file_path: "photos/test.jpg" }),
        closeForumTopic: vi.fn().mockResolvedValue(undefined),
      };
    }

    // Override on() to capture grammy-style event filters
    on(event: string, handler: (ctx: unknown) => Promise<void>): this {
      if (!handlers[event]) handlers[event] = [];
      handlers[event].push(handler);
      return this;
    }

    start(_opts?: unknown): Promise<void> {
      return Promise.resolve();
    }

    stop(): Promise<void> {
      return Promise.resolve();
    }

    use(_handler: (ctx: unknown, next: () => Promise<void>) => Promise<void>): this {
      return this;
    }

    catch(_handler: (err: unknown) => void): this {
      return this;
    }
  }

  class MockInputFile {
    constructor(public source: unknown) {}
  }

  class MockInlineKeyboard {
    rows: Array<Array<{ text: string; callback_data: string }>> = [[]];

    text(label: string, data: string): this {
      this.rows[this.rows.length - 1].push({ text: label, callback_data: data });
      return this;
    }
  }

  // Expose handlers map so tests can fire them
  (globalThis as Record<string, unknown>).__grammyHandlers = handlers;

  // Mirrors grammY's real constructor — (message, ApiError, method, payload) —
  // so a call written against the published types behaves the same here. It
  // used to take a bare status code, which typechecked nowhere and let the one
  // test that builds an error drift from the shape the adapter reads.
  class MockGrammyError extends Error {
    error_code: number;
    constructor(message: string, err: { error_code: number }, readonly method = "", readonly payload = {}) {
      super(message);
      this.error_code = err.error_code;
    }
  }

  return {
    Bot: MockBot,
    InputFile: MockInputFile,
    InlineKeyboard: MockInlineKeyboard,
    GrammyError: MockGrammyError,
  };
});

// ── Imports after mock ────────────────────────────────────────────────────

import { TopicCommands } from "../../../src/topic-commands.js";
import { TelegramAdapter } from "../../../src/channel/adapters/telegram.js";
import { AccessManager } from "../../../src/channel/access-manager.js";
import type { PermissionPrompt } from "../../../src/channel/types.js";
import { GrammyError } from "grammy";

// ── Test helpers ──────────────────────────────────────────────────────────

function makeAccessManager(statePath: string, allowedUsers: number[] = [42]): AccessManager {
  return new AccessManager(
    { mode: "pairing", allowed_users: allowedUsers, max_pending_codes: 3, code_expiry_minutes: 60 },
    statePath,
  );
}

function makeTelegramMessage(overrides: Record<string, unknown> = {}) {
  return {
    message_id: 1,
    date: Math.floor(Date.now() / 1000),
    chat: { id: 100, type: "private" },
    from: { id: 42, username: "testuser", first_name: "Test" },
    text: "hello",
    ...overrides,
  };
}

function getHandlers(event: string): Array<(ctx: unknown) => Promise<void>> {
  const h = (globalThis as Record<string, unknown>).__grammyHandlers as Record<
    string,
    Array<(ctx: unknown) => Promise<void>>
  >;
  return h[event] ?? [];
}

async function fireEvent(event: string, ctx: unknown): Promise<void> {
  for (const h of getHandlers(event)) {
    await h(ctx);
  }
}

// ── Tests ─────────────────────────────────────────────────────────────────

describe("TelegramAdapter", () => {
  let tmpDir: string;
  let am: AccessManager;
  let adapter: TelegramAdapter;

  beforeEach(() => {
    vi.clearAllMocks();
    // Clear captured handlers
    const h = (globalThis as Record<string, unknown>).__grammyHandlers as Record<string, unknown[]>;
    if (h) {
      for (const key of Object.keys(h)) {
        h[key] = [];
      }
    }

    tmpDir = join(tmpdir(), `ccd-telegram-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
    am = makeAccessManager(join(tmpDir, "access.json"));
    adapter = new TelegramAdapter({
      id: "tg-1",
      botToken: "test-token",
      accessManager: am,
      inboxDir: join(tmpDir, "inbox"),
    });
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  // ── Identity ──────────────────────────────────────────────────────────────

  it("has type 'telegram'", () => {
    expect(adapter.type).toBe("telegram");
  });

  it("turns a sticker into emoji text without creating a downloadable attachment", async () => {
    const inbound = vi.fn();
    adapter.on("message", inbound);
    await fireEvent("message", {
      message: makeTelegramMessage({
        text: undefined,
        sticker: { file_id: "sticker-file", emoji: "😂" },
      }),
    });

    expect(inbound).toHaveBeenCalledWith(expect.objectContaining({
      text: "😂",
      attachments: undefined,
    }));
  });

  it("uses a neutral text marker when a sticker has no emoji", async () => {
    const inbound = vi.fn();
    adapter.on("message", inbound);
    await fireEvent("message", {
      message: makeTelegramMessage({
        text: undefined,
        sticker: { file_id: "sticker-file" },
      }),
    });

    expect(inbound).toHaveBeenCalledWith(expect.objectContaining({
      text: "[Sticker]",
      attachments: undefined,
    }));
  });

  it("has the configured id", () => {
    expect(adapter.id).toBe("tg-1");
  });

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  it("start() starts the queue and bot", async () => {
    // Just ensure it resolves without error
    await expect(adapter.start()).resolves.toBeUndefined();
  });

  it("keeps the long poll timeout below the Telegram HTTP client deadline", async () => {
    const bot = (adapter as unknown as { bot: { start: ReturnType<typeof vi.fn> } }).bot;
    const start = vi.spyOn(bot, "start");

    await adapter.start();

    expect(start).toHaveBeenCalledWith(expect.objectContaining({ timeout: 20 }));
  });

  it("stop() stops the queue and bot", async () => {
    await adapter.start();
    await expect(adapter.stop()).resolves.toBeUndefined();
  });

  it("gives up after MAX_409_RETRIES on persistent 409 conflict", async () => {
    vi.useFakeTimers();
    try {
      const grammy = await import("grammy");
      // Same constructor grammY publishes: (message, ApiError, method, payload).
      const GrammyError = (grammy as unknown as {
        GrammyError: new (m: string, err: { ok?: boolean; error_code: number; description?: string },
                          method?: string, payload?: object)
          => Error & { error_code: number };
      }).GrammyError;
      const bot = (adapter as unknown as { bot: { start: ReturnType<typeof vi.fn> } }).bot;
      bot.start = vi.fn(() => Promise.reject(new GrammyError("conflict", { ok: false, error_code: 409, description: "conflict" }, "getUpdates", {})));

      const errors: Error[] = [];
      const conflicts: number[] = [];
      adapter.on("error", (e: Error) => errors.push(e));
      adapter.on("polling_conflict", ({ attempt }: { attempt: number }) => conflicts.push(attempt));

      await adapter.start();
      // Drain the 409 backoff loop (cap is 30 retries; max delay is 15s each)
      for (let i = 0; i < 35; i++) {
        await vi.advanceTimersByTimeAsync(15_000);
      }

      expect(bot.start).toHaveBeenCalledTimes(30);
      expect(conflicts).toHaveLength(29); // emitted before each delay; final attempt skips delay
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toMatch(/giving up/);
    } finally {
      vi.useRealTimers();
    }
  });

  // ── sendText ─────────────────────────────────────────────────────────────

  it("sendText sends a message and returns SentMessage", async () => {
    // Access the bot's api mock via the adapter internals
    const bot = (adapter as unknown as { bot: { api: Record<string, ReturnType<typeof vi.fn>> } }).bot;
    bot.api.sendMessage.mockResolvedValueOnce({ message_id: 99 });

    const result = await adapter.sendText("100", "Hello world");

    expect(bot.api.sendMessage).toHaveBeenCalledWith(100, "Hello world", {
      message_thread_id: undefined,
    });
    expect(result).toEqual({ messageId: "99", chatId: "100", threadId: undefined });
  });

  it("sendText passes threadId when provided", async () => {
    const bot = (adapter as unknown as { bot: { api: Record<string, ReturnType<typeof vi.fn>> } }).bot;
    bot.api.sendMessage.mockResolvedValueOnce({ message_id: 50 });

    const result = await adapter.sendText("200", "hi", { threadId: "7" });

    expect(bot.api.sendMessage).toHaveBeenCalledWith(200, "hi", { message_thread_id: 7 });
    expect(result.threadId).toBe("7");
  });

  it("sendText auto-chunks text exceeding chunkLimit", async () => {
    const bot = (adapter as unknown as { bot: { api: Record<string, ReturnType<typeof vi.fn>> } }).bot;
    bot.api.sendMessage.mockResolvedValue({ message_id: 1 });

    const longText = "x".repeat(5000);
    await adapter.sendText("100", longText);

    // First chunk sent directly; the text of that call must be ≤ 4096
    const firstArg = bot.api.sendMessage.mock.calls[0][1] as string;
    expect(firstArg.length).toBeLessThanOrEqual(4096);
  });

  it("does not duplicate a rich message when delivery happened before an ambiguous error", async () => {
    const bot = (adapter as unknown as { bot: { api: Record<string, any> } }).bot;
    let delivered = 0;
    bot.api.raw.sendRichMessage = vi.fn(async () => {
      delivered++;
      throw new Error("socket closed after Telegram accepted the request");
    });

    await expect(adapter.sendText("100", "# Delivered heading")).rejects.toThrow("socket closed");

    expect(delivered).toBe(1);
    expect(bot.api.sendMessage).not.toHaveBeenCalled();
  });

  it("falls back to sendMessage when the rich-message method is unavailable", async () => {
    const bot = (adapter as unknown as { bot: { api: Record<string, any> } }).bot;
    delete bot.api.raw.sendRichMessage;
    bot.api.sendMessage.mockResolvedValueOnce({ message_id: 77 });

    const result = await adapter.sendText("100", "# Legacy Bot API");

    expect(bot.api.sendMessage).toHaveBeenCalledTimes(1);
    expect(result.messageId).toBe("77");
  });

  it("falls back once when Telegram explicitly rejects the rich-message request", async () => {
    const bot = (adapter as unknown as { bot: { api: Record<string, any> } }).bot;
    bot.api.raw.sendRichMessage = vi.fn().mockRejectedValue(
      new GrammyError("Bad Request: method not found",
        { ok: false, error_code: 404, description: "Bad Request: method not found" },
        "sendRichMessage", {}),
    );
    bot.api.sendMessage.mockResolvedValueOnce({ message_id: 78 });

    const result = await adapter.sendText("100", "# Unsupported rich API");

    expect(bot.api.raw.sendRichMessage).toHaveBeenCalledTimes(1);
    expect(bot.api.sendMessage).toHaveBeenCalledTimes(1);
    expect(result.messageId).toBe("78");
  });

  // ── Message handler ───────────────────────────────────────────────────────

  it("emits 'message' for allowed users", async () => {
    const received: unknown[] = [];
    adapter.on("message", (m) => received.push(m));

    await fireEvent("message", { message: makeTelegramMessage({ text: "hi there" }) });

    expect(received).toHaveLength(1);
    const msg = received[0] as Record<string, unknown>;
    expect(msg.text).toBe("hi there");
    expect(msg.chatId).toBe("100");
    expect(msg.userId).toBe("42");
    expect(msg.username).toBe("testuser");
    expect(msg.adapterId).toBe("tg-1");
    expect(msg.source).toBe("telegram");
  });

  it("blocks messages from non-allowed users", async () => {
    const received: unknown[] = [];
    adapter.on("message", (m) => received.push(m));
    // Primary fleet chat is access-controlled; non-primary chats are
    // intentionally forwarded for ClassicBot's own access control.
    (adapter as unknown as { lastChatId: string }).lastChatId = "100";

    await fireEvent("message", {
      message: makeTelegramMessage({ from: { id: 999, username: "stranger" } }),
    });

    expect(received).toHaveLength(0);
  });

  it.each([undefined, 7351])("places commands and button presses together in forum topic %s", async topic => {
    const address = { chat: { id: -1001234567890, type: "supergroup", is_forum: true },
      ...(topic === undefined ? {} : { message_thread_id: topic, is_topic_message: true }) };
    const message = vi.fn();
    const callback = vi.fn();
    adapter.on("message", message);
    adapter.on("callback_query", data => { callback(data); data.ack?.(); });
    for (const command of ["update", "restart", "clear", "tips", "model", "effort", "backend", "login", "start"]) {
      const text = command === "restart" ? "/restart full" : `/${command}`;
      await fireEvent("message", { message: makeTelegramMessage({ ...address, text,
        entities: [{ type: "bot_command", offset: 0, length: command.length + 1 }] }) });
      expect(message).toHaveBeenLastCalledWith(expect.objectContaining({ text, chatId: "-1001234567890",
        threadId: topic?.toString() }));
    }
    // Feed the adapter's own command objects through the command handlers to their place-recording boundaries.
    const requestFullRestart = vi.fn();
    const ctx = {
      beginUpdateProgress: vi.fn(), updatePreflightGate: vi.fn(async () => "fixture stops before launch"),
      requestFullRestart, adapter, dataDir: tmpDir, fleetConfig: { instances: { worker: {} } },
      isFleetAdmin: () => true, hasFleetAdmins: () => true, isFleetStopping: () => false,
      // S-315: typed /update now launches through the fleet, with its place (the fleet's own launch is stubbed here).
      chatUpdateBusy: () => false, launchChatUpdate: vi.fn(async () => {}),
      promptModelMenu: vi.fn(), promptEffortMenu: vi.fn(), promptClearConfirmation: vi.fn(),
      runBackendCommand: vi.fn(), promptLoginBackends: vi.fn(), startLoginSession: vi.fn(),
      cancelLoginSession: vi.fn(), showUpdateCard: vi.fn((_place: { chatId: string; threadId?: string }) => null), promptTip: vi.fn(() => "posted"),
    };
    const dispatch = new TopicCommands(ctx as never);
    const chat = String(address.chat.id);
    const thread = topic?.toString();
    vi.spyOn(adapter, "sendText").mockResolvedValue({ chatId: chat, threadId: thread, messageId: "8240" });
    for (const [msg] of message.mock.calls) {
      if (["/clear", "/model", "/effort", "/backend"].includes(msg.text)) {
        expect(await dispatch.handleInstanceCommand(msg, "worker")).toBe(true);
      } else if (["/tips", "/login", "/update", "/restart full"].includes(msg.text)) {
        expect(await dispatch.handleGeneralCommand(msg)).toBe(true);
      }
    }
    const update = message.mock.calls.map(([msg]) => msg).find(msg => msg.text === "/update");
    expect(await dispatch.handleGeneralCommand({ ...update, text: "/update now" })).toBe(true);
    expect(ctx.launchChatUpdate).toHaveBeenCalledWith(expect.any(String),
      { adapter, chatId: chat, ...(thread ? { threadId: thread } : {}), messageId: "8240" }, expect.any(Function));
    expect(requestFullRestart).toHaveBeenCalledWith(adapter, chat, thread, "8240");
    expect(ctx.showUpdateCard).toHaveBeenCalledTimes(1);
    const [cardPlace] = ctx.showUpdateCard.mock.calls[0]!;
    expect(cardPlace.chatId).toBe(chat);
    expect(cardPlace.threadId).toBe(thread);
    expect(ctx.promptTip).toHaveBeenCalledWith("general", adapter, chat, thread);
    expect(ctx.promptLoginBackends).toHaveBeenCalledWith(expect.objectContaining({ chatId: chat, threadId: thread }));
    expect(ctx.promptClearConfirmation).toHaveBeenCalledWith("worker", thread ?? chat, adapter, chat, thread);
    for (const menu of [ctx.promptModelMenu, ctx.promptEffortMenu]) {
      expect(menu).toHaveBeenCalledWith("worker", "42", thread ?? chat, adapter, chat, thread, adapter.id);
    }
    expect(ctx.runBackendCommand).toHaveBeenCalledWith("worker", "/backend", "42", thread ?? chat, adapter, chat, thread, adapter.id);
    const id = "update-card:fixture:when-idle";
    await fireEvent("callback_query:data", { callbackQuery: { id: "87654321", data: id,
      from: { id: 42, first_name: "Tester" }, message: { ...address, message_id: 8240 } },
      answerCallbackQuery: vi.fn().mockResolvedValue(true) });
    expect(callback).toHaveBeenCalledWith(expect.objectContaining({ chatId: "-1001234567890",
      threadId: topic?.toString(), messageId: "8240", callbackData: id }));
  });

  it("extracts threadId from message_thread_id", async () => {
    const received: Array<Record<string, unknown>> = [];
    adapter.on("message", (m) => received.push(m as Record<string, unknown>));

    await fireEvent("message", { message: makeTelegramMessage({ message_thread_id: 55 }) });

    expect(received[0].threadId).toBe("55");
  });

  it("sets threadId to undefined when message_thread_id is absent", async () => {
    const received: Array<Record<string, unknown>> = [];
    adapter.on("message", (m) => received.push(m as Record<string, unknown>));

    await fireEvent("message", { message: makeTelegramMessage() });

    expect(received[0].threadId).toBeUndefined();
  });

  it("captures replyTo from reply_to_message", async () => {
    const received: Array<Record<string, unknown>> = [];
    adapter.on("message", (m) => received.push(m as Record<string, unknown>));

    await fireEvent("message", {
      message: makeTelegramMessage({ reply_to_message: { message_id: 77 } }),
    });

    expect(received[0].replyTo).toBe("77");
  });

  // ── sendFile ──────────────────────────────────────────────────────────────

  it("sendFile uses sendPhoto for image extensions", async () => {
    const bot = (adapter as unknown as { bot: { api: Record<string, ReturnType<typeof vi.fn>> } }).bot;
    bot.api.sendPhoto.mockResolvedValueOnce({ message_id: 10 });

    const result = await adapter.sendFile("100", "/any/path/photo.jpg");

    expect(bot.api.sendPhoto).toHaveBeenCalled();
    expect(result.messageId).toBe("10");
  });

  it("sendFile uses sendDocument for non-image files", async () => {
    const bot = (adapter as unknown as { bot: { api: Record<string, ReturnType<typeof vi.fn>> } }).bot;
    bot.api.sendDocument.mockResolvedValueOnce({ message_id: 11 });

    const result = await adapter.sendFile("100", "/any/path/file.pdf");

    expect(bot.api.sendDocument).toHaveBeenCalled();
    expect(result.messageId).toBe("11");
  });

  // ── editMessage ───────────────────────────────────────────────────────────

  it("editMessage calls bot.api.editMessageText", async () => {
    const bot = (adapter as unknown as { bot: { api: Record<string, ReturnType<typeof vi.fn>> } }).bot;
    await adapter.editMessage("100", "42", "new text");
    expect(bot.api.editMessageText).toHaveBeenCalledWith(100, 42, "new text");
  });

  // ── react ─────────────────────────────────────────────────────────────────

  it("react calls bot.api.setMessageReaction", async () => {
    const bot = (adapter as unknown as { bot: { api: Record<string, ReturnType<typeof vi.fn>> } }).bot;
    await adapter.react("100", "42", "👍");
    expect(bot.api.setMessageReaction).toHaveBeenCalledWith(100, 42, [
      { type: "emoji", emoji: "👍" },
    ]);
  });

  it.each((["locked", "pairing"] as const).flatMap(mode => ["/pair", "/pair@fixture_bot", "/pairing"].map(text => [mode, text] as const)))("never issues access codes in %s mode for %s", async (mode, text) => {
    am.setMode(mode);
    const saved = readFileSync(join(tmpDir, "access.json"), "utf8");
    adapter.setChatId("100");
    const inbound = vi.fn(), reply = vi.fn(); adapter.on("message", inbound);
    await fireEvent("message", { message: makeTelegramMessage({ text, from: { id: 999, username: "stranger" } }), reply });
    expect(reply).not.toHaveBeenCalled();
    expect(inbound).not.toHaveBeenCalled();
    expect(am.isAllowed(999)).toBe(false);
    expect(readFileSync(join(tmpDir, "access.json"), "utf8")).toBe(saved);
  });
  it("keeps ordinary allowed and Classic-routed text on their existing routes", async () => {
    adapter.setChatId("100");
    const inbound = vi.fn(), reply = vi.fn(); adapter.on("message", inbound);
    await fireEvent("message", { message: makeTelegramMessage({ text: "/pair" }), reply });
    expect(inbound).toHaveBeenCalledWith(expect.objectContaining({ text: "/pair", userId: "42" }));
    inbound.mockClear();
    await fireEvent("message", { message: makeTelegramMessage({ text: "/pair", chat: { id: 200, type: "private" }, from: { id: 999 } }), reply });
    expect(inbound).toHaveBeenCalledWith(expect.objectContaining({ text: "/pair", userId: "999", chatId: "200" }));
    expect(reply).not.toHaveBeenCalled();
    expect(am.isAllowed(999)).toBe(false);
    expect(existsSync(join(tmpDir, "access.json"))).toBe(false);
  });

  // ── sendApproval ──────────────────────────────────────────────────────────

  it("sendApproval returns an ApprovalHandle with cancel()", async () => {
    const callback = vi.fn();
    const prompt: PermissionPrompt = { tool_name: "Bash", description: "Allow action?" };
    const handle = await adapter.sendApproval(prompt, callback);
    expect(handle).toHaveProperty("cancel");
    expect(typeof handle.cancel).toBe("function");
    handle.cancel(); // should not throw
  });

  it("sendApproval emits approval_request event", async () => {
    const requests: unknown[] = [];
    adapter.on("approval_request", (r) => requests.push(r));

    const prompt: PermissionPrompt = { tool_name: "Bash", description: "Run rm -rf?" };
    await adapter.sendApproval(prompt, vi.fn());

    expect(requests).toHaveLength(1);
    const req = requests[0] as Record<string, unknown>;
    expect(typeof req.prompt).toBe("string");
    expect(req.nonce).toBeDefined();
  });

  it("sendApproval invokes callback with 'approve' on matching callback_query", async () => {
    const callback = vi.fn();
    let capturedNonce = "";

    adapter.on("approval_request", (r: unknown) => {
      capturedNonce = (r as Record<string, string>).nonce;
    });

    const prompt: PermissionPrompt = { tool_name: "Bash", description: "Do it?" };
    await adapter.sendApproval(prompt, callback);

    adapter.emit("callback_query", {
      callbackData: `approval:approve:${capturedNonce}`,
      from: { id: 42 },
    });

    expect(callback).toHaveBeenCalledWith("approve");
  });

  it("sendApproval invokes callback with 'deny' on matching callback_query", async () => {
    const callback = vi.fn();
    let capturedNonce = "";

    adapter.on("approval_request", (r: unknown) => {
      capturedNonce = (r as Record<string, string>).nonce;
    });

    const prompt: PermissionPrompt = { tool_name: "Bash", description: "Do it?" };
    await adapter.sendApproval(prompt, callback);

    adapter.emit("callback_query", {
      callbackData: `approval:deny:${capturedNonce}`,
      from: { id: 42 },
    });

    expect(callback).toHaveBeenCalledWith("deny");
  });

  // ── closeForumTopic ───────────────────────────────────────────────────────

  it("closeForumTopic calls bot.api.closeForumTopic with lastChatId and threadId", async () => {
    const bot = (adapter as unknown as { bot: { api: Record<string, ReturnType<typeof vi.fn>> } }).bot;
    adapter.setChatId("-100123456");
    await adapter.closeForumTopic(55);
    expect(bot.api.closeForumTopic).toHaveBeenCalledWith(-100123456, 55);
  });

  it("closeForumTopic is a no-op when lastChatId is not set", async () => {
    const bot = (adapter as unknown as { bot: { api: Record<string, ReturnType<typeof vi.fn>> } }).bot;
    // lastChatId defaults to null, so this should return without calling the API
    await expect(adapter.closeForumTopic(99)).resolves.toBeUndefined();
    expect(bot.api.closeForumTopic).not.toHaveBeenCalled();
  });

  it("closeForumTopic silently ignores API errors", async () => {
    const bot = (adapter as unknown as { bot: { api: Record<string, ReturnType<typeof vi.fn>> } }).bot;
    bot.api.closeForumTopic.mockRejectedValueOnce(new Error("TOPIC_CLOSED"));
    adapter.setChatId("-100123456");
    await expect(adapter.closeForumTopic(55)).resolves.toBeUndefined();
  });

  it("sendApproval does not invoke callback after signal abort", async () => {
    const controller = new AbortController();
    const callback = vi.fn();

    adapter.on("approval_request", () => {});

    const prompt: PermissionPrompt = { tool_name: "Bash", description: "Abort me?" };
    await adapter.sendApproval(prompt, callback, controller.signal);
    controller.abort();

    // A subsequent callback_query with a mismatched nonce should be ignored anyway
    adapter.emit("callback_query", { data: "approval:approve:stale-nonce" });
    expect(callback).not.toHaveBeenCalled();
  });
});
