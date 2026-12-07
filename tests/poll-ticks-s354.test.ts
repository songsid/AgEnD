/**
 * S-354 (S-344 F5): /ui/poll used to carry every kept row's ticks (deliveries, ended buttons, reactions) on every 5 s poll,
 * outside the M-2260 catch-up budget — about 250 KB per answer with ten busy agents. A poll now hands out a tick cursor;
 * the next one carries only the ticks that moved since, and any tick list stays within the budget.
 */
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import { handleWebRequest, type WebApiContext } from "../src/web-api.js";
import { CATCH_UP_MAX, WebChatHistory, tickWindow } from "../src/web-chat-history.js";
import { guestPollBody } from "../src/web-guest-access.js";
// @ts-expect-error — a shipped ESM module with no types (the app's own file), as public-web-platform-1367 imports it
import { createStream } from "../src/ui/shared/app-stream.js";

const TOKEN = "c".repeat(48);
function call(url: string, ctx: WebApiContext) {
  const res = Object.assign(new EventEmitter(), { status: 0, body: "", headers: {} as Record<string, unknown>,
    writeHead(status: number) { res.status = status; return res; }, setHeader() {}, write() { return true; }, end(chunk?: unknown) { if (chunk) res.body += String(chunk); return res; } });
  const req = Object.assign(new EventEmitter(), { method: "GET", url, headers: { "x-agend-token": TOKEN } });
  expect(handleWebRequest(req as unknown as IncomingMessage, res as unknown as ServerResponse, new URL(url, "http://localhost"), ctx)).toBe(true);
  return JSON.parse(res.body);
}
const ctxWith = (history: WebChatHistory) => ({
  webToken: TOKEN, dataDir: "/tmp", sseClients: new Set(), fleetConfig: { instances: {} },
  getUiStatus: () => ({ instances: [], uptime: 1 }), emitSseEvent: () => {}, logger: { info() {}, debug() {}, error() {} },
  webChatHistory: history,
}) as unknown as WebApiContext;
const ts = () => new Date().toISOString();
const BUTTONS = "d".repeat(32);

/** `n` web messages each on `agents` agents, every one delivered, and one reply with buttons. */
function busy(agents: number, n: number) {
  const h = new WebChatHistory({ boot: "bb" });
  for (let a = 0; a < agents; a++) for (let i = 0; i < n; i++) {
    const instance = `agent-${a}`, messageId = `web-${a}-${i}`;
    h.record({ instance, sender: "Han", role: "user", text: `hi ${i}`, ts: ts(), messageId });
    h.setDelivery(instance, messageId, "delivered");
  }
  h.record({ instance: "agent-0", sender: "a", role: "agent", text: "pick", ts: ts(), messageId: "reply-1", buttons: { id: BUTTONS, labels: ["A", "B"], state: "open" } });
  return h;
}

describe("S-354: a poll carries only the ticks that moved since its tick cursor", () => {
  it("the first poll carries every tick; the next, with the cursor it was handed, carries only what moved", () => {
    const h = busy(3, 20), ctx = ctxWith(h);
    const first = call("/ui/poll?after=", ctx);
    expect(first.deliveries).toHaveLength(60);
    expect(first.tickCursor).toMatch(/^bb-\d+$/);
    // Nothing moved: no ticks at all, and the same cursor back.
    const quiet = call(`/ui/poll?after=${first.cursor}&ticks=${first.tickCursor}`, ctx);
    expect([quiet.deliveries, quiet.reply_buttons, quiet.reactions, quiet.truncated]).toEqual([[], [], [], undefined]);
    expect(quiet.tickCursor).toBe(first.tickCursor);
    // One delivery, one reaction and one ended set of buttons move: exactly those three.
    h.record({ instance: "agent-1", sender: "Han", role: "user", text: "new", ts: ts(), messageId: "web-new" });
    h.setDelivery("agent-1", "web-new", "processing");
    expect(h.addReaction("agent-2", "web-2-5", "👍")?.added).toBe(true);
    h.updateButtons("agent-0", { id: BUTTONS, labels: ["A", "B"], state: "chosen", chosen: 1 });
    const moved = call(`/ui/poll?after=${quiet.cursor}&ticks=${quiet.tickCursor}`, ctx);
    // A row's ticks move together: the reacted row's delivery comes along (applying a tick twice changes nothing).
    expect(moved.deliveries.map((d: { messageId: string }) => d.messageId)).toEqual(["web-new", "web-2-5"]);
    expect(moved.reactions).toEqual([expect.objectContaining({ instance: "agent-2", reactions: ["👍"] })]);
    expect(moved.reply_buttons).toEqual([{ instance: "agent-0", buttons: expect.objectContaining({ id: BUTTONS, state: "chosen" }) }]);
    // And from the cursor that answer handed out, nothing again.
    const after = call(`/ui/poll?after=${moved.cursor}&ticks=${moved.tickCursor}`, ctx);
    expect([after.deliveries, after.reply_buttons, after.reactions]).toEqual([[], [], []]);
    // A tick that moved again is sent again (a delivery report on a row the page already has).
    h.setDelivery("agent-1", "web-new", "delivered");
    expect(call(`/ui/poll?after=${after.cursor}&ticks=${after.tickCursor}`, ctx).deliveries).toEqual([expect.objectContaining({ messageId: "web-new", delivery: "delivered" })]);
  });

  it("a Stop moves the ticks of the messages it dropped", () => {
    const h = new WebChatHistory({ boot: "bb" }), ctx = ctxWith(h);
    h.record({ instance: "w", sender: "Han", role: "user", text: "q1", ts: ts(), messageId: "m1" });
    h.record({ instance: "w", sender: "Han", role: "user", text: "q2", ts: ts(), messageId: "m2" });
    h.setDelivery("w", "m1", "queued"); h.setDelivery("w", "m2", "queued");
    const base = call("/ui/poll?after=", ctx);
    expect(h.cancelPending("w").map((m) => m.messageId)).toEqual(["m1", "m2"]);
    const stopped = call(`/ui/poll?after=${base.cursor}&ticks=${base.tickCursor}`, ctx);
    expect(stopped.deliveries.map((d: { messageId: string; delivery: string }) => `${d.messageId}:${d.delivery}`)).toEqual(["m1:cancelled", "m2:cancelled"]);
  });

  it("a tick cursor from another process, from the future or malformed gets every tick (as before)", () => {
    const h = busy(2, 5), ctx = ctxWith(h);
    const tc = call("/ui/poll?after=", ctx).tickCursor as string;
    const count = Number(tc.split("-")[1]);
    for (const ticks of ["aa-1", `bb-${count + 1}`, "nonsense", ""]) expect(call(`/ui/poll?after=&ticks=${ticks}`, ctx).deliveries).toHaveLength(10);
    expect(call(`/ui/poll?after=&ticks=bb-0`, ctx).deliveries).toHaveLength(10);         // every tick moved after 0
    expect(call(`/ui/poll?after=&ticks=${tc}`, ctx).deliveries).toHaveLength(0);
  });

  it("the budget holds: ten busy agents' ticks fit within CATCH_UP_MAX, the newest kept, and `truncated` says more moved", () => {
    const h = busy(10, 500), ctx = ctxWith(h);
    // Before: every tick on every poll — far over the budget.
    expect(JSON.stringify(h.deliveries()).length).toBeGreaterThan(CATCH_UP_MAX.bytes * 2);
    const first = call("/ui/poll?after=", ctx);
    const ticksBytes = JSON.stringify([first.deliveries, first.reply_buttons, first.reactions]).length;
    expect(ticksBytes).toBeLessThanOrEqual(CATCH_UP_MAX.bytes);
    expect(first.truncated).toBe(true);
    expect(first.deliveries.at(-1)).toMatchObject({ instance: "agent-9", messageId: "web-9-499" });
    // The steady state: a few bytes of ticks.
    h.record({ instance: "agent-3", sender: "Han", role: "user", text: "late", ts: ts(), messageId: "web-late" });
    h.setDelivery("agent-3", "web-late", "queued");
    const next = call(`/ui/poll?after=${first.cursor}&ticks=${first.tickCursor}`, ctx);
    expect([next.deliveries.length, next.truncated]).toEqual([1, undefined]);
  });

  it("tickWindow keeps the newest of each list within a share of the budget, at least one each", () => {
    const rows = (n: number, size: number) => Array.from({ length: n }, (_, i) => ({ i, pad: "x".repeat(size) }));
    expect(tickWindow({ a: rows(3, 10), b: [] })).toEqual({ ticks: { a: rows(3, 10), b: [] }, truncated: false });
    const w = tickWindow({ a: rows(100, 100), b: rows(2, 5000) }, 4000);
    expect(w.truncated).toBe(true);
    expect(w.ticks.a.at(-1)).toEqual(rows(100, 100).at(-1));
    expect(JSON.stringify(w.ticks.a).length).toBeLessThanOrEqual(2000 + w.ticks.a.length + 1);   // + the array's commas
    expect(w.ticks.b).toHaveLength(1);
  });

  it("a guest's poll: only the moved ticks it may see, and its tick cursor", () => {
    const h = new WebChatHistory({ boot: "bb" });
    h.record({ instance: "w", sender: "Guest", role: "user", text: "q", ts: ts(), messageId: "g1", from: "telegram:42" });
    h.record({ instance: "w", sender: "Han", role: "user", text: "other", ts: ts(), messageId: "o1" });
    h.setDelivery("w", "g1", "queued"); h.setDelivery("w", "o1", "queued");
    const guest = { owner: { adapterId: "telegram", userId: "42" }, current: () => true, ownRoom: () => false, history: () => h, scope: () => new Set(["w"]) } as never;
    const first = guestPollBody({ instances: [] }, new Set(["w"]), 1, guest, null, () => h.after(0)) as Record<string, any>;
    expect(first.deliveries.map((d: { messageId: string }) => d.messageId)).toEqual(["g1"]);
    expect(typeof first.tickCursor).toBe("string");
    const quiet = guestPollBody({ instances: [] }, new Set(["w"]), 2, guest, first.cursor, () => [], first.tickCursor) as Record<string, any>;
    expect(quiet.deliveries).toEqual([]);
    h.setDelivery("w", "g1", "delivered"); h.setDelivery("w", "o1", "delivered");
    const moved = guestPollBody({ instances: [] }, new Set(["w"]), 3, guest, first.cursor, () => [], first.tickCursor) as Record<string, any>;
    expect(moved.tickCursor).not.toBe(first.tickCursor);
    expect(moved.deliveries).toEqual([expect.objectContaining({ messageId: "g1", delivery: "delivered" })]);
  });

  it("the page hands back the tick cursor of the last poll it applied", async () => {
    const urls: string[] = [];
    let n = 0;
    const env = {
      fetch: async (url: string) => { urls.push(url); n++; return { ok: true, status: 200, json: async () => ({ cursor: `bb-${n}`, tickCursor: `bb-${10 * n}` }) }; },
      setInterval: () => 1, setTimeout: () => 2, clearInterval() {}, clearTimeout() {},
    };
    const stream = createStream({ mode: "full", transport: "poll", env }) as { start(): void; catchUp(): Promise<unknown>; suspend(): void };
    stream.start();
    await new Promise((r) => setTimeout(r, 0));
    expect(urls[0]).toBe("/ui/poll?after=");
    await stream.catchUp();
    expect(urls[1]).toBe("/ui/poll?after=bb-1&ticks=bb-10");
    stream.suspend();
  });
});
