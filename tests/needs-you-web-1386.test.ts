/**
 * #1386 §6: the web side of "Needs you" — the list over the existing passive channels only (SSE `needs`, /ui/poll),
 * Acknowledge as a session write (CSRF) recorded by the session's public handle, the public link's manifest entry,
 * and no new GET or passive path. Real handlers, fake request/response, no server, no fleet.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { WebSessionStore, tokenEpoch, csrfTokenFor } from "../src/web-session.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { isPublicWebRoute } from "../src/public-web-gateway.js";
import { handleWebRequest } from "../src/web-api.js";
import { isPassiveWebRead } from "../src/web-auth.js";
import { HubRoomHistoryNotice } from "../src/hub-room-history-notice.js";
import { deriveNeedsYou, HUB_ROOM_HISTORY_ITEM } from "../src/needs-you.js";

const token = "c".repeat(48), local = "http://127.0.0.1:19280", pub = "https://sample.trycloudflare.com", exposureId = "a".repeat(32);
const ITEMS = [{ id: "delivery:d1", type: "delivery", instance: "alpha", reason: "delivery_failed", detail: "", since: 1, deliveryId: "d1" }];

function request(path: string, method = "GET", headers: Record<string, string> = {}, host = "127.0.0.1:19280") {
  const req = Object.assign(new EventEmitter(), { method, url: path, headers: { host, ...headers } as Record<string, string>, destroy: vi.fn(), socket: { destroy: vi.fn() } });
  let status = 0, body = ""; const writes: string[] = [];
  const res = Object.assign(new EventEmitter(), {
    destroyed: false, headersSent: false, writableEnded: false,
    setHeader() {}, writeHead: (code: number) => { status = code; }, end: (text = "") => { body = text; },
    write: (chunk: string) => { writes.push(chunk); return true; }, destroy: vi.fn(),
  });
  return { req, res, writes, status: () => status, json: () => JSON.parse(body), body: () => body,
    feed: (value: unknown) => { req.emit("data", Buffer.from(JSON.stringify(value))); req.emit("end"); } };
}
const flush = async () => { for (let n = 0; n < 30; n++) await Promise.resolve(); };

function ctx(store: WebSessionStore, over: Record<string, unknown> = {}) {
  return {
    webToken: token, webSessions: store, logger: { info() {}, debug() {}, error() {}, warn() {} },
    sseClients: new Set(), getUiStatus: () => ({ instances: [] }), projectWebPrompts: () => [],
    needsYouItems: vi.fn(() => ITEMS),
    acknowledgeNeedsItem: vi.fn((_id: string, _p: string) => ({ status: 200, message: "Acknowledged." })),
    ...over,
  } as any;
}

describe("the list rides the existing passive channels only", () => {
  it("SSE: `needs` on connect, beside status and prompts", () => {
    const store = new WebSessionStore();
    const s = store.create({ tier: "admin", surface: "local", label: "t", tokenEpoch: tokenEpoch(token) });
    const h = request("/ui/events", "GET", { cookie: `agend_session=${s.sessionId}` });
    const c = ctx(store);
    handleWebRequest(h.req as never, h.res as never, new URL(h.req.url, local), c);
    const needs = h.writes.find(w => w.startsWith("event: needs\n"));
    expect(needs).toBeDefined();
    expect(JSON.parse(needs!.split("data: ")[1]!)).toEqual({ items: ITEMS });
    h.req.emit("close");
  });

  it("/ui/poll: a `needs` field", () => {
    const store = new WebSessionStore();
    const s = store.create({ tier: "admin", surface: "local", label: "t", tokenEpoch: tokenEpoch(token) });
    const h = request("/ui/poll?after=", "GET", { cookie: `agend_session=${s.sessionId}` });
    handleWebRequest(h.req as never, h.res as never, new URL(h.req.url, local), ctx(store));
    expect(h.json().needs).toEqual(ITEMS);
  });

  it("no new GET route for the list, and the passive allowlist is exactly what it was (#1374)", () => {
    const store = new WebSessionStore();
    const s = store.create({ tier: "admin", surface: "local", label: "t", tokenEpoch: tokenEpoch(token) });
    for (const path of ["/ui/needs/ack", "/ui/needs/list"]) {
      const h = request(path, "GET", { cookie: `agend_session=${s.sessionId}` });
      handleWebRequest(h.req as never, h.res as never, new URL(h.req.url, local), ctx(store));
      expect(h.status(), path).not.toBe(200);
    }
    // #1408 step 4: /ui/needs is a page of the app — the shell's HTML, a navigation. It never carries the list (which
    // still arrives only over SSE `needs` and /ui/poll), and it is not a passive read.
    const page = request("/ui/needs", "GET", { cookie: `agend_session=${s.sessionId}`, accept: "text/html" });
    handleWebRequest(page.req as never, page.res as never, new URL(page.req.url, local), ctx(store));
    expect(page.status()).toBe(200);
    expect(page.body()).toMatch(/<script type="module" src="\/assets\/v-[0-9a-f]{12}\/app\.js"><\/script>/)  // M-3314: under its version;
    for (const item of ITEMS) expect(page.body(), item.id).not.toContain(item.id);
    const passive = ["/ui/poll", "/ui/events", "/api/pane/x", "/api/profiles", "/api/ai-usage"];
    for (const p of passive) expect(isPassiveWebRead("GET", p), p).toBe(true);
    for (const p of ["/ui/needs", "/ui/needs/ack"]) { expect(isPassiveWebRead("GET", p), p).toBe(false); expect(isPassiveWebRead("POST", p), p).toBe(false); }
  });
});

describe("POST /ui/needs/ack", () => {
  it("a signed-in session with CSRF: acknowledged, recorded as web:<the session's public handle>", async () => {
    const store = new WebSessionStore();
    const s = store.create({ tier: "admin", surface: "local", label: "t", tokenEpoch: tokenEpoch(token) });
    const h = request("/ui/needs/ack", "POST", { cookie: `agend_session=${s.sessionId}`, origin: local, "x-agend-csrf": csrfTokenFor(s.sessionId) });
    const c = ctx(store);
    handleWebRequest(h.req as never, h.res as never, new URL(h.req.url, local), c);
    h.feed({ id: "delivery:d1" });
    await flush();
    expect(h.status()).toBe(200);
    expect(c.acknowledgeNeedsItem).toHaveBeenCalledWith("delivery:d1", `web:${s.record.handle}`);
    expect(String(c.acknowledgeNeedsItem.mock.calls[0][1])).not.toContain(s.sessionId);
  });

  it("without the CSRF value: refused, nothing acknowledged", async () => {
    const store = new WebSessionStore();
    const s = store.create({ tier: "admin", surface: "local", label: "t", tokenEpoch: tokenEpoch(token) });
    const h = request("/ui/needs/ack", "POST", { cookie: `agend_session=${s.sessionId}`, origin: local });
    const c = ctx(store);
    handleWebRequest(h.req as never, h.res as never, new URL(h.req.url, local), c);
    h.feed({ id: "delivery:d1" });
    await flush();
    expect(h.status()).toBeGreaterThanOrEqual(400);
    expect(c.acknowledgeNeedsItem).not.toHaveBeenCalled();
  });

  it("the CLI's header token: recorded as cli", async () => {
    const store = new WebSessionStore();
    const h = request("/ui/needs/ack", "POST", { "x-agend-token": token });
    const c = ctx(store);
    handleWebRequest(h.req as never, h.res as never, new URL(h.req.url, local), c);
    h.feed({ id: "delivery:d1" });
    await flush();
    expect(c.acknowledgeNeedsItem).toHaveBeenCalledWith("delivery:d1", "cli");
  });

  it("S-1554: only an administrator's session sees the Hub room history notice or puts it away; a refused press leaves it waiting", async () => {
    const dir = mkdtempSync(join(tmpdir(), "room-history-web-")), config = { hub_member: { enabled: true } };
    try {
      const notice = new HubRoomHistoryNotice(dir, () => 5); notice.settle(config, true, false);
      const store = new WebSessionStore(), session = (tier: "admin" | "read") => store.create({ tier, surface: "local", label: tier, tokenEpoch: tokenEpoch(token) }).sessionId;
      const c = ctx(store, {
        needsYouItems: () => deriveNeedsYou({ prompts: [], instances: [], deliveries: [], ownerOf: () => undefined, hubRoomHistory: notice.item(config) && { ...notice.item(config)!, detail: "" } }),
        acknowledgeNeedsItem: vi.fn(() => ({ status: notice.gotIt() ? 200 : 409, message: "" })),
      });
      const as = { admin: { cookie: `agend_session=${session("admin")}` }, read: { cookie: `agend_session=${session("read")}` }, cli: { "x-agend-token": token } };
      const sees = (headers: Record<string, string>) => { const h = request("/ui/poll?after=", "GET", headers); handleWebRequest(h.req as never, h.res as never, new URL(h.req.url, local), c); return h.json().needs.map((item: { id: string }) => item.id); };
      const press = async (headers: Record<string, string>) => {
        const id = headers.cookie?.split("=")[1], h = request("/ui/needs/ack", "POST", { ...headers, ...(id ? { origin: local, "x-agend-csrf": csrfTokenFor(id) } : {}) });
        handleWebRequest(h.req as never, h.res as never, new URL(h.req.url, local), c); h.feed({ id: HUB_ROOM_HISTORY_ITEM }); await flush(); return h.status();
      };
      for (const who of [as.read, as.cli]) { expect(sees(who)).toEqual([]); expect(await press(who)).toBe(403); expect(c.acknowledgeNeedsItem).not.toHaveBeenCalled(); expect(sees(as.admin)).toEqual([HUB_ROOM_HISTORY_ITEM]); }
      expect(await press(as.admin)).toBe(200); expect(sees(as.admin)).toEqual([]); expect(new HubRoomHistoryNotice(dir).item(config)).toBeNull();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("M-5856: hub-external-spike dismissal requires an admin web session (refuses read-only and CLI token)", async () => {
    const spikeId = "hub-external-spike:unknown_names:https://hub.example.org";
    const store = new WebSessionStore();
    const reader = store.create({ tier: "read", surface: "local", label: "r", tokenEpoch: tokenEpoch(token) });
    const rReq = request("/ui/needs/ack", "POST", { cookie: `agend_session=${reader.sessionId}`, origin: local, "x-agend-csrf": csrfTokenFor(reader.sessionId) });
    const c1 = ctx(store);
    handleWebRequest(rReq.req as never, rReq.res as never, new URL(rReq.req.url, local), c1);
    rReq.feed({ id: spikeId });
    await flush();
    expect(rReq.status()).toBe(403);
    expect(c1.acknowledgeNeedsItem).not.toHaveBeenCalled();

    const tReq = request("/ui/needs/ack", "POST", { "x-agend-token": token });
    const c2 = ctx(store);
    handleWebRequest(tReq.req as never, tReq.res as never, new URL(tReq.req.url, local), c2);
    tReq.feed({ id: spikeId });
    await flush();
    expect(tReq.status()).toBe(403);
    expect(c2.acknowledgeNeedsItem).not.toHaveBeenCalled();

    const admin = store.create({ tier: "admin", surface: "local", label: "a", tokenEpoch: tokenEpoch(token) });
    const aReq = request("/ui/needs/ack", "POST", { cookie: `agend_session=${admin.sessionId}`, origin: local, "x-agend-csrf": csrfTokenFor(admin.sessionId) });
    const c3 = ctx(store);
    handleWebRequest(aReq.req as never, aReq.res as never, new URL(aReq.req.url, local), c3);
    aReq.feed({ id: spikeId });
    await flush();
    expect(aReq.status()).toBe(200);
    expect(c3.acknowledgeNeedsItem).toHaveBeenCalledWith(spikeId, `web:${admin.record.handle}`);
  });
});

describe("the public link (#1367): exactly this route, under its own session and exposure", () => {
  it("M-3278: Runtime update diagnostics reach an admin session over the public link as locally; a read-only session there is withheld them", () => {
    const store = new WebSessionStore(), update = { id: "runtime-update:fake:hash", type: "runtime", instance: "", reason: "dialog", detail: "PRIVATE-RUNTIME-BUILD", since: 1, runtimeUpdate: true };
    const context = ctx(store, { needsYouItems: () => [...ITEMS, update] });
    const owner = store.create({ tier: "admin", surface: "local", label: "owner", tokenEpoch: tokenEpoch(token) });
    const localRequest = request("/ui/poll", "GET", { cookie: `agend_session=${owner.sessionId}` });
    handleWebRequest(localRequest.req as never, localRequest.res as never, new URL(localRequest.req.url, local), context);
    expect(localRequest.json().needs).toEqual([...ITEMS, update]);
    const remote = store.create({ tier: "admin", surface: "gateway", exposureId, label: "remote", tokenEpoch: tokenEpoch(token) });
    const h = request("/ui/poll", "GET", { cookie: `__Host-agend_session=${remote.sessionId}` }, "sample.trycloudflare.com");
    bindGatewayRequest(h.req, { surface: "gateway", exposureId, expectedOrigin: pub, isCurrent: () => true });
    handleWebRequest(h.req as never, h.res as never, new URL(h.req.url, pub), context);
    expect(h.json().needs).toEqual([...ITEMS, update]);
    const reader = store.create({ tier: "read", surface: "gateway", exposureId, label: "reader", tokenEpoch: tokenEpoch(token) });
    const r = request("/ui/poll", "GET", { cookie: `__Host-agend_session=${reader.sessionId}` }, "sample.trycloudflare.com");
    bindGatewayRequest(r.req, { surface: "gateway", exposureId, expectedOrigin: pub, isCurrent: () => true });
    handleWebRequest(r.req as never, r.res as never, new URL(r.req.url, pub), context);
    expect(r.json().needs).toEqual(ITEMS); expect(r.body()).not.toContain("PRIVATE-RUNTIME-BUILD");
  });
  it("M-3278: member-local Hub proposals reach an admin session over the public link as locally; a read-only session there is withheld them", () => {
    const store = new WebSessionStore(), proposal = { id: "hub:proposal", type: "hub", instance: "alpha", reason: "hub_proposal", detail: "", since: 1,
      hubProposal: { action: "delete", arguments: "PRIVATE-ARGUMENTS", argumentsDigest: "digest", consequences: "PRIVATE-CONSEQUENCES" } };
    const owner = store.create({ tier: "admin", surface: "local", label: "owner", tokenEpoch: tokenEpoch(token) });
    const localRequest = request("/ui/poll", "GET", { cookie: `agend_session=${owner.sessionId}` });
    const context = ctx(store, { needsYouItems: () => [...ITEMS, proposal] });
    handleWebRequest(localRequest.req as never, localRequest.res as never, new URL(localRequest.req.url, local), context);
    expect(localRequest.json().needs).toEqual([...ITEMS, proposal]);
    const remote = store.create({ tier: "admin", surface: "gateway", exposureId, label: "remote", tokenEpoch: tokenEpoch(token) });
    const h = request("/ui/poll", "GET", { cookie: `__Host-agend_session=${remote.sessionId}` }, "sample.trycloudflare.com");
    bindGatewayRequest(h.req, { surface: "gateway", exposureId, expectedOrigin: pub, isCurrent: () => true });
    handleWebRequest(h.req as never, h.res as never, new URL(h.req.url, pub), context);
    expect(h.json().needs).toEqual([...ITEMS, proposal]);
    const reader = store.create({ tier: "read", surface: "gateway", exposureId, label: "reader", tokenEpoch: tokenEpoch(token) });
    const r = request("/ui/poll", "GET", { cookie: `__Host-agend_session=${reader.sessionId}` }, "sample.trycloudflare.com");
    bindGatewayRequest(r.req, { surface: "gateway", exposureId, expectedOrigin: pub, isCurrent: () => true });
    handleWebRequest(r.req as never, r.res as never, new URL(r.req.url, pub), context);
    expect(r.json().needs).toEqual(ITEMS); expect(r.body()).not.toContain("PRIVATE-ARGUMENTS"); expect(r.body()).not.toContain("PRIVATE-CONSEQUENCES");
  });
  it("the manifest has POST /ui/needs/ack and nothing more", () => {
    expect(isPublicWebRoute("POST", "/ui/needs/ack")).toBe(true);
    for (const [m, p] of [["GET", "/ui/needs/ack"], ["DELETE", "/ui/needs/ack"], ["POST", "/ui/needs/ack/x"], ["POST", "/ui/needs"], ["GET", "/ui/needs/list"]] as const) {
      expect(isPublicWebRoute(m, p), `${m} ${p}`).toBe(false);
    }
    // #1408 step 4: the page itself is a shell route, admitted like every page of the app (the classifier decides).
    expect(isPublicWebRoute("GET", "/ui/needs")).toBe(true);
  });

  function gatewayAck(current: () => boolean, withCsrf = true) {
    const store = new WebSessionStore();
    const s = store.create({ tier: "admin", surface: "gateway", exposureId, label: "phone", tokenEpoch: tokenEpoch(token) });
    const h = request("/ui/needs/ack", "POST", { cookie: `__Host-agend_session=${s.sessionId}`, origin: pub, ...(withCsrf ? { "x-agend-csrf": csrfTokenFor(s.sessionId) } : {}) }, "sample.trycloudflare.com");
    bindGatewayRequest(h.req, { surface: "gateway", exposureId, expectedOrigin: pub, isCurrent: current });
    const c = ctx(store);
    handleWebRequest(h.req as never, h.res as never, new URL(h.req.url, pub), c);
    return { h, c, s };
  }

  it("a gateway session with CSRF acknowledges (HTTPS users can act)", async () => {
    const { h, c, s } = gatewayAck(() => true);
    h.feed({ id: "delivery:d1" });
    await flush();
    expect(h.status()).toBe(200);
    expect(c.acknowledgeNeedsItem).toHaveBeenCalledWith("delivery:d1", `web:${s.record.handle}`);
  });

  it("without CSRF, or with the exposure closed while the body was in flight: nothing acknowledged", async () => {
    const a = gatewayAck(() => true, false);
    a.h.feed({ id: "delivery:d1" });
    await flush();
    expect(a.c.acknowledgeNeedsItem).not.toHaveBeenCalled();
    let open = true;
    const b = gatewayAck(() => open);
    open = false;
    b.h.feed({ id: "delivery:d1" });
    await flush();
    expect(b.c.acknowledgeNeedsItem).not.toHaveBeenCalled();
  });
});

it("does not publish operator configuration diagnostics through the public link", () => {
  const store = new WebSessionStore();
  const s = store.create({ tier: "read", surface: "gateway", exposureId, label: "read", tokenEpoch: tokenEpoch(token) });
  const h = request("/ui/poll?after=", "GET", { cookie: `__Host-agend_session=${s.sessionId}` }, "sample.trycloudflare.com");
  bindGatewayRequest(h.req, { surface: "gateway", exposureId, expectedOrigin: pub, isCurrent: () => true });
  const c = ctx(store, { needsYouItems: () => [...ITEMS, { type: "config", instance: "", detail: "private config diagnostic" }] });
  handleWebRequest(h.req as never, h.res as never, new URL(h.req.url, pub), c);
  expect(h.status()).toBe(200); expect(h.json().needs).toEqual(ITEMS);
});

it("M3519 poll retains a safety-review empty card and its derived Needs item", async () => {
  const { deriveNeedsYou } = await import("../src/needs-you.js");
  const prompt = { nonce: "b".repeat(32), prefix: "card-answer:", instance: "demo", text: "Codex stopped this chat", actions: [], createdAt: 1, adapterId: "dc", chatId: "demo" };
  const needs = deriveNeedsYou({ prompts: [prompt], instances: [{ name: "demo", state: "awaiting_input", interaction: { kind: "safety_review", since: 1 } }], deliveries: [], ownerOf: () => "dc" });
  const store = new WebSessionStore();
  const session = store.create({ tier: "admin", surface: "local", label: "demo", tokenEpoch: tokenEpoch(token) });
  const h = request("/ui/poll", "GET", { cookie: `agend_session=${session.sessionId}` });
  await handleWebRequest(h.req as never, h.res as never, new URL(h.req.url, local), ctx(store, { projectWebPrompts: () => [{ ...prompt, kind: "answer", expiresAt: 1000, since: 1 }], needsYouItems: () => needs }));
  expect(h.json().prompts).toMatchObject([{ instance: "demo", actions: [] }]);
  expect(h.json().needs).toMatchObject([{ instance: "demo", type: "prompt", actions: [] }]);
});

describe("personal Needs you reads (#5629)", () => {
  it("keeps reads passive, denies bound guests and lets local read-only viewers see but never change their marks", async () => {
    const { mkdtempSync, rmSync, readdirSync } = await import("node:fs");
    const dataDir = mkdtempSync((await import("node:path")).join((await import("node:os")).tmpdir(), "needs-viewer-"));
    try {
      let now = Date.now();
      const store = new WebSessionStore({ now: () => now }), c = ctx(store, { dataDir });
      const login = (tier: "admin" | "guest" | "read", gateway = false) => store.create({
        tier, label: "test", tokenEpoch: tokenEpoch(token), owner: { adapterId: "dc", userId: "123" },
        ...(gateway ? { surface: "gateway", exposureId } as const : { surface: "local" } as const),
      });
      const begin = (s: ReturnType<typeof login>, method: "GET" | "POST", gateway = false, crossSite = false) => {
        const origin = gateway ? pub : local;
        const h = request("/ui/needs/read", method, {
          cookie: `${gateway ? "__Host-" : ""}agend_session=${s.sessionId}`, origin: crossSite ? "https://other.invalid" : origin, "x-agend-csrf": csrfTokenFor(s.sessionId),
        }, new URL(origin).host);
        if (gateway) bindGatewayRequest(h.req, { surface: "gateway", exposureId, expectedOrigin: pub, isCurrent: () => true });
        handleWebRequest(h.req as never, h.res as never, new URL(h.req.url, origin), c);
        return h;
      };
      const key = "a".repeat(16), revision = "b".repeat(16);
      const patch = (epoch: string) => ({ key, revision, epoch, read: true });
      const guest = login("guest"), reader = login("read"), admin = login("admin");
      const seen = admin.record.lastSeen;
      now += 60_000;
      expect(begin(admin, "GET").status()).toBe(200);
      expect(admin.record.lastSeen).toBe(seen);
      expect(isPassiveWebRead("GET", "/ui/needs/read")).toBe(true);
      const foreign = begin(admin, "POST", false, true);
      foreign.feed(patch(admin.record.handle));
      await flush();
      expect(foreign.status()).toBe(401); // The outer web gate rejects the origin before routing.
      expect(begin(guest, "GET").status()).toBe(403);
      for (const s of [guest, reader]) {
        const h = begin(s, "POST");
        h.feed(patch(s.record.handle));
        await flush();
        expect(h.status()).toBe(403);
      }
      const revoked = login("admin"), pending = begin(revoked, "POST");
      expect(pending.status()).toBe(0);
      store.revokeById(revoked.sessionId);
      pending.feed(patch(revoked.record.handle));
      await flush();
      expect(pending.status()).toBe(403);

      // A disconnected public response fails continuation even with a still-valid admin session.
      const remote = login("admin", true), disconnected = begin(remote, "POST", true);
      expect(disconnected.status()).toBe(0);
      disconnected.res.destroyed = true;
      disconnected.feed(patch(remote.record.handle));
      await flush();
      expect(disconnected.status()).toBe(0);
      expect(readdirSync(dataDir)).toEqual([]);
      const save = begin(admin, "POST");
      save.feed(patch(admin.record.handle));
      await flush();
      expect(save.status()).toBe(200);
      const read = begin(reader, "GET");
      expect(read.status()).toBe(200);
      expect(read.json()).toEqual({ epoch: reader.record.handle, writable: false, reads: { [key]: revision } });
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });

  it("shares only within a bound viewer on this Fleet, checks the page epoch, and never acknowledges", async () => {
    const { mkdtempSync, rmSync, readdirSync, readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const dataDir = mkdtempSync(join((await import("node:os")).tmpdir(), "needs-read-"));
    try {
      const store = new WebSessionStore(), c = ctx(store, { dataDir });
      const login = (userId?: string) => store.create({ tier: "admin", surface: "local", label: "test", tokenEpoch: tokenEpoch(token),
        ...(userId ? { owner: { adapterId: "dc", userId } } : {}) });
      const a = login("123"), b = login("456"), local1 = login(), local2 = login();
      const call = async (s: ReturnType<typeof login>, body?: unknown, csrf = true) => {
        const h = request("/ui/needs/read", body ? "POST" : "GET", { cookie: `agend_session=${s.sessionId}`, origin: local,
          ...(csrf ? { "x-agend-csrf": csrfTokenFor(s.sessionId) } : {}) });
        handleWebRequest(h.req as never, h.res as never, new URL(h.req.url, local), c);
        if (body) h.feed(body);
        await flush();
        return h;
      };
      const key = "a".repeat(16), revision = "b".repeat(16), patch = { key, revision, epoch: a.record.handle, read: true };
      expect((await call(a, patch, false)).status()).toBe(401);
      expect((await call(a, { ...patch, key: "delivery:d1" })).status()).toBe(400);
      expect((await call(b, patch)).status()).toBe(403);
      expect((await call(a, patch)).status()).toBe(200);
      expect((await call(login("123"))).json().reads).toEqual({ [key]: revision });
      expect((await call(b)).json().reads).toEqual({});
      expect((await call(local1, { ...patch, epoch: local1.record.handle })).status()).toBe(200);
      expect((await call(local2)).json().reads).toEqual({});
      for (const file of readdirSync(dataDir)) expect(JSON.parse(readFileSync(join(dataDir, file), "utf8"))).toEqual([[key, revision]]);
      expect((await call(a, { ...patch, revision: key, read: false })).json().reads).toEqual({ [key]: revision });
      expect((await call(a, { ...patch, read: false })).json().reads).toEqual({});
      expect(c.acknowledgeNeedsItem).not.toHaveBeenCalled();
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });
});
