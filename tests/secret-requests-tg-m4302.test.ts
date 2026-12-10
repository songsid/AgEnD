/**
 * M-4302 P3 (docs/design/agent-secrets.md §4.4): an agent asks a Telegram person for a secret. The adapter: `/start
 * sr_<id>` and the DM button start a capture; the person's next plain-text private message is the value, taken at the
 * adapter's first sight of the update (never a "message" event) and deleted after the save; a command, Cancel, the
 * deadline or the ask's end stops it. The fleet: the group's link button, the DM's callback button, who may start it,
 * and the saved file. A canary value is checked to be nowhere but the file.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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
import { SECRET_CAPTURE_MS, TelegramAdapter } from "../src/channel/adapters/telegram.js";
import { SECRETS_DIR } from "../src/agent-secrets.js";
import type { ChannelAdapter } from "../src/channel/types.js";
import type { ChannelConfig } from "../src/types.js";

const CANARY = "CANARY-4302-tg-91c3";
const ID = "0123456789abcdef0123456789abcdef";
const dirs: string[] = [];
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "agend-4302p3-")); dirs.push(d); return d; };
const fleets: FleetManager[] = [];
const stops: Array<() => void> = [];
beforeEach(() => { setLocale("en"); });
afterEach(() => {
  vi.useRealTimers(); vi.restoreAllMocks();
  for (const fm of fleets.splice(0)) { (fm as any).secretRequestsStore?.close(); (fm as any).replyButtonsCtl?.stop(); (fm as any).replyButtonsStore?.close(); }
  for (const s of stops.splice(0)) s();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  logged.length = 0;
});

// ── the adapter ──

const TOKEN = "123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghi";
function telegram(opts: { deleteFails?: boolean } = {}) {
  const adapter = new TelegramAdapter({ id: "tg", botToken: TOKEN, accessManager: { isAllowed: () => true } as never, inboxDir: scratch() });
  stops.push(() => { (adapter as any).httpAgent?.destroy(); (adapter as any).httpsAgent?.destroy(); });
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
  /** A fleet that always lets its person start, and records what reached it. */
  const fleetSide = () => {
    const seen: any[] = [];
    adapter.on("secret_request_start", (e: any) => { seen.push({ start: e.id, userId: e.userId }); e.begin(`Send the value for "gh".`, "Cancel"); });
    adapter.on("secret_request_submit", (e: any) => { seen.push({ submit: e.id, userId: e.userId, value: e.value }); e.done("Saved \"gh\".", "Delete it yourself."); });
    adapter.on("secret_capture_end", (e: any) => { seen.push({ end: e.id, userId: e.userId }); e.notice("Stopped."); });
    return seen;
  };
  const sent = () => calls.filter(c => c.method === "sendMessage").map(c => c.payload);
  return { adapter, bot, calls, messages, dm, group, click, fleetSide, sent };
}
const nowhere = (h: ReturnType<typeof telegram>) => {
  expect(JSON.stringify(h.messages), "message events").not.toContain(CANARY);
  expect(JSON.stringify(h.sent()), "messages sent").not.toContain(CANARY);
  expect(JSON.stringify(logged), "logs").not.toContain(CANARY);
};

describe("§4.4 the Telegram adapter", () => {
  it("/start sr_<id> in a private chat: the fleet decides, the prompt has Cancel; the next plain text is the value, deleted, and never a message", async () => {
    const h = telegram();
    const warn = vi.spyOn(console, "warn");
    const seen = h.fleetSide();
    await h.dm(`/start sr_${ID}`);
    expect(seen).toEqual([{ start: ID, userId: "7" }]);
    await vi.waitFor(() => expect(h.sent()).toHaveLength(1));
    expect(h.sent()[0]).toMatchObject({ chat_id: 7, text: "Send the value for \"gh\".", reply_markup: { inline_keyboard: [[{ text: "Cancel", callback_data: `srx:${ID}` }]] } });
    await h.dm(CANARY);
    expect(seen[1]).toEqual({ submit: ID, userId: "7", value: CANARY });
    await vi.waitFor(() => expect(h.sent()).toHaveLength(2));
    const del = h.calls.findIndex(c => c.method === "deleteMessage"), reply = h.calls.findIndex(c => c.method === "sendMessage" && c.payload.text === "Saved \"gh\".");
    expect(h.calls[del]!.payload).toEqual({ chat_id: 7, message_id: 502 });
    expect(del, "deleted before the confirmation").toBeLessThan(reply);
    expect(h.calls.some(c => c.method === "editMessageReplyMarkup" && c.payload.message_id === 101), "the prompt's Cancel goes").toBe(true);
    expect(h.messages, "neither the deep link nor the value is a message").toEqual([]);
    await h.dm("hello");
    expect(h.messages.map(m => m.text), "one value only").toEqual(["hello"]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(CANARY);
    nowhere(h);
  });
  it("a delete that fails: the confirmation asks the person to delete it", async () => {
    const h = telegram({ deleteFails: true });
    h.fleetSide();
    await h.dm(`/start sr_${ID}`);
    await h.dm(CANARY);
    await vi.waitFor(() => expect(h.sent().map(p => p.text)).toContain("Saved \"gh\".\nDelete it yourself."));
    nowhere(h);
  });
  it("a command ends the capture and goes on as usual; a photo goes on and the capture stays", async () => {
    const h = telegram();
    const seen = h.fleetSide();
    await h.dm(`/start sr_${ID}`);
    await h.dm(undefined, 7, { photo: [{ file_id: "p", file_unique_id: "p", width: 1, height: 1 }] });
    expect(seen).toHaveLength(1);
    expect(h.messages).toHaveLength(1);
    await h.dm("/help");
    expect(seen.at(-1)).toEqual({ end: ID, userId: "7" });
    expect(h.messages.map(m => m.text)).toContain("/help");
    await vi.waitFor(() => expect(h.sent().map(p => p.text)).toContain("Stopped."));
    await h.dm(CANARY);
    expect(seen.some(s => "submit" in s)).toBe(false);
    expect(h.messages.at(-1).text, "no capture any more: an ordinary message").toBe(CANARY);
  });
  it("only that person's private chat: their group message, and someone else's DM, are not taken", async () => {
    const h = telegram();
    const seen = h.fleetSide();
    await h.dm(`/start sr_${ID}`);
    await h.group("in the group");
    await h.dm("from someone else", 8);
    expect(h.messages.map(m => m.text)).toEqual(["in the group", "from someone else"]);
    expect(seen).toHaveLength(1);
    await h.dm(CANARY);
    expect(seen.at(-1)).toMatchObject({ submit: ID, value: CANARY });
  });
  it("after 10 minutes the next message is ordinary", async () => {
    const h = telegram();
    const seen = h.fleetSide();
    let now = 1_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    await h.dm(`/start sr_${ID}`);
    now += SECRET_CAPTURE_MS;
    await h.dm("late");
    expect(seen).toHaveLength(1);
    expect(h.messages.map(m => m.text)).toEqual(["late"]);
  });
  it("the DM button starts it; Cancel ends it (nothing taken after); the ask's end disarms it", async () => {
    const h = telegram();
    const seen = h.fleetSide();
    await h.click(`sr:${ID}`);
    expect(seen).toEqual([{ start: ID, userId: "7" }]);
    expect(h.calls.find(c => c.method === "answerCallbackQuery")?.payload).toMatchObject({ callback_query_id: "q1" });
    await h.click(`srx:${ID}`);
    expect(seen.at(-1)).toEqual({ end: ID, userId: "7" });
    await h.dm("after cancel");
    expect(h.messages.map(m => m.text)).toEqual(["after cancel"]);
    await h.click(`sr:${ID}`);
    h.adapter.disarmSecretCapture(ID);
    await h.dm("after the ask ended");
    expect(h.messages.map(m => m.text)).toEqual(["after cancel", "after the ask ended"]);
    expect(seen.some(s => "submit" in s)).toBe(false);
  });
  it("a refused start: the notice, and no capture", async () => {
    const h = telegram();
    h.adapter.on("secret_request_start", (e: any) => e.notice("This ask is for Bob."));
    await h.dm(`/start sr_${ID}`);
    await vi.waitFor(() => expect(h.sent().map(p => p.text)).toEqual(["This ask is for Bob."]));
    await h.dm("next");
    expect(h.messages.map(m => m.text)).toEqual(["next"]);
  });
  it("no fleet listening: the value is still never a message, and it is deleted", async () => {
    const h = telegram();
    h.adapter.on("secret_request_start", (e: any) => e.begin("p", "Cancel"));
    await h.dm(`/start sr_${ID}`);
    await h.dm(CANARY);
    expect(h.messages).toEqual([]);
    await vi.waitFor(() => expect(h.calls.some(c => c.method === "deleteMessage")).toBe(true));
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
  it("in the group: one link button to the bot's private chat (/start sr_<id>), no callback button", async () => {
    const h = fleet();
    const answer = await h.reply({ text: "I need a token.", secret_request: { name: "gh", for: "Ann@tg#7" } });
    expect(answer.error).toBeUndefined();
    const sent = h.rec.sends[0]!;
    expect(sent.opts.replyButtons).toBeUndefined();
    expect(sent.opts.urlButtons).toEqual([{ label: "Enter secret", url: expect.stringMatching(/^https:\/\/t\.me\/agend_bot\?start=sr_[0-9a-f]{32}$/) }]);
    expect(sent.text).toBe("I need a token.\n\n🔒 w asks Ann for the secret \"gh\". It's saved to a private file for w, and the value is never posted here.");
    expect(h.fm.webChatHistory.list("w").at(-1)!.secretRequest).toMatchObject({ for: "Ann", where: "telegram", state: "open" });
  });
  it("in the person's private chat: a callback button that asks right there", async () => {
    const h = fleet();
    await h.reply({ chat_id: "7", text: "x", secret_request: { name: "gh", for: "Ann@tg#7" } });
    expect(h.rec.sends[0]!.opts.urlButtons).toBeUndefined();
    expect(h.rec.sends[0]!.opts.replyButtons).toEqual([{ id: expect.stringMatching(/^sr:[0-9a-f]{32}$/), label: "Enter secret" }]);
  });
  it.each([
    ["a bot username not known yet", {}, { username: null }, /username isn't known yet/],
    ["someone the bot doesn't let speak", { for: "Eve@tg#9" }, {}, /Eve can't talk to you here/],
    ["the bot itself", { for: "Bot@tg#42" }, {}, /can't talk to you here/],
  ] as const)("refused, %s: nothing sent or asked", async (_n, ask, o, error) => {
    const h = fleet(o as never);
    const answer = await h.reply({ text: "x", secret_request: { name: "gh", for: "Ann@tg#7", ...ask } });
    expect(answer.error).toMatch(error);
    expect(h.rec.sends).toEqual([]);
    expect(h.any.secretRequestsStore?.open?.size ?? 0).toBe(0);
  });
  it("start: its person is prompted, anyone else told whose it is; the value saved 0600, the agent told the path, the card edited", async () => {
    const h = fleet();
    await h.reply({ text: "x", secret_request: { name: "gh", for: "Ann@tg#7" } });
    const id = idFromLink(h.rec);
    const seen: string[] = [];
    h.bus.emit("secret_request_start", { id, userId: "8", begin: () => seen.push("begin:8"), notice: (t: string) => seen.push(`notice:${t}`) });
    h.bus.emit("secret_request_start", { id, userId: "7", begin: (p: string, c: string) => seen.push(`begin:${p}|${c}`), notice: () => seen.push("notice:7") });
    expect(seen).toEqual(["notice:This ask is for Ann.", "begin:Send the value for \"gh\" as your next message. I'll delete it once it's saved.|Cancel"]);
    const done = new Promise<string[]>((r) => h.bus.emit("secret_request_submit", { id, userId: "7", value: CANARY, done: (a: string, b?: string) => r([a, b ?? ""]) }));
    expect(await done).toEqual(["Saved \"gh\". The agent was told where it is.", "I couldn't delete your message. Please delete it yourself."]);
    const path = join(h.work, SECRETS_DIR, "gh");
    expect(readFileSync(path, "utf8")).toBe(CANARY);
    expect(h.notices.map(n => n.text)).toEqual([expect.stringContaining(`🔒 Ann saved the secret "gh" you asked for at ${path}.`)]);
    expect(h.rec.edits.map(e => e.text)).toEqual(["x\n\n🔒 Ann saved \"gh\"."]);
    expect(h.rec.disarmed).toEqual([id]);
    expect(h.fm.webChatHistory.list("w").at(-1)!.secretRequest?.state).toBe("saved");
    for (const v of [h.rec.sends, h.rec.edits, h.notices, logged]) expect(JSON.stringify(v)).not.toContain(CANARY);
  });
  it("a capture that stopped: the person is told nothing was saved, and the ask stays open; a gone ask says so", async () => {
    const h = fleet();
    await h.reply({ text: "x", secret_request: { name: "gh", for: "Ann@tg#7" } });
    const id = idFromLink(h.rec);
    const said: string[] = [];
    h.bus.emit("secret_capture_end", { id, userId: "7", notice: (t: string) => said.push(t) });
    expect(said).toEqual(["Stopped waiting for \"gh\". Nothing was saved."]);
    expect(h.any.secretRequests().get(id)?.state).toBe("open");
    h.bus.emit("secret_request_start", { id: "f".repeat(32), userId: "7", begin: () => said.push("begin"), notice: (t: string) => said.push(t) });
    expect(said.at(-1)).toBe("This ask has ended.");
  });
  it("15 minutes unanswered: the capture is disarmed with the ask", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const h = fleet();
    await h.reply({ text: "x", secret_request: { name: "gh", for: "Ann@tg#7" } });
    const id = idFromLink(h.rec);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(h.rec.disarmed).toEqual([id]);
    expect(h.rec.edits.map(e => e.text)).toEqual(["x\n\n🔒 This ask for \"gh\" ended."]);
  });
});
