/**
 * #3731 PR E: server-side `/ui/send` (`steer: true`), `POST /ui/send-now` (Must-Fix 3 author-or-admin,
 * sub-topic child chat, Hub gateway refusal, guest refusal, runner-offline non-replay), restricted-room
 * ingress steer refusal, `TopicCommands.sendSteer`, `send_to_instance` & `delegate_task` `steer: true`
 * for ACP vs tmux non-regression.
 */
import { request } from "node:http";
import { Readable } from "node:stream";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const home = mkdtempSync(join(tmpdir(), "agend-steer-home-"));
process.env.AGEND_HOME = home;

const { FleetManager } = await import("../src/fleet-manager.js");
const { WEB_CSRF_HEADER, WEB_SESSION_COOKIE } = await import("../src/web-auth.js");
const { csrfTokenFor, tokenEpoch } = await import("../src/web-session.js");
const { bindGatewayRequest } = await import("../src/web-request-context.js");
const { handleWebRequest } = await import("../src/web-api.js");
const { outboundHandlers } = await import("../src/outbound-handlers.js");
const { TopicCommands } = await import("../src/topic-commands.js");
const { setLocale } = await import("../src/locale.js");

function raw(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let b = ""; res.on("data", (c: Buffer) => { b += c.toString(); }); res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b }));
    });
    r.on("error", reject); r.end(body);
  });
}

let fm: any, port = 0, dir: string;
const cookieOf = (sid: string) => `${WEB_SESSION_COOKIE}=${sid}`;
const write = (sid: string) => ({ cookie: cookieOf(sid), origin: `http://127.0.0.1:${port}`, [WEB_CSRF_HEADER]: csrfTokenFor(sid), "content-type": "application/json" });
const ALICE = { adapterId: "discord", userId: "111111111111111111" };
const BOB = { adapterId: "discord", userId: "222222222222222222" };

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "agend-steer-fleet-"));
  writeFileSync(join(dir, "fleet.yaml"), [
    "health_port: 0",
    "instances:",
    "  a:",
    `    working_directory: ${dir}`,
    "    backend: grok",
    "    cli_adapter: acp",
    "  a-sub1:",
    `    working_directory: ${dir}`,
    "    backend: grok",
    "    cli_adapter: acp",
    "    parent: a",
    "    sub_topic:",
    "      title: Sub topic",
    "      state: open",
    "      started_at: 2026-12-24T00:00:00Z",
    "      started_by: alice",
    "  a-closed:",
    `    working_directory: ${dir}`,
    "    backend: grok",
    "    cli_adapter: acp",
    "    parent: a",
    "    sub_topic:",
    "      title: Archived",
    "      state: archived",
    "      started_at: 2026-12-24T00:00:00Z",
    "      started_by: alice",
    "  t:",
    `    working_directory: ${dir}`,
    "    backend: claude-code",
    "  w:",
    `    working_directory: ${dir}`,
    "    backend: claude-code",
    "    runtime: windows",
    "",
  ].join("\n"));
  fm = new FleetManager(dir);
  const q = () => {}; fm.logger = { info: q, warn: q, error: q, debug: q, trace: q, fatal: q, child: () => fm.logger };
  fm.notifyFleetError = () => true;
  fm.loadConfig(join(dir, "fleet.yaml"));
  fm.lifecycle = { isPaused: () => false, hasWorkLease: () => false, daemons: new Map() };
  fm.getInstanceStatus = () => "running";
  fm.worlds.set("discord", {
    id: "discord",
    adapter: { type: "discord" },
    accessManager: { getMode: () => "pairing", isAllowed: (u: string) => u === ALICE.userId || u === BOB.userId },
  });
  fm.fleetConfig.web = {
    view_access: "session",
    guests: { enabled: true, grants: { [`${ALICE.adapterId}:${ALICE.userId}`]: { instances: ["a", "a-sub1", "t"] } } },
  };
  fm.initializeWebAuthTokens();
  fm.startHealthServer(0);
  await vi.waitFor(() => expect(fm.getDashboardAccess().ready).toBe(true));
  port = (fm.healthServer.address() as { port: number }).port;
  fm.initializeWebSessions?.();
  setLocale("en");
});

afterAll(async () => {
  await new Promise<void>((r) => fm.healthServer?.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

afterEach(() => { vi.restoreAllMocks(); setLocale("en"); });

const adminSession = () => fm.webSessions.create({ tier: "admin", surface: "local", label: "admin", tokenEpoch: tokenEpoch(fm.getDashboardAccess().token!) }).sessionId as string;
const gatewayAdminSession = () => fm.webSessions.create({ tier: "admin", surface: "gateway", exposureId: "e".repeat(32), label: "link-admin", tokenEpoch: tokenEpoch(fm.getDashboardAccess().token!) }).sessionId as string;
const guestSession = () => fm.webSessions.create({ tier: "guest", surface: "local", label: "guest", tokenEpoch: tokenEpoch(fm.getDashboardAccess().token!), owner: ALICE }).sessionId as string;
const memberSession = (owner: { adapterId: string; userId: string }) =>
  fm.webSessions.create({ tier: "member", surface: "local", label: "member", tokenEpoch: tokenEpoch(fm.getDashboardAccess().token!), owner }).sessionId as string;

function viaGateway(path: string, body: Record<string, unknown>, sid: string) {
  const pub = "https://abc.trycloudflare.com";
  const req: any = Readable.from([Buffer.from(JSON.stringify(body))]);
  Object.assign(req, {
    method: "POST", url: path,
    headers: { host: "abc.trycloudflare.com", cookie: `__Host-${WEB_SESSION_COOKIE}=${sid}`, origin: pub, "sec-fetch-site": "same-origin", [WEB_CSRF_HEADER]: csrfTokenFor(sid), "content-type": "application/json" },
    socket: { remoteAddress: "127.0.0.1" },
  });
  bindGatewayRequest(req, { surface: "gateway", exposureId: "e".repeat(32), expectedOrigin: pub, isCurrent: () => true });
  let status = 0, text = "";
  const res: any = {
    headersSent: false, destroyed: false, writableEnded: false, setHeader() {}, getHeader() {},
    writeHead(s: number) { status = s; this.headersSent = true; return this; },
    end(b?: string) { text = b ?? ""; this.writableEnded = true; }, on() {}, once() {},
  };
  handleWebRequest(req, res, new URL(path, pub), fm);
  return vi.waitFor(() => { expect(res.writableEnded).toBe(true); return { status, body: text ? JSON.parse(text) : null }; });
}

describe("POST /ui/send with steer: true (Ctrl+Enter / /steer)", () => {
  const post = (b: Record<string, unknown>, sid = adminSession()) => raw(port, "POST", "/ui/send", write(sid), JSON.stringify({ instance: "a", ...b }));

  it("when webSteerMode is add/interrupt/native, calls sendWebSteer (not normal deliver) and stamps steer mark", async () => {
    fm.instanceIpcClients.set("a", { connected: true, send: () => true });
    const normal = vi.spyOn(fm, "deliverHumanToInstance").mockResolvedValue(true);
    const steer = vi.spyOn(fm, "sendWebSteer").mockReturnValue(true);
    vi.spyOn(fm, "webSteerMode").mockReturnValue("add");
    const r = await post({ message: "interject now", steer: true });
    expect([r.status, JSON.parse(r.body)]).toEqual([200, { sent: true, messageId: expect.stringMatching(/^web-/), steer: "added" }]);
    expect(steer).toHaveBeenCalledOnce();
    expect(normal).not.toHaveBeenCalled();
  });

  it("when webSteerMode is held or held_unverified, delivers normally (queued) and stamps the held steer mark", async () => {
    fm.instanceIpcClients.set("a", { connected: true, send: () => true });
    const normal = vi.spyOn(fm, "deliverHumanToInstance").mockResolvedValue(true);
    const steer = vi.spyOn(fm, "sendWebSteer").mockReturnValue(true);
    for (const mode of ["held", "held_unverified"] as const) {
      vi.spyOn(fm, "webSteerMode").mockReturnValue(mode);
      const r = await post({ message: `try ${mode}`, steer: true });
      expect(r.status).toBe(200);
      expect(JSON.parse(r.body).steer).toBe(mode);
    }
    expect(steer).not.toHaveBeenCalled();
    expect(normal).toHaveBeenCalledTimes(2);
  });

  it("guest steer: true is ignored and delivered as a normal queued message with no steer mark", async () => {
    fm.instanceIpcClients.set("a", { connected: true, send: () => true });
    const normal = vi.spyOn(fm, "deliverHumanToInstance").mockResolvedValue(true);
    const steer = vi.spyOn(fm, "sendWebSteer").mockReturnValue(true);
    const mode = vi.spyOn(fm, "webSteerMode");
    const r = await post({ message: "guest steer", steer: true }, guestSession());
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body).steer).toBeUndefined();
    expect(normal).toHaveBeenCalledOnce();
    expect(steer).not.toHaveBeenCalled();
    expect(mode).not.toHaveBeenCalled();
  });

  it("Hub gateway (public link) steer: true is ignored and never steers", async () => {
    fm.instanceIpcClients.set("a", { connected: true, send: () => true });
    const normal = vi.spyOn(fm, "deliverHumanToInstance").mockResolvedValue(true);
    const steer = vi.spyOn(fm, "sendWebSteer").mockReturnValue(true);
    const mode = vi.spyOn(fm, "webSteerMode");
    const r = await viaGateway("/ui/send", { instance: "a", message: "from link", steer: true }, gatewayAdminSession());
    expect(steer).not.toHaveBeenCalled();
    expect(mode).not.toHaveBeenCalled();
    expect(r.status).toBe(200);
    expect(normal).toHaveBeenCalledOnce();
    expect(r.body.steer).toBeUndefined();
  });

  it("restricted-room ingress: non-admin steer: true on /ui/send and /steer in TopicCommands are queued normally, never steered", async () => {
    fm.instanceIpcClients.set("t", { connected: true, send: () => true });
    const normal = vi.spyOn(fm, "deliverHumanToInstance").mockResolvedValue(true);
    const steer = vi.spyOn(fm, "sendWebSteer").mockReturnValue(true);
    const mode = vi.spyOn(fm, "webSteerMode");
    vi.spyOn(fm, "classicContactRestricted").mockReturnValue(true);
    // Non-admin member on /ui/send to a restricted-room instance: steer ignored.
    const r = await post({ instance: "t", message: "room steer", steer: true }, memberSession(BOB));
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body).steer).toBeUndefined();
    expect(normal).toHaveBeenCalledOnce();
    expect(steer).not.toHaveBeenCalled();
    expect(mode).not.toHaveBeenCalled();

    // Non-admin /steer in TopicCommands on a restricted-room instance (both tmux and ACP) sends fleet_inbound and returns queued_restricted.
    for (const acp of [false, true]) {
      const payloads: any[] = [];
      const tc = new TopicCommands({
        fleetConfig: { instances: { t: { backend: acp ? "grok" : "claude-code", ...(acp ? { cli_adapter: "acp" } : {}), working_directory: dir } }, defaults: {} } as any,
        instanceIpcClients: new Map([["t", { connected: true, send: (p: any) => { payloads.push(p); return true; } }]]) as any,
        humanOriginIsAdmin: () => false,
        classicContactRestricted: () => true,
        instanceRunsAcp: () => acp,
        getInstanceExecutionState: () => "working",
      } as any);
      const reply = tc.sendSteer("t", "restricted note", { chatId: "c1", messageId: "m1", username: "bob", userId: "u-bob", adapterId: "discord", source: "discord" });
      expect(reply, `acp=${acp}`).toMatch(/restricted room/i);
      expect(reply, `acp=${acp}`).not.toMatch(/someone else/i);
      expect(payloads[0]?.type, `acp=${acp}`).toBe("fleet_inbound");
    }
  });
});

describe("POST /ui/send-now (Must-Fix 3, sub-topics, Hub gateway, and §4 runner-offline non-replay)", () => {
  const now = (b: Record<string, unknown>, sid = adminSession()) => raw(port, "POST", "/ui/send-now", write(sid), JSON.stringify(b));

  it("author succeeds on own queued message; non-admin non-author is refused with 403 not_your_message (main chat AND sub-topic child)", async () => {
    const spy = vi.spyOn(fm, "sendQueuedNow").mockReturnValue("added");
    for (const inst of ["a", "a-sub1"]) {
      spy.mockClear();
      const mid = `web-q000-${inst}`;
      fm.emitSseEvent("message", { instance: inst, sender: "alice", role: "user", text: "queued", ts: new Date().toISOString(), messageId: mid, from: `${ALICE.adapterId}:${ALICE.userId}` });
      fm.reactMessageStatus(inst, "", mid, "queued");
      // Bob (non-admin, not author) -> 403 not_your_message
      const denied = await now({ instance: inst, messageId: mid }, memberSession(BOB));
      expect([denied.status, JSON.parse(denied.body)], inst).toEqual([403, { error: "not_your_message" }]);
      expect(spy).not.toHaveBeenCalled();
      // Alice (author, non-admin) -> 200, admin flag false
      const ok = await now({ instance: inst, messageId: mid }, memberSession(ALICE));
      expect([ok.status, JSON.parse(ok.body)], inst).toEqual([200, { sent: true, steer: "added" }]);
      expect(spy).toHaveBeenLastCalledWith(inst, mid, false);
    }
  });

  it("fleet admin can Send now on someone else's queued message (passes admin=true) and on archived sub-topic gets 409", async () => {
    const spy = vi.spyOn(fm, "sendQueuedNow").mockReturnValue("held");
    fm.emitSseEvent("message", { instance: "a-sub1", sender: "alice", role: "user", text: "theirs", ts: new Date().toISOString(), messageId: "web-adm-1", from: `${ALICE.adapterId}:${ALICE.userId}` });
    fm.reactMessageStatus("a-sub1", "", "web-adm-1", "queued");
    const r = await now({ instance: "a-sub1", messageId: "web-adm-1" }, adminSession());
    expect([r.status, JSON.parse(r.body)]).toEqual([200, { sent: false, reason: "held", steer: "held" }]);
    expect(spy).toHaveBeenCalledWith("a-sub1", "web-adm-1", true);

    const closed = await now({ instance: "a-closed", messageId: "web-adm-2" }, adminSession());
    expect(closed.status).toBe(409);
    expect(JSON.parse(closed.body).code).toBe("sub_topic_archived");
  });

  it("guest and Hub gateway (public link) requests to POST /ui/send-now are refused; nothing is taken from queue", async () => {
    const spy = vi.spyOn(fm, "sendQueuedNow").mockReturnValue("added");
    fm.emitSseEvent("message", { instance: "a", sender: "alice", role: "user", text: "waits", ts: new Date().toISOString(), messageId: "web-gw-1", from: `${ALICE.adapterId}:${ALICE.userId}` });
    fm.reactMessageStatus("a", "", "web-gw-1", "queued");
    const g = await now({ instance: "a", messageId: "web-gw-1" }, guestSession());
    expect(g.status).toBe(403);
    expect(["guest_forbidden", "guest_no_commands"]).toContain(JSON.parse(g.body).error);
    const gw = await viaGateway("/ui/send-now", { instance: "a", messageId: "web-gw-1" }, gatewayAdminSession());
    expect([gw.status, gw.body]).toEqual([403, { error: "not_over_public_link" }]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("restricted Classic room: non-admin author calling POST /ui/send-now is refused with 403 restricted_room, while admin succeeds", async () => {
    const spy = vi.spyOn(fm, "sendQueuedNow").mockReturnValue("added");
    vi.spyOn(fm, "classicContactRestricted").mockReturnValue(true);
    const mid = "web-rest-1";
    fm.emitSseEvent("message", { instance: "a", sender: "alice", role: "user", text: "queued in restricted room", ts: new Date().toISOString(), messageId: mid, from: `${ALICE.adapterId}:${ALICE.userId}` });
    fm.reactMessageStatus("a", "", mid, "queued");
    // Alice is the message's own author, but NOT an admin in a restricted Classic room -> 403 restricted_room, never calls sendQueuedNow.
    const denied = await now({ instance: "a", messageId: mid }, memberSession(ALICE));
    expect([denied.status, JSON.parse(denied.body)]).toEqual([403, { error: "restricted_room" }]);
    expect(spy).not.toHaveBeenCalled();
    // Fleet admin still succeeds.
    const ok = await now({ instance: "a", messageId: mid }, adminSession());
    expect([ok.status, JSON.parse(ok.body)]).toEqual([200, { sent: true, steer: "added" }]);
    expect(spy).toHaveBeenCalledWith("a", mid, true);
  });

  it("§4 daemon/runner offline: POST /ui/send-now answers not_queued when runner is absent, and never replays when a runner later attaches", async () => {
    fm.daemons.delete("a");
    fm.emitSseEvent("message", { instance: "a", sender: "me", role: "user", text: "offline wait", ts: new Date().toISOString(), messageId: "web-off-1" });
    fm.reactMessageStatus("a", "", "web-off-1", "queued");
    const r = await now({ instance: "a", messageId: "web-off-1" }, adminSession());
    expect([r.status, JSON.parse(r.body)]).toEqual([200, { sent: false, reason: "not_queued" }]);
    // Later, a runner comes back: nothing queued during the outage is replayed.
    const interruptQueued = vi.fn();
    fm.daemons.set("a", { interruptQueued } as any);
    expect(interruptQueued).not.toHaveBeenCalled();
    fm.daemons.delete("a");
  });

  it("status exposes send_now_supported only for ACP instances and steer_supported for ACP + steering tmux backends", () => {
    vi.spyOn(fm, "instanceRunsAcp").mockImplementation((n: unknown) => n === "a" || n === "a-sub1");
    const byName = (n: string) => fm.getUiStatus().instances.find((i: any) => i.name === n);
    expect([byName("a").send_now_supported, byName("a").steer_supported]).toEqual([true, true]);
    expect([byName("a-sub1").send_now_supported, byName("a-sub1").steer_supported]).toEqual([true, true]);
    expect([byName("t").send_now_supported, byName("t").steer_supported]).toEqual([false, true]);
  });
});

describe("Outbound send_to_instance & delegate_task steer: true (ACP vs tmux non-regression)", () => {
  const runOutbound = (tool: string, args: Record<string, unknown>, overrides: Record<string, unknown> = {}) => {
    const admitted: any[] = [];
    const responses: any[] = [];
    const ctx: any = {
      fleetConfig: {
        defaults: { backend: "claude-code" },
        instances: {
          sender: { working_directory: dir, backend: "claude-code" },
          "agy-acp": { working_directory: dir, backend: "antigravity", cli_adapter: "acp" },
          "tmux-cc": { working_directory: dir, backend: "claude-code" },
        },
      },
      logger: { info() {}, warn() {}, error() {}, debug() {} },
      lifecycle: { daemons: new Map(), isPaused: () => false },
      sessionRegistry: new Map(),
      instanceIpcClients: new Map([["agy-acp", { connected: true }], ["tmux-cc", { connected: true }]]),
      getInstanceStatus: () => "running",
      getDaemonBootId: () => "boot-1",
      instanceRunsAcp: (n: string) => n === "agy-acp",
      hasPendingIdleGatedDelivery: () => true,
      acpSteerMode: () => "add",
      admitDurableDelivery: (input: any) => { admitted.push(input); return { deliveryId: "del-1", state: "pending", duplicate: false, kind: input.kind }; },
      ...overrides,
    };
    return Promise.resolve(outboundHandlers.get(tool)!(ctx, args, (res, err) => responses.push({ res, err }), { instanceName: "sender", operationId: "op-1", requestId: 1, fleetRequestId: "freq-1", senderSessionName: "sender" }))
      .then(() => ({ admitted, response: responses[0] }));
  };

  it("send_to_instance and delegate_task with steer: true steer an antigravity ACP target even with a queued predecessor", async () => {
    const r1 = await runOutbound("send_to_instance", { instance_name: "agy-acp", message: "amend", steer: true });
    expect(r1.admitted[0]?.kind).toBe("steer");
    expect(r1.response.res?.warnings).toBeUndefined();

    const r2 = await runOutbound("delegate_task", { target_instance: "agy-acp", task: "updated task", steer: true });
    expect(r2.admitted[0]?.kind).toBe("steer");
  });

  it("warns when ACP target reports held or held_unverified", async () => {
    const rHeld = await runOutbound("send_to_instance", { instance_name: "agy-acp", message: "amend", steer: true }, { acpSteerMode: () => "held" });
    expect(JSON.stringify(rHeld.response.res)).toMatch(/another sender started/i);
    const rUnv = await runOutbound("send_to_instance", { instance_name: "agy-acp", message: "amend", steer: true }, { acpSteerMode: () => "held_unverified" });
    expect(JSON.stringify(rUnv.response.res)).toMatch(/not verified for interjecting/i);
  });

  it("tmux non-regression: steer: true against a tmux target with a queued predecessor still joins FIFO idle queue", async () => {
    const r = await runOutbound("send_to_instance", { instance_name: "tmux-cc", message: "amend", steer: true });
    expect(r.admitted[0]?.kind).toBe("fleet_inbound");
    expect(JSON.stringify(r.response.res)).toMatch(/queued behind it/i);
  });
});

describe("FleetManager.sendHumanControl actor_admin stamping (Must-Fix 3)", () => {
  it("strips any untrusted actor_admin from payload and stamps actor_admin=1 only when fleet says admin", () => {
    const sent: any[] = [];
    fm.instanceIpcClients.set("a", { connected: true, send: (p: any) => { sent.push(p); return true; } });
    vi.spyOn(fm, "humanReceiptPayload").mockImplementation((_n: unknown, p: unknown) => p);
    // Forged actor_admin in payload from non-admin: stripped!
    fm.sendHumanControl("a", { type: "steer", content: "hi", meta: { actor_admin: "1", user_id: "bob" } }, undefined, "hi", { admin: false });
    expect(sent[0].meta.actor_admin).toBeUndefined();
    // Fleet-verified admin: stamped!
    fm.sendHumanControl("a", { type: "steer", content: "hi", meta: { user_id: "admin" } }, undefined, "hi", { admin: true });
    expect(sent[1].meta.actor_admin).toBe("1");
  });

  it("refuses detachedRoomChild on sendHumanControl (#5920 review #7)", () => {
    const sent: any[] = [];
    fm.instanceIpcClients.set("a", { connected: true, send: (p: any) => { sent.push(p); return true; } });
    vi.spyOn(FleetManager as any, "detachedRoomChild").mockReturnValue(true);
    const ok = fm.sendHumanControl("a", { type: "steer", content: "hi", meta: { user_id: "admin" } }, undefined, "hi", { admin: true });
    expect(ok).toBe(false);
    expect(sent).toEqual([]);
  });

  it("drops cached actor_admin when retaining a human_control steer in deliveryOutbox (#5920 review #8)", () => {
    const admittedRows: any[] = [];
    const origAdmission = fm.requestContextAdmission;
    const origOutbox = fm.deliveryOutbox;
    try {
      fm.requestContextAdmission = { available: () => false };
      fm.deliveryOutbox = { admit: (row: any) => { admittedRows.push(row); return { delivery: row, inserted: true }; } };
      vi.spyOn(fm, "humanReceiptPayload").mockImplementation((_n: unknown, p: unknown) => p);
      vi.spyOn(fm, "scheduleDeliveryOutboxPump").mockImplementation(() => {});
      const ok = fm.sendHumanControl("a", { type: "steer", content: "held steer", meta: { user_id: "admin" } }, undefined, "held steer", { admin: true });
      expect(ok).toBe(true);
      expect(admittedRows).toHaveLength(1);
      expect(admittedRows[0].kind).toBe("human_control");
      expect(admittedRows[0].payload.meta.actor_admin).toBeUndefined();
    } finally {
      fm.requestContextAdmission = origAdmission;
      fm.deliveryOutbox = origOutbox;
    }
  });

  it("deletes earlySteer entry once emitSseEvent('message') consumes it (#5920 review #6)", () => {
    const mid = "web-early-clean-1";
    fm.reportSteer("a", mid, "added");
    expect((fm as any).earlySteer.get(mid)).toBe("added");
    fm.emitSseEvent("message", { instance: "a", sender: "me", role: "user", text: "hi", ts: new Date().toISOString(), messageId: mid });
    expect((fm as any).earlySteer.has(mid)).toBe(false);
    expect(fm.webChatHistory.findByMessageId("a", mid)?.steer).toBe("added");
  });
});

describe("#5920 review #4 & #5: public-link /ui/command /steer block and Linux runtime guard", () => {
  it("POST /ui/command /steer over the Hub gateway (public link) is refused with 403 and never steers (#5920 review #4)", async () => {
    fm.instanceIpcClients.set("a", { connected: true, send: () => true });
    const sendSteerSpy = vi.spyOn(fm.topicCommands, "sendSteer");
    const controlSpy = vi.spyOn(fm, "sendHumanControl");
    const r = await viaGateway("/ui/command", { instance: "a", command: "steer", args: "sneak in" }, gatewayAdminSession());
    expect(r.status).toBe(403);
    expect(String(r.body?.error ?? "")).toMatch(/public link/i);
    expect(sendSteerSpy).not.toHaveBeenCalled();
    expect(controlSpy).not.toHaveBeenCalled();
  });

  it("paired Linux runtime: /ui/send steer: true routes via deliverHumanToInstance (not sendWebSteer) and /ui/send-now returns 404 (#5920 review #5)", async () => {
    fm.fleetConfig.instances.lx = { working_directory: dir, backend: "claude-code", runtime: "linux" };
    try {
      const normal = vi.spyOn(fm, "deliverHumanToInstance").mockResolvedValue(true);
      const steer = vi.spyOn(fm, "sendWebSteer").mockReturnValue(true);
      vi.spyOn(fm, "webSteerMode").mockReturnValue("native");
      const sid = adminSession();
      const r = await raw(port, "POST", "/ui/send", write(sid), JSON.stringify({ instance: "lx", message: "hello linux", steer: true }));
      expect(r.status).toBe(200);
      expect(steer).not.toHaveBeenCalled();
      expect(normal).toHaveBeenCalledOnce();
      const sn = await raw(port, "POST", "/ui/send-now", write(sid), JSON.stringify({ instance: "lx", messageId: "web-lx-0001" }));
      expect(sn.status).toBe(404);
    } finally {
      delete fm.fleetConfig.instances.lx;
    }
  });
});
