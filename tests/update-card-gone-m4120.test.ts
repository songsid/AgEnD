/**
 * M-4120, Prism #4769 (1): /update in General points at the update card already there. A card deleted on the platform
 * must not be pointed at, so the adapters learn it from the platform:
 *
 * - `SendOpts.replyStrict`: Telegram sends `allow_sending_without_reply: false`, Discord `failIfNotExists: true`. A
 *   refusal because the replied message is gone throws ReplyTargetGoneError (nothing sent, no plain retry). Any other
 *   failure stays the send's own.
 * - Discord `messageGone`: the message fetched fresh. Unknown Message / Unknown Channel → true, found → false, anything
 *   else (no access, network) → null: not known, so the caller keeps the card.
 *
 * Real adapters with their platform API stubbed (as #2281's tests).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const home = mkdtempSync(join(tmpdir(), "agend-m4120-gone-home-"));
process.env.AGEND_HOME = home;

const { TelegramAdapter } = await import("../src/channel/adapters/telegram.js");
const { DiscordAdapter } = await import("../src/channel/adapters/discord.js");
const { ReplyTargetGoneError, StrictReplyRefusedError } = await import("../src/channel/message-edit-errors.js");

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });

describe("Telegram: a strict reply", () => {
  function tg(answer: (payload: any, n: number) => unknown = () => null) {
    const dir = mkdtempSync(join(tmpdir(), "agend-m4120-tg-")); dirs.push(dir);
    const adapter = new TelegramAdapter({ id: "tg", botToken: "123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghi", accessManager: { isAllowed: () => ({ allowed: true }) } as never, inboxDir: dir });
    const calls: any[] = [];
    (adapter.getBot() as any).api.config.use(async (_prev: unknown, method: string, payload: any) => {
      if (method !== "sendMessage") throw new Error(`unexpected Bot API ${method}`);
      calls.push(payload);
      const special = answer(payload, calls.length);
      if (special) return special;
      return { ok: true, result: { message_id: 100 + calls.length, date: 1, chat: { id: -100123, type: "supergroup" }, text: payload.text } };
    });
    return { adapter, calls };
  }
  it("asks Telegram not to send it without the message (allow_sending_without_reply: false)", async () => {
    const { adapter, calls } = tg();
    const sent = await adapter.sendText("-100123", "The update card is above", { threadId: "7", replyTo: "555", replyStrict: true });
    expect([calls.map(c => c.reply_parameters), calls[0].message_thread_id, sent.messageId]).toEqual([[{ message_id: 555, allow_sending_without_reply: false }], 7, "101"]);
  });
  it("the message is gone: ReplyTargetGoneError, and nothing is sent without it", async () => {
    const gone = tg(() => ({ ok: false, error_code: 400, description: "Bad Request: message to be replied not found" }));
    const err = await gone.adapter.sendText("-100123", "The update card is above", { threadId: "7", replyTo: "555", replyStrict: true }).catch(e => e);
    expect([err instanceof ReplyTargetGoneError, err.replyTo, gone.calls.length]).toEqual([true, "555", 1]);
  });
  it("another refusal over the reply (not a missing message): StrictReplyRefusedError, nothing sent plain", async () => {
    const other = tg(() => ({ ok: false, error_code: 400, description: "Bad Request: REPLY_MESSAGE_ID_INVALID" }));
    const err = await other.adapter.sendText("-100123", "hi", { replyTo: "555", replyStrict: true }).catch(e => e);
    expect([err instanceof StrictReplyRefusedError, err instanceof ReplyTargetGoneError, other.calls.length]).toEqual([true, false, 1]);
  });
  it("any other failure is the send's own (not a gone card)", async () => {
    const other = tg(() => ({ ok: false, error_code: 403, description: "Forbidden: bot was kicked" }));
    const err = await other.adapter.sendText("-100123", "hi", { replyTo: "555", replyStrict: true }).catch(e => e);
    expect([err instanceof ReplyTargetGoneError, /kicked/.test(String(err.message)), other.calls.length]).toEqual([false, true, 1]);
  });
});

describe("Discord: a strict reply and messageGone", () => {
  const SNOW = "1500000000000464899", GUILD = "1000000000000000201", THREAD = "1500000000000460000";
  function dc(send: (payload: unknown, n: number) => unknown, fetchMessage: () => unknown = () => ({ id: SNOW })) {
    const dir = mkdtempSync(join(tmpdir(), "agend-m4120-dc-")); dirs.push(dir);
    const calls: unknown[] = [];
    const fetched: unknown[] = [];
    const channel = {
      isTextBased: () => true,
      send: vi.fn(async (p: unknown) => { calls.push(p); return send(p, calls.length); }),
      messages: { fetch: vi.fn(async (o: unknown) => { fetched.push(o); return fetchMessage(); }) },
    };
    const channelFetch = vi.fn(async () => channel);
    const a = new DiscordAdapter({
      id: "dc", botToken: "t", accessManager: { canRead: () => true, canWrite: () => true } as any, inboxDir: dir, guildId: GUILD, registerCommands: false,
      clientFactory: () => ({ isReady: () => true, channels: { fetch: channelFetch }, on: () => {}, once: () => {}, destroy: vi.fn(async () => {}) }) as any,
    } as any);
    return { a, calls, fetched, channelFetch };
  }
  it("asks Discord to refuse it when the message is gone (failIfNotExists: true)", async () => {
    const { a, calls } = dc((_p, n) => ({ id: `m${n}` }));
    await a.sendText(GUILD, "hi", { threadId: THREAD, replyTo: SNOW, replyStrict: true });
    expect(calls).toEqual([{ content: "hi", reply: { messageReference: SNOW, failIfNotExists: true } }]);
  });
  it.each([
    [10008, "Unknown Message"],
    [50035, "Invalid Form Body\nmessage_reference[MESSAGE_REFERENCE_UNKNOWN_MESSAGE]: Unknown message"],
  ])("the message is gone (%s): ReplyTargetGoneError, nothing sent without it", async (code, message) => {
    const { a, calls } = dc(() => { throw Object.assign(new Error(message), { code }); });
    const err = await a.sendText(GUILD, "hi", { threadId: THREAD, replyTo: SNOW, replyStrict: true }).catch(e => e);
    expect([err instanceof ReplyTargetGoneError, calls.length]).toEqual([true, 1]);
  });
  // Prism #4769 r2: a strict reply is never sent without its reference; the non-strict fallback (#2281) stays.
  it("another refusal of the reference (no history access, another form error): StrictReplyRefusedError, not a gone card, nothing sent plain", async () => {
    const history = dc(() => { throw Object.assign(new Error("Cannot reply without permission to read message history"), { code: 160002 }); });
    const e1 = await history.a.sendText(GUILD, "hi", { threadId: THREAD, replyTo: SNOW, replyStrict: true }).catch(e => e);
    const form = dc(() => { throw Object.assign(new Error("Invalid Form Body\ncontent: Must be 2000 or fewer in length."), { code: 50035 }); });
    const e2 = await form.a.sendText(GUILD, "hi", { threadId: THREAD, replyTo: SNOW, replyStrict: true }).catch(e => e);
    expect([e1 instanceof StrictReplyRefusedError, e1 instanceof ReplyTargetGoneError, history.calls.length, e2 instanceof StrictReplyRefusedError, e2 instanceof ReplyTargetGoneError, form.calls.length])
      .toEqual([true, false, 1, true, false, 1]);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const plain = dc((_p, n) => { if (n === 1) throw Object.assign(new Error("Cannot reply without permission to read message history"), { code: 160002 }); return { id: "h2" }; });
    expect((await plain.a.sendText(GUILD, "hi", { threadId: THREAD, replyTo: SNOW })).messageId).toBe("h2");
  });
  it("messageGone: found → false (fetched fresh, from the thread); Unknown Message / Channel → true; anything else → null", async () => {
    const found = dc(() => ({}));
    expect(await found.a.messageGone(GUILD, SNOW, THREAD)).toBe(false);
    expect([(found.channelFetch.mock.calls as unknown[][])[0]?.[0], found.fetched]).toEqual([THREAD, [{ message: SNOW, force: true }]]);
    for (const [code, want] of [[10008, true], [10003, true], [50001, null], [undefined, null]] as const) {
      const g = dc(() => ({}), () => { throw Object.assign(new Error(`e${code}`), { code }); });
      expect(await g.a.messageGone(GUILD, SNOW, THREAD)).toBe(want);
    }
    expect(await found.a.messageGone(GUILD, "card1")).toBeNull();
  });
});
