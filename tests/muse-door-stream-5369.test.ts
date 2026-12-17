/** Real HTTP and WebSocket over loopback behind a stubbed fixed-link provider. */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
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
async function fixture() {
  const home = mkdtempSync(join(tmpdir(), "assistant-ws-"));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const tokens = new MuseDoorTokens(home);
  const { secret, record } = tokens.create("fixture", "person:test:1", "Fixture");
  const owned = new Set(["A", "B"]);
  const state = { current: true, open: true, bound: true };
  const lines: string[] = [];
  const assistantLogger = { info: (line: string) => { lines.push(line); } };
  const events = () => lines.map(line => JSON.parse(line.slice("assistant-inbox ".length)));
  const stream = new MuseDoorStream({ assistantLogger, home, owned: () => owned, bindingOk: () => state.bound });
  cleanups.push(() => stream.close());
  async function link(host: string, id: string, named = true) {
    const gateway = createPublicWebGateway({ assistantLogger, hostname: named ? host : undefined, exposureId: id,
      isCurrent: () => state.current, isOpen: () => state.open,
      assistant: () => stream, dispatch: (_req, res) => { res.writeHead(418); res.end(); } });
    cleanups.push(() => gateway.close());
    gateway.setHost(host);
    const url = await gateway.listen();
    function post(agents = ["A"], bearer = secret, route = path + "/ticket", headers: Record<string, string> = {}) {
      return new Promise<{ status: number; data: Ticket; cache?: string }>((resolve, reject) => {
        const req = request(new URL(route, url), { method: "POST", headers: { host, authorization: "Bearer " + bearer, ...headers } }, res => {
          let raw = "";
          res.on("data", chunk => { raw += chunk; });
          res.on("end", () => resolve({ status: res.statusCode!, data: res.statusCode === 200 ? JSON.parse(raw) : {}, cache: res.headers["cache-control"] }));
        });
        req.on("error", reject);
        req.end(JSON.stringify({ agents }));
      });
    }
    async function ticket(agents = ["A"], bearer = secret) {
      const result = await post(agents, bearer);
      expect(result).toMatchObject({ status: 200, cache: "no-store" });
      return result.data;
    }
    function dial(key: string, route = path, headers: Record<string, string> = {}, autoPong = true) {
      const socket = new WebSocket("ws://" + url.host + route, ASSISTANT_PROTOCOL,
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
    return { dial, post, ticket, open };
  }
  const fixed = await link("assistant.example.org", "one");
  const notify = (id: number, instance = "A") => stream.record({ instance, id, role: "agent", text: "private reply",
    boot: "123456789abc", sender: "private sender", ts: "now" });
  return { ...fixed, lines, events, link, notify, state, tokens, record, secret, stream, owned };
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
