/** Shutdown is receive-only first: leave Telegram's offset queue intact for the next fleet. */
import { createServer, type ServerResponse } from "node:http";
import { HttpError } from "grammy";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { TelegramAdapter, telegramLastUpdateIdPath } from "../src/channel/adapters/telegram.js";
import { AccessManager } from "../src/channel/access-manager.js";
import { FleetManager } from "../src/fleet-manager.js";
import type { ChannelAdapter, InboundMessage } from "../src/channel/types.js";
const roots: string[] = [], cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { vi.useRealTimers(); for (const close of cleanups.splice(0).reverse()) await close(); vi.restoreAllMocks(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function scratch() { mkdirSync(".artifacts", { recursive: true }); const root = mkdtempSync(join(process.cwd(), ".artifacts/tg2411-")); roots.push(root); return root; }
const GROUP = -10012345, USER = 111, BOT = 12345;
function update(id: number, text: string) { return { update_id: id, message: { message_id: id, date: Math.floor(Date.now() / 1000), chat: { id: GROUP, type: "supergroup" }, from: { id: USER, is_bot: false, first_name: "fixture" }, text } }; }
async function rig() {
  const root = scratch(), inbox = join(root, "inbox"); mkdirSync(inbox);
  const pending: ReturnType<typeof update>[] = [], calls: Array<{ method: string; body: any }> = [];
  const reply = (res: ServerResponse, value: unknown) => { if (!res.destroyed) { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: true, result: value })); } };
  const server = createServer(async (req, res) => {
    let bytes = ""; for await (const chunk of req) bytes += chunk;
    const body = JSON.parse(bytes || "{}"), method = req.url!.split("/").pop()!; calls.push({ method, body });
    if (method === "getMe") reply(res, { id: BOT, is_bot: true, first_name: "fixture", username: "fixture_bot" });
    else if (method === "getUpdates") {
      // Real Bot API semantics: a fetch alone does not delete updates; only a later higher offset confirms them.
      const offset = Number(body.offset ?? 0); while (pending[0] && pending[0].update_id < offset) pending.shift();
      const values = pending.slice(0, Number(body.limit ?? 100));
      if (values.length || !body.timeout) reply(res, values); else setTimeout(() => reply(res, []), 15);
    } else if (method === "sendMessage") reply(res, { message_id: 99, date: Math.floor(Date.now() / 1000), chat: { id: GROUP, type: "supergroup" }, text: body.text });
    else reply(res, true);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
  const make = () => {
    const access = new AccessManager({ mode: "locked", allowed_users: [USER], max_pending_codes: 5, code_expiry_minutes: 10 }, join(root, "access.json"));
    const a = new TelegramAdapter({ id: "fixture", botToken: "12345:FAKE_TOKEN", accessManager: access, inboxDir: inbox, apiRoot: `http://127.0.0.1:${(server.address() as { port: number }).port}` });
    a.on("handler_error", () => {}); cleanups.push(() => a.stop().catch(() => {})); return a;
  };
  return { root, inbox, calls, pending, make };
}

it("stops receiving before daemon shutdown while preserving outbound retirement work", async () => {
  const fm = new FleetManager(scratch()), events: string[] = []; let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const adapter = { stopReceiving: vi.fn(() => { events.push("receive-fenced"); return gate; }), stop: vi.fn(async () => { events.push("transport-closed"); }) } as unknown as ChannelAdapter;
  vi.spyOn(fm as any, "observeWorkingState").mockImplementation(() => {});
  const daemon = { stop: vi.fn(async () => { events.push("daemon-stopped"); }) };
  (fm as any).daemons.set("fixture", daemon); fm.adapters.set("fixture", adapter);
  (fm as any).worlds.set("fixture", { adapter, stop: () => adapter.stop() });
  const stopped = fm.stopAll();
  expect(events).toEqual(["receive-fenced"]); expect(daemon.stop).not.toHaveBeenCalled();
  await new Promise(resolve => setImmediate(resolve)); expect(daemon.stop).not.toHaveBeenCalled();
  release(); await stopped;
  expect(events).toEqual(["receive-fenced", "daemon-stopped", "transport-closed"]);
});

it("late updates after the receive fence advance neither local floor nor remote offset, and restart delivers them once", async () => {
  const r = await rig(), a = r.make(), seen: string[] = [];
  a.on("message", (m: InboundMessage) => seen.push(m.text)); await a.start();
  await vi.waitFor(() => expect(r.calls.some(c => c.method === "getUpdates")).toBe(true));
  r.pending.push(update(1, "accepted-before-stop")); await vi.waitFor(() => expect(seen).toEqual(["accepted-before-stop"]));
  await (a as any).stopReceiving();
  const before = r.calls.filter(c => c.method === "getUpdates").length;
  r.pending.push(update(2, "during-stop")); await a.getBot().handleUpdate(update(2, "during-stop") as never);
  // Even a final SDK ACK with a higher last-tried id must not reach Telegram after the receive fence.
  await expect(a.getBot().api.getUpdates({ offset: 3, timeout: 0 })).resolves.toEqual([]);
  expect(r.pending.map(u => u.update_id)).toContain(2);
  await expect(a.sendText(String(GROUP), "shutdown-notice")).resolves.toHaveProperty("messageId", "99");
  await a.stop(); await new Promise(resolve => setTimeout(resolve, 30));
  expect(seen).toEqual(["accepted-before-stop"]);
  expect(JSON.parse(readFileSync(telegramLastUpdateIdPath(r.inbox, "fixture"), "utf8")).update_id).toBe(1);
  // A request issued before the fence can reach the fixture after cancellation; its old offset cannot ACK update2.
  expect(r.calls.filter(c => c.method === "getUpdates").slice(before).every(c => Number(c.body.offset ?? 0) <= 2)).toBe(true);
  expect(r.pending.map(u => u.update_id)).toContain(2);
  const b = r.make(), next: string[] = []; b.on("message", (m: InboundMessage) => next.push(m.text)); await b.start();
  await vi.waitFor(() => expect(next).toEqual(["during-stop"])); await new Promise(resolve => setTimeout(resolve, 50)); expect(next).toEqual(["during-stop"]);
});

it("a fetched batch released after shutdown is not persisted, dispatched or acknowledged", async () => {
  const r = await rig(), a = r.make(), seen: string[] = []; let release!: () => void, held = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  a.getBot().api.config.use(async (prev, method, payload, signal) => {
    const response = await prev(method, payload, signal);
    if (method === "getUpdates" && Array.isArray((response as any).result) && (response as any).result.length && !held) { held = true; await gate; }
    return response;
  });
  a.on("message", (m: InboundMessage) => seen.push(m.text)); await a.start(); r.pending.push(update(7, "held-during-stop"));
  await vi.waitFor(() => expect(held).toBe(true)); await (a as any).stopReceiving(); release();
  await new Promise(resolve => setTimeout(resolve, 50)); await a.stop();
  expect(seen).toEqual([]); expect(r.pending.map(u => u.update_id)).toEqual([7]);
  expect(r.calls.filter(c => c.method === "getUpdates").every(c => Number(c.body.offset ?? 0) <= 7)).toBe(true);
  const b = r.make(), next: string[] = []; b.on("message", (m: InboundMessage) => next.push(m.text)); await b.start();
  await vi.waitFor(() => expect(next).toEqual(["held-during-stop"]));
});

it("a polling reconnect delay cannot restart the old receiver after stop", async () => {
  const r = await rig(), a = r.make();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); vi.spyOn(console, "warn").mockImplementation(() => {});
  const start = vi.spyOn(a.getBot(), "start").mockRejectedValue(Error("inert network failure"));
  await a.start(); await Promise.resolve(); expect(start).toHaveBeenCalledTimes(1);
  await a.stopReceiving(); await vi.advanceTimersByTimeAsync(6_000); expect(start).toHaveBeenCalledTimes(1);
  await a.start(); await Promise.resolve(); expect(start).toHaveBeenCalledTimes(2);
  await a.stopReceiving(); await vi.advanceTimersByTimeAsync(6_000); expect(start).toHaveBeenCalledTimes(2);
  await a.stop();
});

it("a stopped receiver suppresses an SDK offset acknowledgement without deleting the pending queue", async () => {
  const r = await rig(), a = r.make(); await a.stopReceiving(); r.pending.push(update(17, "not-accepted"));
  await expect(a.getBot().api.getUpdates({ offset: 18, timeout: 0 })).resolves.toEqual([]);
  expect(r.pending.map(u => u.update_id)).toEqual([17]); expect(r.calls.filter(c => c.method === "getUpdates")).toEqual([]);
});

it("shutdown during the pre-delivery retry sleep returns empty without another transport call", async () => {
  const r = await rig(), a = r.make(); vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const error = new HttpError("inert getUpdates connect failure", Object.assign(Error("connect refused"), { code: "ECONNREFUSED", syscall: "connect" }));
  const prev = vi.fn().mockRejectedValueOnce(error).mockResolvedValue({ ok: true, result: [update(8, "unaccepted")] });
  const transform = a.getBot().api.config.installedTransformers()[0]!;
  const result = transform(prev as never, "getUpdates", { offset: 9 }, undefined);
  await vi.advanceTimersByTimeAsync(0); expect(prev).toHaveBeenCalledTimes(1);
  await a.stopReceiving(); await vi.advanceTimersByTimeAsync(250);
  await expect(result).resolves.toEqual({ ok: true, result: [] }); expect(prev).toHaveBeenCalledTimes(1);
  await a.stop();
});

it("a late onStart callback cannot restore readiness or emit started after the receive fence", async () => {
  const r = await rig(), a = r.make(), started = vi.fn(); a.on("started", started);
  let options: Parameters<ReturnType<typeof a.getBot>["start"]>[0], release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  vi.spyOn(a.getBot(), "start").mockImplementation(async value => { options = value; await gate; });
  await a.start(); await a.stopReceiving();
  options!.onStart!({ id: BOT, is_bot: true, first_name: "fixture", username: "fixture_bot" } as never);
  expect(a.connectionEvidence()).toMatchObject({ ready: false, stopped: true }); expect(started).not.toHaveBeenCalled();
  release(); await a.stop();
});

it("#5444 keeps full-text keyboards local to each Fleet topic and removes a cleared list", async () => {
  const r = await rig(), a = r.make(), fm = new FleetManager(r.root);
  const primary = { id: "fixture", type: "telegram", group_id: String(GROUP) };
  fm.fleetConfig = { channel: primary, channels: [primary, { id: "other", type: "telegram", group_id: "-100456" }],
    teams: { Ops: { members: ["one", "two"] } }, instances: {
      one: { topic_id: "11", channel_id: "fixture" }, two: { topic_id: "22", channel_id: "fixture" },
      elsewhere: { topic_id: "11", channel_id: "other" }, general: { topic_id: "1", general_topic: true, channel_id: "fixture" },
    } } as never;
  fm.routing.rebuild(fm.fleetConfig);
  fm.adapters.set(a.id, a);
  (fm as any).bindQuickReplies(a, a.id);
  const set = (key: string, list: string[]) => expect(fm.webPrefs.updateReplies(key, list).ok).toBe(true);
  const full = "Please send the complete list of changes from the past week.";
  set("team:Ops", ["B"]); set("agent:one", [full, "Another"]); set("agent:elsewhere", ["private"]); set("agent:general", ["General"]);
  const send = async (threadId?: string, chatId = String(GROUP)) => {
    await a.sendText(chatId, "hello", { threadId });
    return r.calls.at(-1)!.body;
  };
  expect(await send("11")).toMatchObject({ message_thread_id: 11, reply_markup: { keyboard: [[{ text: full }], [{ text: "Another" }]] } });
  const received = vi.fn();
  a.on("message", received);
  await a.getBot().init();
  const tap = update(90, full);
  await a.getBot().handleUpdate({ ...tap, message: { ...tap.message, message_thread_id: 11, is_topic_message: true } } as never);
  expect(received).toHaveBeenCalledWith(expect.objectContaining({
    userId: String(USER), threadId: "11", text: full, humanOrigin: expect.objectContaining({ ingress: "message" }),
  }));
  expect((await send("22")).reply_markup.keyboard).toEqual([[{ text: "B" }]]);
  expect((await send("1")).reply_markup.keyboard).toEqual([[{ text: "General" }]]);
  expect(await send("11", "-100456")).not.toHaveProperty("reply_markup");
  expect(await send(undefined, "123")).not.toHaveProperty("reply_markup");
  expect(await send("33")).not.toHaveProperty("reply_markup");
  set("agent:one", ["edited"]);
  await a.sendText(String(GROUP), "choose", { threadId: "11", replyButtons: [{ id: "yes", label: "Yes" }] });
  expect(r.calls.at(-1)!.body.reply_markup).toHaveProperty("inline_keyboard");
  expect((await send("11")).reply_markup.keyboard).toEqual([[{ text: "edited" }]]);
  set("team:Ops", []);
  expect((await send("22")).reply_markup).toEqual({ remove_keyboard: true });
  expect(await send("22")).not.toHaveProperty("reply_markup");
  expect((await send("11")).reply_markup.keyboard).toEqual([[{ text: "edited" }]]);
  fm.adapters.clear();
  expect(await send("11")).not.toHaveProperty("reply_markup");
});

it("#5444 synchronizes each topic on the first eligible send after restart, including offline clears", async () => {
  const r = await rig(), before = r.make(), chat = String(GROUP);
  before.topicReplies = () => ["old"];
  await before.sendText(chat, "before", { threadId: "11" });
  expect(r.calls.at(-1)!.body.reply_markup.keyboard).toEqual([[{ text: "old" }]]);
  await before.stop();
  const after = r.make();
  let list: string[] = [];
  after.topicReplies = (_, topic) => topic === "22" ? ["current"] : list;
  const send = async (threadId: string) => {
    await after.sendText(chat, "after", { threadId });
    return r.calls.at(-1)!.body.reply_markup;
  };
  await after.sendText(chat, "choose", { threadId: "11", replyButtons: [{ id: "ok", label: "OK" }] });
  expect(r.calls.at(-1)!.body.reply_markup).toHaveProperty("inline_keyboard");
  expect(await send("11")).toEqual({ remove_keyboard: true });
  expect(await send("11")).toBeUndefined();
  expect(await send("22")).toMatchObject({ keyboard: [[{ text: "current" }]] });
  expect(await send("33")).toEqual({ remove_keyboard: true });
  list = ["new"];
  expect(await send("11")).toMatchObject({ keyboard: [[{ text: "new" }]] });
  list = [];
  expect(await send("11")).toEqual({ remove_keyboard: true });
});

it.each(["late removal", "lost install response", "in-flight install"])(
  "#5444 does not reuse an unproven keyboard removal after %s", async scenario => {
    const r = await rig(), a = r.make();
    let list: string[] = [];
    a.topicReplies = () => list;
    const send = () => a.sendText(String(GROUP), "message", { threadId: "11" });
    const api = a.getBot().api;
    const real = api.sendMessage.bind(api);
    const transport = vi.spyOn(api, "sendMessage");
    let release!: () => void, received!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const accepted = new Promise<void>(resolve => { received = resolve; });
    const delayResponse = () => transport.mockImplementationOnce(async (...args) => {
      const result = await real(...args);
      received();
      await hold;
      return result;
    });
    if (scenario === "late removal") {
      delayResponse();
      const removing = send();
      await accepted;
      list = ["B"];
      await send();
      release();
      await removing;
    } else {
      await send();
      list = ["B"];
      if (scenario === "lost install response") {
        transport.mockImplementationOnce(async (...args) => {
          await real(...args);
          throw new Error("lost response");
        });
        await expect(send()).rejects.toThrow("lost response");
        expect(transport).toHaveBeenCalledTimes(2);
      } else {
        delayResponse();
        const installing = send();
        await accepted;
        list = [];
        await send();
        expect(r.calls.at(-1)!.body.reply_markup).toEqual({ remove_keyboard: true });
        release();
        await installing;
      }
    }
    expect(r.calls[1].body.reply_markup.keyboard).toEqual([[{ text: "B" }]]);
    list = [];
    await send();
    expect(r.calls.at(-1)!.body.reply_markup).toEqual({ remove_keyboard: true });
    await send();
    expect(r.calls.at(-1)!.body).not.toHaveProperty("reply_markup");
  });
