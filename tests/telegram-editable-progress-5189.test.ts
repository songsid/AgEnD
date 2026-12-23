/**
 * M-5189 (beta.6 host update): every edit of AgEnD's own progress line on Telegram was refused, "message can't be edited".
 * Telegram edits only a message with an inline keyboard or no markup, and an ordinary message in a Fleet topic carries the
 * topic's quick-reply keyboard, or its removal on the first one after a restart. Real TelegramAdapter over HTTP against a
 * fake Bot API that refuses edits by that rule (TDLib's can_edit_message); real senders; no network, no fleet started.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccessManager } from "../src/channel/access-manager.js";
import { TelegramAdapter } from "../src/channel/adapters/telegram.js";
import { FleetManager } from "../src/fleet-manager.js";
import { NeedsYouHub, type NeedsYouHubContext } from "../src/needs-you-hub.js";
import type { TaskInput } from "../src/needs-you.js";
import { setLocale, t } from "../src/locale.js";
import { RestartProgress } from "../src/restart-progress.js";
import { TopicCommands } from "../src/topic-commands.js";

const GROUP = "-10012345", GENERAL = "1", TOPIC = "11";
const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const undo of cleanups.splice(0).reverse()) await undo(); vi.restoreAllMocks(); setLocale("en"); });

interface Posted { id: number; thread?: number; text: string; first: string; markup?: Record<string, unknown>; edits: number }
/** The fake Bot API: what each message says now, and the edits it refused. */
async function telegram(replies: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "agend-5189-")), inbox = join(dir, "inbox"); mkdirSync(inbox);
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const posted: Posted[] = [], refused: number[] = [];
  const server = createServer(async (req, res) => {
    let bytes = ""; for await (const chunk of req) bytes += chunk;
    const body = JSON.parse(bytes || "{}"), method = req.url!.split("/").pop()!;
    const answer = (status: number, value: object) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
    const refuse = (description: string) => answer(400, { ok: false, error_code: 400, description });
    if (method === "sendMessage") {
      const row: Posted = { id: posted.length + 1, thread: body.message_thread_id, text: body.text, first: body.text, markup: body.reply_markup, edits: 0 };
      posted.push(row);
      return answer(200, { ok: true, result: { message_id: row.id, date: 1, chat: { id: Number(GROUP), type: "supergroup" }, text: row.text } });
    }
    if (method === "deleteMessage") return refuse("Bad Request: message can't be deleted");
    if (method !== "editMessageText") return answer(200, { ok: true, result: true });
    const row = posted.find(p => p.id === body.message_id);
    if (!row) return refuse("Bad Request: message to edit not found");
    if (row.markup && !("inline_keyboard" in row.markup)) { refused.push(row.id); return refuse("Bad Request: message can't be edited"); }
    row.text = body.text; row.markup = body.reply_markup; row.edits++;
    return answer(200, { ok: true, result: true });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => { server.closeAllConnections(); return new Promise<void>(resolve => server.close(() => resolve())); });
  const adapter = new TelegramAdapter({
    id: "telegram", botToken: "12345:FAKE_TOKEN", inboxDir: inbox, apiRoot: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    accessManager: new AccessManager({ mode: "locked", allowed_users: [111], max_pending_codes: 5, code_expiry_minutes: 10 }, join(dir, "access.json")),
  });
  cleanups.push(() => adapter.stop().catch(() => {}));
  // As FleetManager.bindQuickReplies sets it: this group's topics, each with its saved replies.
  adapter.topicReplies = chatId => chatId === GROUP ? replies : undefined;
  return { dir, adapter, posted, refused };
}
/** What an ordinary message carries: the saved replies, or (the first after a restart) the removal of an old keyboard. */
const ordinary = (replies: string[]) => replies.length ? { keyboard: replies.map(text => [{ text }]), resize_keyboard: true } : { remove_keyboard: true };

async function fleet(replies: string[]) {
  const tg = await telegram(replies), fm = new FleetManager(tg.dir) as any;
  const channel = { id: "telegram", type: "telegram", group_id: GROUP };
  fm.fleetConfig = { channel, channels: [channel], instances: {
    general: { working_directory: tg.dir, general_topic: true, channel_id: "telegram", topic_id: GENERAL },
    worker: { working_directory: tg.dir, channel_id: "telegram", topic_id: TOPIC },
  } };
  fm.logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() };
  fm.adapter = tg.adapter; fm.adapters.set("telegram", tg.adapter);
  fm.worlds.set("telegram", { id: "telegram", adapter: tg.adapter, groupId: GROUP });
  return { ...tg, fm };
}

/** The Needs you list with one stalled card (nothing to press in chat), General being topic 7; a clock the test moves. */
function needsYou(dir: string, adapter: TelegramAdapter) {
  let mono = 0, id = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const card = (title: string): TaskInput => ({ uuid: "u1", code: "M-1", title, status: "stalled", assignee: "worker", version: 1, note: "", since: 1 });
  const tasks = [card("first")];
  const hub = new NeedsYouHub({
    dataDir: dir, now: () => 1_000_000, mono: () => mono,
    setTimer: (fn, ms) => { timers.set(++id, { at: mono + ms, fn }); return id; }, clearTimer: h => { timers.delete(h as number); },
    prompts: () => [], instances: () => [], deliveries: () => [], ownerOf: () => "telegram",
    worlds: () => [{ id: "telegram", place: { type: "telegram", groupId: GROUP }, adapter }],
    noticeTarget: () => ({ chatId: GROUP, threadId: "7" }), laneTarget: () => null, instanceTopic: () => undefined,
    isFleetAdmin: () => true, fleetAdmins: () => [], emitSse: () => {}, acknowledge: () => true,
    settings: () => ({ liveMessage: true, dm: false }), stopping: () => false, t: (k, ...a) => `${k}(${a.join(",")})`,
    log: () => {}, tasks: () => tasks, taskAction: () => ({ ok: true, message: "" }),
  } as NeedsYouHubContext);
  cleanups.push(() => hub.stop());
  /** Move the clock on; every timer now due runs once. */
  const advance = (ms: number) => { mono += ms; for (const [h, timer] of [...timers]) if (timer.at <= mono) { timers.delete(h); timer.fn(); } };
  return { hub, advance, rename: (title: string) => { tasks[0] = card(title); hub.poke(); } };
}

describe.each([["no saved quick replies", []], ["saved quick replies", ["Status?", "Go on"]]] as Array<[string, string[]]>)("M-5189, %s", (_, replies) => {
  it("control: an ordinary message carries the keyboard, and Telegram refuses its edit", async () => {
    const { adapter, posted, refused } = await telegram(replies);
    const sent = await adapter.sendText(GROUP, "hello", { threadId: GENERAL });
    expect(posted[0]!.markup).toEqual(ordinary(replies));
    await expect(adapter.editMessage(GROUP, sent.messageId, "again", GENERAL)).rejects.toThrow("message can't be edited");
    expect(refused).toEqual([1]);
  });

  it.each([["plain", "hello", {}], ["markdown", "**hello**", { format: "markdown" }], ["with links", "see here", { textLinks: [{ offset: 4, length: 4, url: "https://example.com/" }] }]])(
    "an editable message (%s) is posted without it and can be edited; the topic's next message has it", async (_kind, text, opts) => {
      const { adapter, posted, refused } = await telegram(replies);
      const sent = await adapter.sendText(GROUP, text, { threadId: GENERAL, editable: true, ...opts } as never);
      expect(posted[0]).toMatchObject({ thread: undefined, markup: undefined });
      await adapter.editMessage(GROUP, sent.messageId, "done", GENERAL);
      expect(posted[0]).toMatchObject({ text: "done", edits: 1 });
      await adapter.sendText(GROUP, "next", { threadId: GENERAL });
      expect(posted[1]!.markup).toEqual(ordinary(replies));
      expect(refused).toEqual([]);
    });

  it("restart progress: one message, edited from its first line to its last", async () => {
    const { adapter, posted, refused } = await telegram(replies), warn = vi.fn();
    const progress = new RestartProgress(6, Date.now(), { warn });
    await expect(progress.start({ adapter, chatId: GROUP, threadId: GENERAL })).resolves.toBe(true);
    for (let i = 0; i < 6; i++) progress.markReady();
    await expect(progress.finish()).resolves.toBe(true);
    expect(posted).toHaveLength(1);
    expect(posted[0]!.edits).toBeGreaterThan(0);
    expect(posted[0]!.text).not.toBe(posted[0]!.first);
    expect(refused).toEqual([]); expect(warn).not.toHaveBeenCalled();
  });

  it("an update's completion posted fresh, after its own message could not be edited, can still be edited", async () => {
    const { adapter, posted, refused } = await telegram(replies);
    const progress = new RestartProgress(1, Date.now(), { warn: vi.fn() }, { mode: "update" });
    await progress.resume({ adapter, chatId: GROUP, threadId: GENERAL }, "999");   // a message that is gone
    progress.markReady();
    await expect(progress.finish()).resolves.toBe(true);
    expect(posted).toHaveLength(1);
    await adapter.editMessage(GROUP, "1", "with a warning", GENERAL);  // what the update's cleanup watch does later
    expect(posted[0]!.text).toBe("with a warning"); expect(refused).toEqual([]);
  });

  it("a completion the background retry posts can be edited too", async () => {
    const { adapter, posted } = await telegram(replies);
    const progress = new RestartProgress(1, Date.now(), { warn: vi.fn() }, { mode: "update" }) as any;
    progress.target = { adapter, chatId: GROUP, threadId: GENERAL };
    progress.deferredTerminal = { text: "late", giveUpAt: Date.now() + 60_000 };
    await progress.postDeferred(progress.deferredTerminal, adapter, progress.target);
    expect(posted).toEqual([expect.objectContaining({ text: "late", markup: undefined })]);
  });

  it.each([["/restart full", "restart.full_launch_failed"], ["/update now", "update.failure.launch"]])("%s: its own message says how it went", async (text, outcome) => {
    const { dir, adapter, posted, refused } = await telegram(replies);
    const commands = new TopicCommands({                               // no launcher: the command says so on its own message
      adapter, adapters: new Map([["telegram", adapter]]), fleetConfig: { channel: { access: { allowed_users: ["111"] } } },
      hasFleetAdmins: () => true, isFleetAdmin: () => true, isFleetStopping: () => false, dataDir: dir,
    } as never);
    await commands.handleGeneralCommand({ text, chatId: GROUP, threadId: GENERAL, messageId: "9", userId: "111", adapterId: "telegram", username: "op", timestamp: new Date() } as never);
    expect(posted.map(p => p.text)).toEqual([t(outcome)]);
    expect(posted[0]!.edits).toBe(1); expect(refused).toEqual([]);
  });

  it("the notice of a restart from Settings: the restart's progress goes on it", async () => {
    const { fm, adapter, posted } = await fleet(replies);
    const notice = await fm.postSelfRestartNotice();
    await adapter.editMessage(notice.chatId, notice.messageId, "restarting", notice.threadId);
    expect(posted).toEqual([expect.objectContaining({ text: "restarting", first: t("restart.settings_triggered"), edits: 1 })]);
  });

  it("a menu's outcome posted as a new message: the result goes on it", async () => {
    const { fm, adapter, posted } = await fleet(replies);
    const id = await fm.publishSelectionOutcome({ adapter, adapterChatId: GROUP, adapterThreadId: TOPIC, respond: vi.fn() }, "Switching…");
    await adapter.editMessage(GROUP, id, "Switched", TOPIC);
    expect(posted).toEqual([expect.objectContaining({ thread: Number(TOPIC), text: "Switched", edits: 1 })]);
  });

  it("a held dialog's notices, in the agent's topic and in General, are edited in place", async () => {
    const { fm, posted, refused } = await fleet(replies);
    cleanups.push(() => fm.parkedNoticesStore?.dispose());
    fm.showParkedNotice("worker", "topic: held", "general: held");
    await vi.waitFor(() => expect(posted).toHaveLength(2));
    await new Promise(resolve => setTimeout(resolve, 20));
    fm.showParkedNotice("worker", "topic: still held", "general: still held");
    await vi.waitFor(() => expect(posted.map(p => p.text).sort()).toEqual(["general: still held", "topic: still held"]));
    expect(posted).toHaveLength(2); expect(refused).toEqual([]);
  });

  it("with no General agent, a held dialog's fleet notice is edited in place", async () => {
    const { fm, posted, refused } = await fleet(replies);
    cleanups.push(() => fm.parkedNoticesStore?.dispose());
    delete fm.fleetConfig.instances.general;
    vi.spyOn(fm, "fleetNoticeTarget").mockReturnValue({ chatId: GROUP, opts: { threadId: GENERAL } });
    fm.showParkedNotice("worker", null, "held");
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    await new Promise(resolve => setTimeout(resolve, 20));
    fm.showParkedNotice("worker", null, "still held");
    await vi.waitFor(() => expect(posted.map(p => p.text)).toEqual(["still held"]));
    expect(refused).toEqual([]);
  });

  it("a CLI install: its output is edited into the one message", async () => {
    const { fm, adapter, posted, refused } = await fleet(replies);
    let watch: any;
    fm.hostInstallBinaryPresent = async () => false;
    fm.openInstallWindow = async (_b: unknown, _i: unknown, _c: unknown, w: unknown) => { watch = w; return { opened: true }; };
    await fm.startInstallSession("codex", { adapter, adapterId: "telegram", chatId: GROUP, threadId: GENERAL });
    watch.onProgress("fetching packages");
    await vi.waitFor(() => expect(posted[0]?.text).toContain("fetching packages"), { timeout: 5_000 });
    expect(posted).toHaveLength(1); expect(refused).toEqual([]);
    await watch.onDone({ ok: false, detail: "cancelled" });
  });

  it("the Needs you list with no button to press is edited in place, and the topic's next message has the keyboard", async () => {
    const { dir, adapter, posted, refused } = await telegram(replies);
    const list = needsYou(dir, adapter);
    list.hub.start();
    await vi.waitFor(() => { list.advance(0); expect(posted).toHaveLength(1); });
    expect(posted[0]).toMatchObject({ thread: 7, markup: undefined });
    expect(posted[0]!.text).toContain("first");
    list.rename("second");
    await vi.waitFor(() => { list.advance(1_000); expect(posted[0]!.text).toContain("second"); });
    expect(posted).toHaveLength(1); expect(refused).toEqual([]);
    await adapter.sendText(GROUP, "next", { threadId: "7" });
    expect(posted[1]!.markup).toEqual(ordinary(replies));
  });
});
