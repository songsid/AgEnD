// Telegram links to the verified dashboard. No chat input is captured.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const logged: unknown[] = [];
vi.mock("node:child_process", async original => ({ ...await original<typeof import("node:child_process")>(),
  spawn: () => { throw Error("No process"); }, execFileSync: () => { throw Error("No CLI"); }, execSync: () => { throw Error("No CLI"); }, spawnSync: () => { throw Error("No CLI"); } }));
vi.mock("node:inspector", () => ({ Session: class { constructor() { throw Error("No inspector"); } } }));
vi.mock("../src/backend/index.js", async original => ({ ...await original<typeof import("../src/backend/index.js")>(), createBackend: () => { throw Error("No backend"); } }));
vi.mock("../src/tmux-manager.js", async original => ({ ...await original<typeof import("../src/tmux-manager.js")>(), TmuxManager: new Proxy({}, { get: () => () => { throw Error("No tmux"); } }) }));
vi.mock("../src/logger.js", () => {
  const log = (...a: unknown[]) => { logged.push(a); };
  return { createLogger: () => ({ info: log, warn: log, debug: log, error: log, trace: log, fatal: log, child() { return this; } }) };
});
import { FleetManager } from "../src/fleet-manager.js";
import { setLocale } from "../src/locale.js";
import { AdapterWorld } from "../src/adapter-world.js";
import { AccessManager } from "../src/channel/access-manager.js";
import { TelegramAdapter } from "../src/channel/adapters/telegram.js";
import type { ChannelAdapter } from "../src/channel/types.js";
import type { ChannelConfig } from "../src/types.js";

const CANARY = "CANARY-4302-tg-91c3";
const ID = "0123456789abcdef0123456789abcdef";
const dirs: string[] = [];
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "agend-4302p3-")); dirs.push(d); return d; };
const fleets: FleetManager[] = [];
const stops: Array<() => void> = [];
beforeEach(() => { setLocale("en"); });
afterEach(async () => {
  vi.useRealTimers(); vi.restoreAllMocks();
  for (const fm of fleets.splice(0)) { (fm as any).secretRequestsStore?.close(); (fm as any).replyButtonsCtl?.stop(); (fm as any).replyButtonsStore?.close(); }
  for (const s of stops.splice(0)) await s();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  logged.length = 0;
});

// ── the adapter ──

const TOKEN = "123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghi";
function telegram(opts: { deleteFails?: boolean } = {}) {
  const adapter = new TelegramAdapter({ id: "tg", botToken: TOKEN, accessManager: { isAllowed: () => true } as never, inboxDir: scratch() });
  stops.push(async () => { await adapter.stop(); });
  const bot = adapter.getBot() as any;
  bot.botInfo = { id: 42, is_bot: true, first_name: "agend", username: "agend_bot", can_join_groups: true, can_read_all_group_messages: true, supports_inline_queries: false };
  const calls: Array<{ method: string; payload: any }> = [];
  let n = 100;
  bot.api.config.use(async (_prev: unknown, method: string, payload: any) => {
    calls.push({ method, payload });
    if (method === "deleteMessage" && opts.deleteFails) throw new Error("message can't be deleted");
    if (method === "sendMessage") return { ok: true, result: { message_id: ++n, date: 1, chat: { id: payload.chat_id, type: "private" }, text: payload.text } };
    return { ok: true, result: true };
  });
  const messages: any[] = [];
  adapter.on("message", (m: any) => messages.push(m));
  let u = 0;
  const dm = (text: string | undefined, from = 7, extra: Record<string, unknown> = {}) => bot.handleUpdate({ update_id: ++u, message: {
    message_id: 500 + u, date: Math.floor(Date.now() / 1000), chat: { id: from, type: "private", first_name: "Ann" }, from: { id: from, is_bot: false, first_name: "Ann" },
    ...(text !== undefined ? { text } : {}), ...extra } });
  const group = (text: string, from = 7) => bot.handleUpdate({ update_id: ++u, message: {
    message_id: 500 + u, date: Math.floor(Date.now() / 1000), chat: { id: -100123, type: "supergroup", title: "fleet" }, from: { id: from, is_bot: false, first_name: "Ann" }, text } });
  const click = (data: string, from = 7) => bot.handleUpdate({ update_id: ++u, callback_query: {
    id: `q${u}`, chat_instance: "ci", data, from: { id: from, is_bot: false, first_name: "Ann" },
    message: { message_id: 77, date: 1, chat: { id: from, type: "private", first_name: "Ann" } } } });
  const sent = () => calls.filter(c => c.method === "sendMessage").map(c => c.payload);
  return { adapter, bot, calls, messages, dm, group, click, sent };
}
const nowhere = (h: ReturnType<typeof telegram>) => {
  expect(JSON.stringify(h.messages), "message events").not.toContain(CANARY);
  expect(JSON.stringify(h.sent()), "messages sent").not.toContain(CANARY);
  expect(JSON.stringify(logged), "logs").not.toContain(CANARY);
};

describe("§4.4 the Telegram adapter", () => {
  it("old deep links and button clicks only give instructions and never arm capture", async () => {
    const h = telegram(), submit = vi.fn(), clicks = vi.fn((e: any) => e.notice("Open dashboard"));
    h.adapter.on("secret_request_click", clicks);
    h.adapter.on("secret_request_submit", submit);
    await h.dm(`/start sr_${ID}`);
    await vi.waitFor(() => expect(h.sent()).toHaveLength(1));
    expect(h.sent()[0]).toMatchObject({ chat_id: 7, text: "Open dashboard" });
    await h.click(`sr:${ID}`);
    expect(clicks).toHaveBeenCalledTimes(2);
    await h.dm("ordinary message");
    expect(submit).not.toHaveBeenCalled();
    expect(h.messages).toHaveLength(1);
    expect(h.calls.some(c => c.method === "deleteMessage")).toBe(false);
    nowhere(h);
  });
});

// ── the fleet ──

interface Rec { sends: Array<{ chatId: string; text: string; opts: any }>; edits: Array<{ chatId: string; messageId: string; text: string }>; disarmed: string[] }
function telegramLike(rec: Rec): ChannelAdapter {
  let n = 0;
  return {
    id: "tg", type: "telegram", supportsReplyButtons: true,
    sendText: async (chatId: string, text: string, o: any) => { rec.sends.push({ chatId, text, opts: o }); return { messageId: `m${++n}`, chatId }; },
    sendFile: async () => ({ messageId: "f", chatId: "x" }),
    editMessageRemoveButtons: async (chatId: string, messageId: string, text: string) => { rec.edits.push({ chatId, messageId, text }); },
    disarmSecretCapture: (id: string) => { rec.disarmed.push(id); },
    on() { return this; },
  } as unknown as ChannelAdapter;
}
function fleet(opts: { username?: string | null } = {}) {
  const dir = scratch(), work = scratch();
  const fm = new FleetManager(dir);
  fleets.push(fm);
  const any = fm as any;
  const rec: Rec = { sends: [], edits: [], disarmed: [] };
  const adapter = telegramLike(rec);
  const channel = { id: "tg", type: "telegram", mode: "topic", bot_token_env: "X", group_id: "-100", access: { mode: "locked", allowed_users: ["7", "8"], max_pending_codes: 0, code_expiry_minutes: 0 } } as unknown as ChannelConfig;
  any.fleetConfig = { channels: [channel], defaults: {}, instances: { w: { working_directory: work, topic_id: "42", channel_id: "tg" } } };
  const world = new AdapterWorld("tg", adapter, new AccessManager(channel.access as any, join(dir, "access.json")), channel);
  world.botUserId = "42";
  if (opts.username !== null) world.botUsername = opts.username ?? "agend_bot";
  any.worlds.set("tg", world);
  any.adapter = adapter;
  const answers: any[] = [];
  any.instanceIpcClients.set("w", { send: (m: unknown) => { answers.push(m); return true; } });
  any.getInstanceIdle = () => true; any.clearCancelButton = () => {}; any.reactDone = () => {};
  any.deliverToInstance = vi.fn(async () => true);
  const notices: Array<{ key: string; text: string }> = [];
  any.admitPollResults = (_set: any, key: string, text: string) => { notices.push({ key, text }); return true; };
  const bus = new EventEmitter();
  any.bindSecretRequestEvents(bus, "tg", () => true);
  const reply = async (args: Record<string, unknown>) => {
    const before = answers.length;
    await any.handleOutboundFromInstance("w", { tool: "reply", args: { chat_id: "-100", ...args }, fleetRequestId: `r${before}` });
    await vi.waitFor(() => expect(answers.length).toBeGreaterThan(before));
    return answers[answers.length - 1];
  };
  return { fm, any, rec, notices, reply, work, bus };
}
const idFromLink = (rec: Rec) => /start=sr_([0-9a-f]{32})$/.exec(rec.sends.at(-1)!.opts.urlButtons[0].url)![1]!;

describe("§4.4 the fleet: a Telegram ask", () => {
  it("links to the live named dashboard without its query, sign-in credentials or fragment", async () => {
    const h = fleet();
    h.any.fleetConfig.web = { public_link: { hostname: "desk.example.org" } };
    h.any.publicWebLink = { openSignin: () => ({ url: "https://desk.example.org/path?token=private#private" }) };
    const answer = await h.reply({ text: "I need a token.", secret_request: { name: "gh", for: "Ann@tg#7" } });
    expect(answer.error).toBeUndefined();
    const sent = h.rec.sends[0]!;
    expect(sent.opts.replyButtons).toBeUndefined();
    expect(sent.opts.urlButtons).toEqual([{ label: "Open web form", url: "https://desk.example.org/ui/chat/w" }]);
    expect(sent.text).toBe("I need a token.\n\n🔒 w asks Ann for the secret \"gh\". AgEnD saves it encrypted for w.");
    expect(h.fm.webChatHistory.list("w").at(-1)!.secretRequest).toMatchObject({ for: "Ann", where: "telegram", state: "open" });
  });
  it("uses private instructions for an open HTTP link even when the configured hostname matches", async () => {
    const h = fleet();
    h.any.fleetConfig.web = { public_link: { hostname: "desk.example.org" } };
    h.any.publicWebLink = { openSignin: () => ({ url: "http://desk.example.org/" }) };
    await h.reply({ text: "x", secret_request: { name: "gh", for: "Ann@tg#7" } });
    const { urlButtons, replyButtons } = h.rec.sends[0]!.opts;
    expect(urlButtons).toBeUndefined();
    expect(replyButtons).toEqual([{ id: expect.stringMatching(/^sr:[0-9a-f]{32}$/), label: "Open web form" }]);
    const notice = vi.fn();
    h.bus.emit("secret_request_click", { id: replyButtons[0].id.slice(3), userId: "7", notice });
    expect(notice).toHaveBeenCalledWith(expect.stringContaining("dashboard"));
  });
  it("in the person's private chat: a callback button for private instructions", async () => {
    const h = fleet();
    await h.reply({ chat_id: "7", text: "x", secret_request: { name: "gh", for: "Ann@tg#7" } });
    expect(h.rec.sends[0]!.opts.urlButtons).toBeUndefined();
    expect(h.rec.sends[0]!.opts.replyButtons).toEqual([{ id: expect.stringMatching(/^sr:[0-9a-f]{32}$/), label: "Open web form" }]);
  });
  it.each([
    ["someone the bot doesn't let speak", { for: "Eve@tg#9" }, {}, /Eve can't talk to you here/],
    ["the bot itself", { for: "Bot@tg#42" }, {}, /can't talk to you here/],
  ] as const)("refused, %s: nothing sent or asked", async (_n, ask, o, error) => {
    const h = fleet(o as never);
    const answer = await h.reply({ text: "x", secret_request: { name: "gh", ...ask } });
    expect(answer.error).toMatch(error);
    expect(h.rec.sends).toEqual([]);
    expect(h.any.secretRequestsStore?.open?.size ?? 0).toBe(0);
  });
  it("a group without HTTPS or a bot username gives only private dashboard instructions", async () => {
    const h = fleet({ username: null });
    await h.reply({ text: "x", secret_request: { name: "gh", for: "Ann@tg#7" } });
    const id = h.rec.sends[0]!.opts.replyButtons[0].id.slice(3), notice = vi.fn();
    h.bus.emit("secret_request_click", { id, userId: "8", notice });
    expect(notice).toHaveBeenCalledWith("This ask is for Ann.");
    h.bus.emit("secret_request_click", { id, userId: "7", notice });
    expect(notice).toHaveBeenCalledWith(expect.stringContaining("dashboard"));
    expect(h.bus.listenerCount("secret_request_submit")).toBe(0);
    expect(h.any.secretRequests().get(id).state).toBe("open");
  });
});
