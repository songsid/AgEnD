/**
 * #3011: a set's deadline is fixed at prepare(), before the send. When the platform confirms the send after that
 * deadline (a 20 s poll on a slow Discord send), arm() saw nothing ahead (nextExpiry then looked only past `now`), so no timer
 * was armed and the poll stayed open until something unrelated swept. bind() now sweeps at once for a past-due set.
 * The real store (scratch sqlite) and controller; a fake clock and a recording timer — no other trigger exists here.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DiscordAPIError } from "discord.js";
import { GrammyError } from "grammy";
import { ReplyButtonStore } from "../src/reply-buttons.js";
import { ReplyButtonsController, type ReplyButtonsDeps } from "../src/reply-buttons-controller.js";
import type { PollConfig } from "../src/reply-polls.js";

const cleanup: Array<() => void> = [];
afterEach(() => { for (const c of cleanup.splice(0)) c(); vi.restoreAllMocks(); });

function rig() {
  const dir = mkdtempSync(join(tmpdir(), "agend-3011-"));
  const store = new ReplyButtonStore(join(dir, "buttons.db"));
  let now = 1_000_000;
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const admitted: Array<{ key: string; text: string }> = [];
  const infos: Array<[object, string | undefined]> = [];
  const settled: unknown[] = [];
  const adapter = { settleReplyButtons: vi.fn(async (...a: unknown[]) => { settled.push(a); }), renderPoll: vi.fn(async () => {}) };
  const adapterFor = vi.fn<ReplyButtonsDeps["adapterFor"]>(() => adapter as never);
  const adapterConfigured = vi.fn(() => true);
  const deliver = vi.fn(async () => true);
  const deps: ReplyButtonsDeps = {
    store, now: () => now, monotonic: () => now,
    adapterFor, adapterConfigured, mayClick: (_set, user) => user === "alice", deliver, publish: () => {},
    admitResults: (_set, key, text) => { admitted.push({ key, text }); return true; },
    logger: { info: (o, m) => { infos.push([o, m]); }, warn() {} },
    setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
    clearTimer: (h) => { const i = timers.indexOf(h as never); if (i >= 0) timers.splice(i, 1); },
  };
  let ctl = new ReplyButtonsController(deps);
  cleanup.push(() => { ctl.stop(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { store, get ctl() { return ctl; }, timers, admitted, infos, settled, adapter, adapterFor, adapterConfigured, deliver,
    restart: () => { ctl.stop(); ctl = new ReplyButtonsController(deps); },
    advance: (ms: number) => { now += ms; }, now: () => now };
}
const where = { instance: "quiz", adapterId: "dc", chatId: "guild", threadId: "room" };
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise(r => setImmediate(r)); };

describe("#3011: a set bound after its own deadline", () => {
  it("a 20 s poll whose send is confirmed 25 s later closes and its results reach the agent, with no other trigger", async () => {
    const r = rig();
    const poll: PollConfig = { seconds: 20, multi: false, reveal: "close", showVoters: false, question: "Q?" };
    const p = r.ctl.prepare(where, [{ label: "A", value: "a" }, { label: "B", value: "b" }], poll);
    r.advance(25_000);                                    // the platform confirms the send after the deadline
    r.ctl.bind(p.id, "msg-1");
    await flush();
    const set = r.store.get(p.id)!;
    expect(set.closedAt).not.toBeNull();                  // closed at once, not "whenever something sweeps"
    expect(r.admitted.map(a => a.key)).toEqual([`poll:${p.id}`]);
    expect(r.admitted[0].text).toContain("[poll results]");
    const bound = r.infos.find(([, m]) => m === "Reply buttons bound");
    expect(bound?.[0]).toMatchObject({ set: p.id, bindDelayMs: 25_000, poll: true });
  });

  it("plain buttons whose expiry passed before the bind are settled as expired at once", async () => {
    const r = rig();
    const p = r.ctl.prepare(where, [{ label: "Yes", value: "yes" }]);
    const set0 = r.store.get(p.id)!;
    r.advance(set0.expiresAt - r.now() + 1_000);          // bound after the plain set's expiry
    r.ctl.bind(p.id, "msg-2");
    await flush();
    expect(r.store.get(p.id)!.settledAt).not.toBeNull();
    expect(r.adapter.settleReplyButtons).toHaveBeenCalledTimes(1);
    expect(r.adapter.settleReplyButtons.mock.calls[0][4]).toEqual({ expired: true });
  });

  it("an on-time bind still just arms the one timer (no sweep, nothing settled), and logs its delay", async () => {
    const r = rig();
    const poll: PollConfig = { seconds: 20, multi: false, reveal: "close", showVoters: false, question: "Q?" };
    const p = r.ctl.prepare(where, [{ label: "A", value: "a" }, { label: "B", value: "b" }], poll);
    r.advance(800);
    r.ctl.bind(p.id, "msg-3");
    await flush();
    expect(r.store.get(p.id)!.closedAt).toBeNull();
    expect(r.admitted).toEqual([]);
    expect(r.timers.some(t => t.ms >= 19_000 && t.ms <= 19_200)).toBe(true);   // the sweep timer for the deadline
    expect(r.infos.find(([, m]) => m === "Reply buttons bound")?.[0]).toMatchObject({ bindDelayMs: 800 });
  });
});

it("explains an authorized pre-link press without accepting it or naming an answer", async () => {
  const r = rig();
  const p = r.ctl.prepare(where, [{ label: "Yes", value: "yes" }]);
  const ack = vi.fn();
  const click = { callbackData: p.callbacks[0]!.id, chatId: "guild", threadId: "room", messageId: "m1", userId: "alice", ack };
  await r.ctl.handleCallback({ ...click, threadId: "other-room" }, "dc");
  expect(ack).toHaveBeenLastCalledWith("Use the card where it was posted.");
  await r.ctl.handleCallback({ ...click, chatId: "other-chat" }, "dc");
  expect(ack).toHaveBeenLastCalledWith("Use the card where it was posted.");
  await r.ctl.handleCallback({ ...click, userId: "outsider" }, "dc");
  expect(ack).toHaveBeenLastCalledWith("Only people who can message this agent here can answer.");
  await r.ctl.handleCallback(click, "dc");
  expect(ack).toHaveBeenLastCalledWith("This card is still being posted. Try again in a moment.");
  expect(r.deliver).not.toHaveBeenCalled();
  expect(r.store.get(p.id)?.consumedAt).toBeNull();
  r.ctl.bind(p.id, "m1");
  await r.ctl.handleCallback({ ...click, callbackData: `rb:closed:${p.id}` }, "dc");
  expect(ack).toHaveBeenLastCalledWith("This card can’t be used here.");
  expect(r.deliver).not.toHaveBeenCalled();
  await r.ctl.handleCallback(click, "dc");
  expect(r.deliver).toHaveBeenCalledTimes(1);
  for (const callbackData of [click.callbackData, `rb:closed:${p.id}`, "rb:closed"]) {
    await r.ctl.handleCallback({ ...click, callbackData }, "dc");
    expect(ack).toHaveBeenLastCalledWith("alice already answered this card.");
  }
  expect(r.deliver).toHaveBeenCalledTimes(1);
});

it("retries a failed final edit without delivering the choice again", async () => {
  const r = rig();
  const p = r.ctl.prepare(where, [{ label: "Yes", value: "yes" }]);
  r.ctl.bind(p.id, "m1");
  r.adapter.settleReplyButtons.mockRejectedValueOnce(new Error("temporary edit failure"));
  const ack = vi.fn();
  const click = { callbackData: p.callbacks[0]!.id, chatId: "guild", threadId: "room", messageId: "m1", userId: "alice", ack };
  await r.ctl.handleCallback(click, "dc");
  expect(r.store.get(p.id)).toMatchObject({ settledAt: null, deliveredAt: r.now(), closedAt: r.now() });
  expect(r.ctl.viewOf(p.id)).toMatchObject({ state: "chosen", by: "alice" });
  await r.ctl.handleCallback(click, "dc");
  expect(ack).toHaveBeenLastCalledWith("alice already answered this card.");
  expect(r.deliver).toHaveBeenCalledTimes(1);
  await r.ctl.sweep();
  expect(r.adapter.settleReplyButtons).toHaveBeenCalledTimes(1);
  r.advance(30_000);
  r.timers.find(t => t.ms === 30_000)!.fn();
  await flush();
  expect(r.adapter.settleReplyButtons).toHaveBeenCalledTimes(2);
  expect(r.store.get(p.id)?.settledAt).toBe(r.now());
});

it("retries the final poll edit without admitting its results again", async () => {
  const r = rig();
  const poll: PollConfig = { seconds: 20, multi: false, reveal: "close", showVoters: false, question: "Q?" };
  const p = r.ctl.prepare(where, [{ label: "A", value: "a" }, { label: "B", value: "b" }], poll);
  r.ctl.bind(p.id, "m1");
  r.adapter.renderPoll.mockRejectedValueOnce(new Error("temporary edit failure"));
  expect(await r.ctl.closeEarly(where.instance, p.id)).toEqual({ ok: true, voted: 0 });
  expect(r.store.get(p.id)).toMatchObject({ settledAt: null, resultsAt: r.now(), closedAt: r.now() });
  r.advance(30_000);
  r.timers.find(t => t.ms === 30_000)!.fn();
  await flush();
  expect(r.adapter.renderPoll).toHaveBeenCalledTimes(2);
  expect(r.admitted).toHaveLength(1);
  expect(r.store.get(p.id)?.settledAt).toBe(r.now());
});

it("an expired reply remains closed across controller restart even if the wall clock moves back", async () => {
  const r = rig();
  const p = r.ctl.prepare(where, [{ label: "Yes", value: "yes" }]);
  r.ctl.bind(p.id, "m1");
  const due = r.store.get(p.id)!.expiresAt;
  r.advance(due - r.now());
  r.adapter.settleReplyButtons.mockRejectedValueOnce(new Error("temporary edit failure"));
  await r.ctl.sweep();
  expect(r.store.get(p.id)).toMatchObject({ closedAt: due, settledAt: null });
  r.advance(-1_000);
  r.restart();
  expect(r.store.consume(p.id, 0, "alice", r.now())).toMatchObject({ ok: false, reason: "expired" });
  await r.ctl.sweep();
  expect(r.adapter.settleReplyButtons).toHaveBeenCalledTimes(2);
  expect(r.store.get(p.id)).toMatchObject({ closedAt: due, settledAt: r.now() });
});

it("retires a Telegram reply edit when the provider confirms the message is gone", async () => {
  const r = rig();
  const p = r.ctl.prepare({ ...where, adapterId: "tg" }, [{ label: "Yes", value: "yes" }]);
  r.ctl.bind(p.id, "m1");
  r.adapter.settleReplyButtons.mockRejectedValueOnce(new GrammyError("edit refused",
    { ok: false, error_code: 400, description: "Bad Request: message to edit not found" }, "editMessageReplyMarkup", {}));
  r.advance(r.store.get(p.id)!.expiresAt - r.now());
  await r.ctl.sweep();
  expect(r.store.get(p.id)?.settledAt).toBe(r.now());
  expect(r.timers).toEqual([]);
  await r.ctl.sweep();
  expect(r.adapter.settleReplyButtons).toHaveBeenCalledTimes(1);
});

it("retires a Discord poll edit when the provider confirms the message is gone", async () => {
  const r = rig();
  const poll: PollConfig = { seconds: 20, multi: false, reveal: "close", showVoters: true, question: "Q?" };
  const p = r.ctl.prepare(where, [{ label: "A", value: "a" }, { label: "B", value: "b" }], poll);
  r.ctl.bind(p.id, "m1");
  r.adapter.renderPoll.mockRejectedValueOnce(new DiscordAPIError({ code: 10008, message: "Unknown Message" },
    10008, 404, "GET", "/fixture", { body: {} }));
  expect(await r.ctl.closeEarly(where.instance, p.id)).toEqual({ ok: true, voted: 0 });
  expect(r.store.get(p.id)?.settledAt).toBe(r.now());
  expect(r.timers).toEqual([]);
  await r.ctl.sweep();
  expect(r.adapter.renderPoll).toHaveBeenCalledTimes(1);
  expect(r.admitted).toHaveLength(1);
});

it.each([true, false])("retries a missing adapter only if the connection is still configured (%s)", async configured => {
  const r = rig();
  const p = r.ctl.prepare(where, [{ label: "Yes", value: "yes" }]);
  r.ctl.bind(p.id, "m1");
  r.adapterFor.mockReturnValueOnce(undefined);
  r.adapterConfigured.mockReturnValue(configured);
  r.advance(r.store.get(p.id)!.expiresAt - r.now());
  await r.ctl.sweep();
  if (configured) {
    expect(r.store.get(p.id)?.settledAt).toBeNull();
    r.advance(30_000);
    r.timers.find(t => t.ms === 30_000)!.fn();
    await flush();
    expect(r.adapter.settleReplyButtons).toHaveBeenCalledTimes(1);
  } else {
    expect(r.timers).toEqual([]);
    await r.ctl.sweep();
    expect(r.adapter.settleReplyButtons).not.toHaveBeenCalled();
  }
  expect(r.store.get(p.id)?.settledAt).toBe(r.now());
});
