/** Real HTTP and WebSocket over loopback behind a stubbed fixed-link provider. */
import * as codec from "../src/connect/assistant-messages.js";
import { randomUUID } from "node:crypto";
import { decodeMessage, encodeMessage, MESSAGE_PROTOCOL, type AssistantMailbox, type AssistantDelivery } from "../src/connect/assistant-messages.js";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { MuseDoorTokens } from "../src/muse-door-tokens.js";
import { MuseDoorStream, ASSISTANT_PROTOCOL } from "../src/muse-door-stream.js";
import { createPublicWebGateway } from "../src/public-web-gateway.js";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const close of cleanups.splice(0).reverse()) close(); vi.useRealTimers(); });
const path = "/mcp/fleet/events";
interface Ticket { ticket: string; epoch: string; after: number }
type StreamHost = ConstructorParameters<typeof MuseDoorStream>[0];
async function fixture(mailbox?: AssistantMailbox, enableMailbox = false, dispatch?: StreamHost["dispatch"], tools?: StreamHost["tools"]) {
  const home = mkdtempSync(join(tmpdir(), "assistant-ws-"));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const tokens = new MuseDoorTokens(home);
  const { secret, record } = tokens.create("fixture", "person:test:1", "Fixture");
  const owned = new Set(["A", "B"]);
  const state = { current: true, open: true, bound: true };
  const lines: string[] = [];
  const assistantLogger = { info: (line: string) => { lines.push(line); } };
  const events = () => lines.map(line => JSON.parse(line.slice("assistant-inbox ".length)));
  const stream = new MuseDoorStream({ tools, dispatch, enableMailbox, mailbox, assistantLogger, home, owned: () => owned, bindingOk: () => state.bound });
  cleanups.push(() => stream.close());
  async function link(host: string, id: string, named = true) {
    const gateway = createPublicWebGateway({ assistantLogger, hostname: named ? host : undefined, exposureId: id,
      isCurrent: () => state.current, isOpen: () => state.open,
      assistant: () => stream, dispatch: (_req, res) => { res.writeHead(418); res.end(); } });
    cleanups.push(() => gateway.close());
    gateway.setHost(host);
    const url = await gateway.listen();
    function post(agents = ["A"], bearer = secret, route = path + "/ticket", headers: Record<string, string> = {}, payload: unknown = { agents }) {
      return new Promise<{ status: number; data: Ticket; cache?: string }>((resolve, reject) => {
        const req = request(new URL(route, url), { method: "POST", headers: { host, authorization: "Bearer " + bearer, ...headers } }, res => {
          let raw = "";
          res.on("data", chunk => { raw += chunk; });
          res.on("end", () => resolve({ status: res.statusCode!, data: res.statusCode === 200 ? JSON.parse(raw) : {}, cache: res.headers["cache-control"] }));
        });
        req.on("error", reject);
        req.end(JSON.stringify(payload));
      });
    }
    async function ticket(agents = ["A"], bearer = secret) {
      const result = await post(agents, bearer);
      expect(result).toMatchObject({ status: 200, cache: "no-store" });
      return result.data;
    }
    function dial(key: string, route = path, headers: Record<string, string> = {}, autoPong = true, protocol: string = ASSISTANT_PROTOCOL) {
      const socket = new WebSocket("ws://" + url.host + route, protocol,
        { headers: { host, authorization: "Bearer " + key, ...headers }, autoPong, handshakeTimeout: 1500 });
      socket.on("error", () => {});
      cleanups.push(() => socket.terminate());
      return socket;
    }
    async function open(t: Ticket, position = t, autoPong = true) {
      const ws = dial(t.ticket, path, {}, autoPong);
      const frames: Record<string, unknown>[] = [];
      ws.on("message", data => frames.push(JSON.parse(data.toString())));
      await once(ws, "open");
      ws.send(JSON.stringify({ type: "resume", epoch: position.epoch, after: position.after }));
      await vi.waitFor(() => expect(frames.length).toBeGreaterThan(0));
      return { ws, frames };
    }
    const messages = () => post(undefined, undefined, undefined, {}, { mode: "messages" });
    const duplex = (key: string) => dial(key, path, {}, true, MESSAGE_PROTOCOL);
    async function connect(after?: number, epoch?: string) {
      const { data, status } = await messages();
      expect(status).toBe(200);
      const ws = duplex(data.ticket);
      const frames: Record<string, unknown>[] = [];
      ws.on("message", (raw, binary) => frames.push(binary ? decodeMessage(raw as Buffer, "delivery") : JSON.parse(raw.toString())));
      await once(ws, "open");
      ws.send(JSON.stringify({ type: "resume", epoch: epoch ?? data.epoch, after: after ?? data.after }));
      await vi.waitFor(() => expect(frames.length).toBeGreaterThan(0));
      return { ws, frames };
    }
    return { dial, post, ticket, open, messages, duplex, connect, url, host };
  }
  const fixed = await link("assistant.example.org", "one");
  const notify = (id: number, instance = "A") => stream.record({ instance, id, role: "agent", text: "private reply",
    boot: "123456789abc", sender: "private sender", ts: "now" });
  return { ...fixed, home, lines, events, link, notify, state, tokens, record, secret, stream, owned };
}

async function refused(ws: WebSocket) {
  await expect(once(ws, "open")).rejects.toBeDefined();
}
async function closed(ws: WebSocket) {
  await vi.waitFor(() => expect(ws.readyState).toBe(WebSocket.CLOSED));
}

describe("fixed-link assistant inbox", () => {
  it("logs committed, delivered and cumulatively acknowledged notices without private input", async () => {
    const f = await fixture();
    await f.post(["A"], "e".repeat(64));
    await f.post([f.secret]);
    const t = await f.ticket(["A", "B"]);
    f.notify(1);
    f.notify(1);
    f.notify(2, "B");
    const { ws, frames } = await f.open(t);
    await vi.waitFor(() => expect(frames).toHaveLength(3));
    for (let i = 0; i < 2; i++) ws.send(JSON.stringify({ type: "ack", epoch: t.epoch, through: 2 }));
    await vi.waitFor(() => expect(f.events().filter(e => e.event === "acked")).toHaveLength(2));
    f.tokens.revoke(f.record.id);
    f.stream.revoke(f.record.id);
    await closed(ws);
    await vi.waitFor(() => expect(f.events()).toContainEqual(expect.objectContaining({ event: "disconnect", reason: "revoked" })));
    const events = f.events();
    expect(events).toContainEqual({ event: "ticket", outcome: "refused", reason: "auth" });
    expect(events).toContainEqual({ event: "ticket", outcome: "refused", reason: "selection" });
    expect(events).toContainEqual(expect.objectContaining({ event: "ticket", outcome: "granted" }));
    expect(events).toContainEqual(expect.objectContaining({ event: "connect", reason: "authorized" }));
    expect(events).toContainEqual(expect.objectContaining({ event: "replay", after: 0 }));
    const notices = (kind: string) => events.filter(e => e.event === kind)
      .map(({ agent, epoch, seq }) => ({ agent, epoch, seq }));
    const queued = notices("queued");
    expect(queued.map(e => e.seq)).toEqual([1, 2]);
    expect(queued[0].agent).not.toBe(queued[1].agent);
    for (const e of queued) {
      expect(e.agent).toMatch(/^[0-9a-f]{12}$/);
      expect(e.epoch).toMatch(/^[0-9a-f]{12}$/);
    }
    expect(notices("sent")).toEqual(queued);
    expect(notices("acked")).toEqual(queued);
    for (const line of f.lines) {
      expect(line).toMatch(/^assistant-inbox [^\r\n]+$/);
      for (const value of [f.secret, "e".repeat(64), t.ticket, t.epoch, f.record.id, "person:test:1", "private reply", "private sender"])
        expect(line).not.toContain(value);
    }
  });

  it.each([
    ["Cookie", "test=1"],
    ["Origin", "https://assistant.example.org"],
  ])("refuses a ticket POST with %s before issuance even with a valid bearer", async (header, value) => {
    const f = await fixture();
    const issue = vi.spyOn(f.stream, "ticket");
    const denied = await f.post(["A"], f.secret, path + "/ticket", { [header]: value });
    expect(denied.status).toBe(403);
    expect(f.events()).toContainEqual({ event: "ticket", outcome: "refused", reason: "headers" });
    expect(issue).not.toHaveBeenCalled();
    // The identical request without the browser header reaches the issuer.
    await f.ticket(["A"], f.secret);
    expect(issue).toHaveBeenCalledTimes(1);
  });

  it("refuses temporary links, other exposures, alternate paths, browser credentials and raw owner tokens", async () => {
    const f = await fixture();
    const quick = await f.link("quick.trycloudflare.com", "one", false);
    const alias = await f.link("temporary.trycloudflare.com", "one");
    expect((await alias.post()).status).toBe(404);
    const other = await f.link("other.example.org", "two");
    const t = await f.ticket();
    expect((await quick.post()).status).toBe(404);
    expect((await f.post(["B"], "wrong")).status).toBe(401);
    expect((await f.post(["foreign"])).status).toBe(400);
    expect((await f.post(["A"], f.secret, path + "/ticket?x")).status).toBe(404);
    await refused(quick.dial(t.ticket));
    await refused(alias.dial(t.ticket));
    await refused(f.dial(f.secret));
    for (const route of ["/", path + "/", path + "?x", "/mcp/fleet/%65vents"]) await refused(f.dial(t.ticket, route));
    for (const headers of [{ host: "invalid.example.org" }, { origin: "https://assistant.example.org" }, { cookie: "test=1" }] as Record<string, string>[])
      await refused(f.dial(t.ticket, path, headers));
    await f.open(t);
    const cross = await f.ticket();
    await refused(other.dial(cross.ticket));
    await refused(f.dial(cross.ticket));
    f.state.open = false;
    expect((await f.post()).status).toBe(503);
    await refused(f.dial((await other.post()).data.ticket ?? "none"));
  });

  it("consumes a ticket once, delivers only selected hints and replays a missed reply", async () => {
    const f = await fixture();
    const t = await f.ticket();
    const { ws, frames } = await f.open(t);
    await refused(f.dial(t.ticket));
    expect(frames).toEqual([{ type: "ready", epoch: t.epoch, high: 0, oldest: 1 }]);
    f.notify(1, "B");
    f.notify(2);
    await vi.waitFor(() => expect(frames[1]).toEqual({ type: "event", epoch: t.epoch, kind: "reply", agent: "A", seq: 1 }));
    ws.send(JSON.stringify({ type: "ack", epoch: t.epoch, through: 1 }));
    ws.close();
    await closed(ws);
    f.notify(3);
    const resumed = await f.open(await f.ticket(), { ...t, after: 1 });
    await vi.waitFor(() => expect(resumed.frames.slice(1)).toEqual([{ type: "event", epoch: t.epoch, kind: "reply", agent: "A", seq: 2 }]));
    const changed = await f.ticket(["B"]);
    await closed(resumed.ws);
    const gap = await f.open(changed, t);
    expect(gap.frames).toEqual([{ type: "gap", epoch: changed.epoch, oldest: 1, high: 0 }]);
    await closed(gap.ws);
    expect(f.events()).toContainEqual(expect.objectContaining({ event: "gap", oldest: 1, high: 0 }));
  });

  it.each(["revoke", "binding", "agent", "link"])("drops live and pending access on loss of %s", async mode => {
    const f = await fixture();
    const { ws, frames } = await f.open(await f.ticket());
    const pending = await f.ticket();
    if (mode === "revoke") { f.tokens.revoke(f.record.id); f.stream.revoke(f.record.id); }
    if (mode === "binding") f.state.bound = false;
    if (mode === "agent") { f.owned.delete("A"); f.stream.removed("A"); }
    if (mode === "link") f.state.current = false;
    if (mode === "binding" || mode === "link") f.notify(1);
    await closed(ws);
    await refused(f.dial(pending.ticket));
    expect(frames).toHaveLength(1);
  });

  it("rejects an expired ticket, a silent handshake and a missed pong but keeps a responsive peer", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    const f = await fixture();
    const stale = await f.ticket();
    vi.advanceTimersByTime(60_000);
    await refused(f.dial(stale.ticket));
    const silent = f.dial((await f.ticket()).ticket);
    await once(silent, "open");
    vi.advanceTimersByTime(5000);
    await closed(silent);
    const live = await f.open(await f.ticket());
    const lost = await f.open(await f.ticket(), undefined, false);
    const ping = once(live.ws, "ping");
    vi.advanceTimersByTime(21_000);
    await ping;
    // A round trip on the same connection fences the automatic pong.
    const pong = once(live.ws, "pong");
    live.ws.ping();
    await pong;
    vi.advanceTimersByTime(11_000);
    await closed(lost.ws);
    expect(live.ws.readyState).toBe(WebSocket.OPEN);
  });

  it("caps the Fleet at eight and isolates tokens on the same gateway", async () => {
    const f = await fixture();
    const peers: Awaited<ReturnType<typeof f.open>>[] = [];
    for (let i = 0; i < 8; i++) {
      const { secret } = f.tokens.create("fixture-" + i, "person:test:1", "Fixture");
      peers.push(await f.open(await f.ticket(["B"], secret)));
    }
    await refused(f.dial((await f.ticket()).ticket));
    f.notify(1);
    f.notify(2, "B");
    await vi.waitFor(() => {
      for (const peer of peers) expect(peer.frames.slice(1)).toEqual([expect.objectContaining({ agent: "B", seq: 1 })]);
    });
  });

  it("rechecks persisted revocation before the next delivery even without a Settings callback", async () => {
    const f = await fixture();
    const { ws, frames } = await f.open(await f.ticket());
    f.tokens.revoke(f.record.id);
    f.notify(1);
    await closed(ws);
    expect(frames).toHaveLength(1);
  });

  it("bounds tickets, connections and frames and rejects a future ack", async () => {
    const f = await fixture();
    const tickets = await Promise.all(Array.from({ length: 4 }, () => f.ticket()));
    expect((await f.post()).status).toBe(429);
    const a = await f.open(tickets[0]!);
    const b = await f.open(tickets[1]!);
    await refused(f.dial(tickets[2]!.ticket));
    a.ws.send(JSON.stringify({ type: "ack", epoch: tickets[0]!.epoch, through: 1 }));
    b.ws.send("a".repeat(8193));
    await Promise.all([closed(a.ws), closed(b.ws)]);
  });

  it("caps delivery at ten per second and 32 outstanding until a contiguous ack", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    const f = await fixture();
    const t = await f.ticket();
    const { ws, frames } = await f.open(t);
    for (let i = 1; i <= 35; i++) f.notify(i);
    const fence = async () => { const pong = once(ws, "pong"); ws.ping(); await pong; };
    await fence();
    expect(frames).toHaveLength(11);
    vi.advanceTimersByTime(4000);
    await fence();
    expect(frames).toHaveLength(33);
    ws.send(JSON.stringify({ type: "ack", epoch: t.epoch, through: 3 }));
    await fence();
    expect(frames.slice(1).map(e => e.seq)).toEqual(Array.from({ length: 35 }, (_, i) => i + 1));
  });
});

function mailboxFixture() {
  const epoch = randomUUID();
  const items: AssistantDelivery[] = [];
  const enqueue = () => items.push({ type: "delivery", epoch, seq: items.length + 1, source: "room",
    sender: "Example", id: randomUUID(), text: "private delivery", files: [{ name: "a.bin", data: Buffer.from([0, 255]) }] });
  const receive = vi.fn<AssistantMailbox["receive"]>(async () => "accepted" as const);
  const acknowledge = vi.fn<AssistantMailbox["acknowledge"]>();
  const mailbox: AssistantMailbox = {
    position: () => ({ epoch, after: 0 }),
    next: (_, cursor) => ({ epoch, high: items.length, oldest: 1, type:
      cursor.epoch !== epoch || cursor.after > items.length ? "gap" : "page", delivery: items[cursor.after] }),
    receive, acknowledge,
  };
  return { mailbox, epoch, items, enqueue, receive, acknowledge };
}

describe("two-way assistant transport (#5422)", () => {
  const input = { type: "post", target: "room", id: randomUUID(), text: "private request",
    files: [{ name: "test.bin", data: Buffer.alloc(9000, 42) }] } as const;
  const packet = encodeMessage({ ...input, files: [...input.files] });

  it("requires a configured mailbox and consumes tickets even on a protocol mismatch", async () => {
    expect((await (await fixture()).messages()).status).toBe(400);
    const f = await fixture(mailboxFixture().mailbox);
    expect((await f.post([], f.secret, undefined, {}, { mode: "messages", agents: ["A"] })).status).toBe(400);
    const t = (await f.messages()).data;
    await refused(f.dial(t.ticket));
    await refused(f.duplex(t.ticket));
    await refused(f.duplex((await f.ticket()).ticket));
  });

  it("multiplexes sends and one outstanding delivery, alongside unmodified notices", async () => {
    const m = mailboxFixture();
    const f = await fixture(m.mailbox);
    const notices = await f.open(await f.ticket());
    const { ws, frames } = await f.connect();
    expect(frames[0]).toMatchObject({ type: "ready", high: 0 });
    f.notify(1);
    m.enqueue();
    m.enqueue();
    f.stream.messagesChanged();
    ws.send(packet);
    await vi.waitFor(() => expect(frames).toHaveLength(3));
    expect(frames[1]).toEqual(m.items[0]);
    expect(frames[2]).toEqual({ type: "result", id: input.id, outcome: "accepted" });
    expect(m.receive).toHaveBeenCalledExactlyOnceWith(f.record.id, input, expect.any(Function));
    await vi.waitFor(() => expect(notices.frames).toHaveLength(2));
    ws.send(JSON.stringify({ type: "ack", epoch: m.epoch, through: 1 }));
    await vi.waitFor(() => expect(frames[3]).toEqual(m.items[1]));
    expect(m.acknowledge).toHaveBeenCalledExactlyOnceWith(f.record.id, { epoch: m.epoch, after: 1 });
    expect(f.lines.join(" ")).not.toMatch(/private delivery|private request|test\.bin/);
    ws.close();
    await closed(ws);
    const replay = await f.connect(1);
    await vi.waitFor(() => expect(replay.frames[1]).toEqual(m.items[1]));
    replay.ws.send(JSON.stringify({ type: "ack", epoch: m.epoch, through: 3 }));
    await closed(replay.ws);
    expect(m.acknowledge).toHaveBeenCalledTimes(1);
  });

  it("reports a gap, never leaking a delivery for an old epoch", async () => {
    const m = mailboxFixture();
    m.enqueue();
    const f = await fixture(m.mailbox);
    const { frames, ws } = await f.connect(0, randomUUID());
    await closed(ws);
    expect(frames).toEqual([{ type: "gap", epoch: m.epoch, oldest: 1, high: 1 }]);
  });

  it("invalidates an in-flight request and unused ticket immediately on revocation", async () => {
    const m = mailboxFixture();
    const f = await fixture(m.mailbox);
    let finish!: () => void;
    m.receive.mockImplementation(() => new Promise(resolve => { finish = () => resolve("accepted"); }));
    const { ws, frames } = await f.connect();
    const t = (await f.messages()).data;
    ws.send(packet);
    await vi.waitFor(() => expect(m.receive).toHaveBeenCalledOnce());
    const current = m.receive.mock.calls[0][2];
    expect(current()).toBe(true);
    f.tokens.revoke(f.record.id);
    f.stream.revoke(f.record.id);
    expect(current()).toBe(false);
    finish();
    await closed(ws);
    expect(frames).toHaveLength(1);
    await refused(f.duplex(t.ticket));
  });

  it("refuses a small binary request on a resumed notice socket before decoding", async () => {
    const f = await fixture(mailboxFixture().mailbox);
    const { ws } = await f.open(await f.ticket());
    const decode = vi.spyOn(codec, "decodeMessage");
    try {
      ws.send(encodeMessage({ ...input, files: [] }));
      await closed(ws);
      expect(decode).not.toHaveBeenCalled();
    } finally { decode.mockRestore(); }
  });

  it("rechecks authority before returning a result without an explicit revoke callback", async () => {
    const m = mailboxFixture();
    const f = await fixture(m.mailbox);
    m.receive.mockImplementation(async () => {
      f.state.bound = false;
      return "accepted";
    });
    const { ws, frames } = await f.connect();
    ws.send(packet);
    await closed(ws);
    expect(m.receive).toHaveBeenCalledOnce();
    expect(frames.map(frame => frame.type)).toEqual(["ready"]);
  });

  it.each(["tool", "binary post"])("rejects a tool frame during a pending %s as a protocol error", async first => {
    const m = mailboxFixture(), tools = toolHost();
    m.receive.mockImplementation(() => new Promise(() => {}));
    tools.museDoorService.mockImplementation(() => new Promise(() => {}));
    const f = await fixture(m.mailbox, false, undefined, tools);
    const { ws, frames } = await f.connect();
    ws.send(first === "tool" ? JSON.stringify(listTools()) : packet);
    await vi.waitFor(() => expect(first === "tool" ? tools.museDoorService : m.receive).toHaveBeenCalledOnce());
    ws.send(JSON.stringify(listTools()));
    await closed(ws);
    await vi.waitFor(() => expect(f.events()).toContainEqual(expect.objectContaining({ event: "disconnect", reason: "protocol" })));
    expect(tools.museDoorService).toHaveBeenCalledTimes(first === "tool" ? 1 : 0);
    expect(frames).toHaveLength(1);
  });

  it("refuses a second request until the first outcome is known", async () => {
    const m = mailboxFixture();
    m.receive.mockImplementation(() => new Promise(() => {}));
    const f = await fixture(m.mailbox);
    const { ws } = await f.connect();
    ws.send(packet);
    ws.send(packet);
    await closed(ws);
    expect(m.receive).toHaveBeenCalledOnce();
    expect(m.receive.mock.calls[0][2]()).toBe(false);
  });

  it("rejects binary before resume, oversized controls, reversed deliveries and binary notices", async () => {
    const m = mailboxFixture();
    const f = await fixture(m.mailbox);
    const early = f.duplex((await f.messages()).data.ticket);
    await once(early, "open");
    early.send(packet);
    await closed(early);
    const a = await f.connect();
    a.ws.send(JSON.stringify({ type: "ack", epoch: m.epoch, through: 0 }).padEnd(8193));
    await closed(a.ws);
    const b = await f.connect();
    m.enqueue();
    b.ws.send(encodeMessage(m.items[0]));
    await closed(b.ws);
    const legacy = await f.open(await f.ticket());
    legacy.ws.send(packet);
    await closed(legacy.ws);
    expect(m.receive).not.toHaveBeenCalled();
  });
});

describe("explicit deliveries to the assistant daemon (#5422)", () => {
  it("runs both tool sources through a real gateway, commits before ACK and reopens the private queue", async () => {
    const { AssistantQueue, listen } = await import("../src/connect/assistant-daemon.js");
    const { outboundHandlers } = await import("../src/outbound-handlers.js");
    const { FleetManager } = await import("../src/fleet-manager.js");
    const f = await fixture(undefined, true);
    const origin = "https://" + f.host;
    const directory = mkdtempSync(join(f.home, "daemon-"));
    const abort = new AbortController();
    cleanups.push(() => abort.abort());
    const signals: Record<string, unknown>[] = [];
    const run = listen(origin, directory, f.secret, {
      signal: abort.signal, notify: event => signals.push(event),
      request: async (url, opts) => {
        expect(url).toBe(origin + path + "/ticket");
        expect(opts?.headers).toMatchObject({ authorization: "Bearer " + f.secret });
        const result = await f.post([], f.secret, undefined, {}, JSON.parse(String(opts?.body)));
        return Response.json(result.data, { status: result.status });
      },
      dial: (url, opts) => {
        expect(url).toBe("wss://" + f.host + path);
        const key = String(opts.headers?.authorization).slice(7);
        return f.duplex(key);
      },
    });
    await vi.waitFor(() => expect(signals[0]?.type).toBe("ready"));
    const ctx = {
      fleetConfig: { instances: { A: {} } },
      classicRoomFor: (name: string) => name === "room" ? { name } : null,
      classicContactRestricted: () => false,
      decisionProjectRootFor: () => f.home,
      getAssistantStream: () => f.stream,
      sendToAssistant: FleetManager.prototype.sendToAssistant,
    };
    const invoke = async (instanceName: string, operationId: string, args: Record<string, unknown>) => {
      const result = vi.fn();
      await outboundHandlers.get("send_to_assistant")!(ctx as never, args, result,
        { instanceName, operationId, requestId: 1, fleetRequestId: undefined, senderSessionName: undefined });
      return result.mock.calls[0][0];
    };
    const a = randomUUID(), b = randomUUID();
    writeFileSync(join(f.home, "note.txt"), "private file");
    const input = { text: "private message", files: ["note.txt"] };
    expect(await invoke("A", a, { ...input, sender: "room" })).toEqual({ status: "invalid" });
    expect(await invoke("A", a, input)).toMatchObject({ status: "queued", seq: 1 });
    expect(await invoke("A", a, input)).toMatchObject({ duplicate: true, seq: 1 });
    expect(await invoke("A", a, { text: "changed" })).toEqual({ status: "refused" });
    expect(await invoke("room", b, { text: "private room" })).toMatchObject({ status: "queued", seq: 2 });
    await vi.waitFor(() => expect(f.events().filter(e => e.event === "acked")).toHaveLength(2));
    expect(signals.slice(1)).toEqual([{ type: "pending", id: a }, { type: "pending", id: b }]);
    expect(JSON.stringify([signals, f.lines])).not.toMatch(/private message|private file|note\.txt|private room/);
    abort.abort();
    await run;
    const q = new AssistantQueue(directory, origin);
    try {
      expect(q.position()?.after).toBe(2);
      expect(q.pending()).toEqual([a,b]);
      expect(q.read(a)).toMatchObject({ sender: "A", source: "agent", text: input.text });
      expect(q.read(a)?.files[0].data.toString()).toBe("private file");
      expect(q.read(b)).toMatchObject({ sender: "room", source: "room", seq: 2 });
      q.remove(a);
      expect(q.pending()).toEqual([b]);
    } finally { q.close(); }
    expect((await f.messages()).data.after).toBe(2);
  }, 30000);

  it("sends through the same daemon socket, records outcomes and deduplicates without exposing bytes", async () => {
    const { listen } = await import("../src/connect/assistant-daemon.js");
    const { deliverAssistantRequest } = await import("../src/connect/assistant-post.js");
    const { WebFileLedger } = await import("../src/web-upload.js");
    const emitSseEvent = vi.fn();
    const host = { dataDir: "", fleetConfig: { instances: { A: {} } }, webFiles: new WebFileLedger(), emitSseEvent };
    const f = await fixture(undefined, true, (...args) => deliverAssistantRequest(host as never, ...args));
    host.dataDir = f.home;
    const origin = "https://" + f.host;
    const directory = mkdtempSync(join(f.home, "daemon-"));
    const abort = new AbortController();
    cleanups.push(() => abort.abort());
    const signals: Record<string, unknown>[] = [];
    let send!: import("../src/connect/assistant-daemon.js").SendRequest;
    const run = listen(origin, directory, f.secret, {
      signal: abort.signal, onReady: fn => { send = fn; }, notify: event => signals.push(event),
      request: async (url, opts) => {
        expect(url).toBe(origin + path + "/ticket");
        expect(opts?.headers).toMatchObject({ authorization: "Bearer " + f.secret });
        const result = await f.post([], f.secret, undefined, {}, JSON.parse(String(opts?.body)));
        return Response.json(result.data, { status: result.status });
      },
      dial: (url, opts) => {
        expect(url).toBe("wss://" + f.host + path);
        const key = String(opts.headers?.authorization).slice(7);
        return f.duplex(key);
      },
    });
    await vi.waitFor(() => expect(signals[0]?.type).toBe("ready"));
    const input = { type: "post" as const, target: "web:A", id: randomUUID(), text: "private text",
      files: [{ name: "private.txt", data: Buffer.from("private bytes") }] };
    expect(await send(input)).toBe("accepted");
    expect(await send(input)).toBe("accepted");
    expect(await send({ ...input, text: "changed" })).toBe("refused");
    expect(await send({ ...input, id: randomUUID(), target: "web:unknown" })).toBe("refused");
    expect(emitSseEvent).toHaveBeenCalledExactlyOnceWith("message", expect.objectContaining({
      instance: "A", text: input.text, attachments: [expect.objectContaining({ name: "private.txt", size: 13 })],
    }));
    expect(f.events()).toContainEqual(expect.objectContaining({ event: "request", bytes: 13, outcome: "accepted" }));
    expect(JSON.stringify(f.lines)).not.toContain("private");
    abort.abort();
    await run;
    expect(await send(input)).toBe("refused");
  }, 30000);

  it("replays on disconnect before ACK and switches recipient only on revoke without carrying data across", async () => {
    const f = await fixture(undefined, true);
    const a = await f.connect();
    const other = f.tokens.create("second", "person:test:1", "Fixture");
    const next = () => f.post([], other.secret, undefined, {}, { mode: "messages" });
    expect((await next()).status).toBe(409);
    expect((await f.post(["A"], other.secret)).status).toBe(200);
    f.stream.enqueue({ source: "agent", sender: "A", id: randomUUID(), text: "only A" }, null, [], false);
    await vi.waitFor(() => expect(a.frames[1]?.type).toBe("delivery"));
    a.ws.terminate();
    await closed(a.ws);
    expect((await next()).status).toBe(409);
    const b = await f.connect();
    await vi.waitFor(() => expect(b.frames[1]).toEqual(a.frames[1]));
    f.tokens.revoke(f.record.id);
    f.stream.revoke(f.record.id);
    await closed(b.ws);
    const replacement = await next();
    expect(replacement.status).toBe(200);
    expect(replacement.data.epoch).not.toEqual(a.frames[0].epoch);
    expect(replacement.data.after).toBe(0);
  });
});

function toolHost() {
  return { museDoorDefaultAgent: () => "A", museDoorStartAgent: vi.fn(), museDoorService: vi.fn().mockResolvedValue(null) };
}
const listTools = () => ({ jsonrpc: "2.0", method: "tools/list", id: randomUUID() });

it("never dispatches a tool from a resumed notice connection", async () => {
  const tools = toolHost();
  const f = await fixture(undefined, true, undefined, tools);
  const link = await f.open(await f.ticket());
  link.ws.send(JSON.stringify(listTools()));
  await closed(link.ws);
  expect(link.frames).toHaveLength(1);
  expect(tools.museDoorService).not.toHaveBeenCalled();
});

it("never dispatches a tool before resume or beyond the MCP input limit", async () => {
  const tools = toolHost();
  const f = await fixture(undefined, true, undefined, tools);
  const early = f.duplex((await f.messages()).data.ticket);
  await once(early, "open");
  early.send(JSON.stringify(listTools()));
  await closed(early);
  const link = await f.connect();
  link.ws.send(JSON.stringify({ ...listTools(), params: "x".repeat(128 * 1024) }));
  await closed(link.ws);
  expect(tools.museDoorService).not.toHaveBeenCalled();
});

it("rechecks a changed binding after the service opens, before starting an agent", async () => {
  const tools = toolHost();
  const f = await fixture(undefined, true, undefined, tools);
  tools.museDoorService.mockImplementation(async () => { f.state.bound = false; return {}; });
  const link = await f.connect();
  link.ws.send(JSON.stringify({ ...listTools(), method: "tools/call", params: { name: "start_agent" } }));
  await closed(link.ws);
  expect(tools.museDoorService).toHaveBeenCalledOnce();
  expect(tools.museDoorStartAgent).not.toHaveBeenCalled();
  expect(link.frames).toHaveLength(1);
});

it("does not send a completed start result after the binding is lost", async () => {
  const tools = toolHost();
  const f = await fixture(undefined, true, undefined, tools);
  tools.museDoorService.mockResolvedValue({});
  tools.museDoorStartAgent.mockImplementation(async () => {
    f.state.bound = false;
    return { name: "private" };
  });
  const link = await f.connect();
  link.ws.send(JSON.stringify({ ...listTools(), method: "tools/call", params: { name: "start_agent" } }));
  await closed(link.ws);
  expect(tools.museDoorStartAgent).toHaveBeenCalledOnce();
  expect(link.frames).toHaveLength(1);
});
