/**
 * M-4320 (#5053): POST /mcp/fleet through the fleet's real request path —
 * dispatchWebHttp with a FleetManager-prototype context, as a loopback
 * dashboard call. A bearer-authed door call passes the global web gate with
 * no session, and the route uses the FleetManager's own hooks (a misnamed ctx
 * field would 503 here, while a fake ctx in the route test would not).
 */
import { EventEmitter } from "node:events";
import { request } from "node:http";
import WebSocket from "ws";
import { createPublicWebGateway } from "../src/public-web-gateway.js";
import { handleWebRequest } from "../src/web-api.js";
import { listen, type RequestTools } from "../src/connect/assistant-daemon.js";
import { MESSAGE_PROTOCOL } from "../src/connect/assistant-messages.js";
import type { MuseDoorStream } from "../src/muse-door-stream.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { MuseDoorTokens } from "../src/muse-door-tokens.js";
import { WebSessionStore } from "../src/web-session.js";

let dir = "";
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

function rig() {
  dir = mkdtempSync(join(tmpdir(), "muse-door-realpath-"));
  const tokens = new MuseDoorTokens(dir);
  const { secret } = tokens.create("rig", "person:tg-a:111", "Boss");
  const fm = Object.create(FleetManager.prototype);
  Object.assign(fm, {
    dataDir: dir,
    fleetConfig: {
      defaults: { backend: "claude-code" },
      channels: [{ id: "tg-a", type: "telegram", access: { allowed_users: ["111"] } }],
      instances: { general: { working_directory: dir, topic_id: 1, general_topic: true, channel_id: "tg-a" } },
    },
    webSessions: new WebSessionStore(),
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    rejectedHostsLogged: new Set(),
    shuttingDown: false,
    settingsGate: () => ({ handle: () => false }),
    runtimeInstall: { handle: () => false },
    runtimeCoordinator: () => ({ handlePublicRequest: () => false }),
    ownerAppHost: {
      current: () => true,
      agents: () => [{ name: "general", backend: "claude-code", status: "idle" }],
      identity: (name: string) => name,
      deliver: async () => true,
      history: { pollCursor: () => "c0-0", replayFor: () => [], list: () => [], cursorOf: () => "c0-0" },
      board: () => null,
    },
  });
  Object.defineProperty(fm, "webToken", { value: "t".repeat(48) });
  return { fm: fm as FleetManager, secret };
}

function post(fm: FleetManager, body: unknown, bearer?: string): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve) => {
    const headers: Record<string, string> = { host: "localhost", "content-type": "application/json" };
    if (bearer !== undefined) headers.authorization = `Bearer ${bearer}`;
    const req = Object.assign(new EventEmitter(), { method: "POST", url: "/mcp/fleet", headers, destroy: vi.fn() });
    let status = 0;
    const res = Object.assign(new EventEmitter(), { headersSent: false, destroyed: false, setHeader() {},
      writeHead: (c: number) => { status = c; },
      end: (t: unknown = "") => { try { resolve({ status, body: t ? JSON.parse(String(t)) : null }); } catch { resolve({ status, body: t }); } } });
    (fm as unknown as { dispatchWebHttp(req: never, res: never, port: number): void }).dispatchWebHttp(req as never, res as never, 19280);
    queueMicrotask(() => { req.emit("data", Buffer.from(JSON.stringify(body))); req.emit("end"); });
  });
}

describe("POST /mcp/fleet on the real fleet request path", () => {
  it("the route is wired to the FleetManager's own hooks", () => {
    expect(typeof FleetManager.prototype.museDoorOwnerCurrent).toBe("function");
    expect(typeof FleetManager.prototype.museDoorDefaultAgent).toBe("function");
  });

  it("the ticked General is the agent-less default", () => {
    const { fm } = rig();
    expect(fm.museDoorDefaultAgent()).toBe("general");
  });

  it("a bearer-authed call passes the global gate with no session", async () => {
    const { fm, secret } = rig();
    const r = await post(fm, { jsonrpc: "2.0", id: 1, method: "tools/list" }, secret);
    expect(r.status).toBe(200);
    expect(((r.body as { result: { tools: { name: string }[] } }).result.tools.map(t => t.name)).sort())
      .toEqual(["list_agents", "read_answer", "send_message", "setup_guide", "start_agent", "task_board"]);   // M-4349: the door adds start_agent
  });

  it("a wrong bearer is the door's 401, not a gate refusal", async () => {
    const { fm } = rig();
    const r = await post(fm, { jsonrpc: "2.0", id: 1, method: "tools/list" }, "f".repeat(64));
    expect([r.status, (r.body as { error: string }).error]).toEqual([401, "invalid_token"]);
  });
});

/** Use the same Fleet host and verifier store at both ends of a cross-transport retry. */
async function shared() {
  const { fm, secret } = rig();
  const record = new MuseDoorTokens(dir).verify(secret)!;
  const stream = (fm as unknown as { getAssistantStream(): MuseDoorStream }).getAssistantStream();
  const hostname = "assistant.example.org";
  const gateway = createPublicWebGateway({ hostname, exposureId: "test", isOpen: () => true, isCurrent: () => true,
    assistant: () => stream, dispatch: (req, res) => {
      handleWebRequest(req, res, new URL(req.url!, "https://" + hostname), fm as never);
    } });
  gateway.setHost(hostname);
  const url = await gateway.listen();
  function http(path: string, body: unknown) {
    return new Promise<{ status: number; body: any }>((resolve, reject) => {
      const req = request(new URL(path, url), { method: "POST", headers: { host: hostname,
        authorization: "Bearer " + secret, "content-type": "application/json" } }, res => {
        let raw = "";
        res.on("data", chunk => { raw += chunk; });
        res.on("end", () => resolve({ status: res.statusCode!, body: JSON.parse(raw) }));
      });
      req.on("error", reject);
      req.end(JSON.stringify(body));
    });
  }
  const abort = new AbortController();
  let rpc: RequestTools | undefined;
  const run = listen("https://" + hostname, mkdtempSync(join(dir, "daemon-")), secret, {
    signal: abort.signal, notify: () => {}, onReady: (_, tools) => { rpc = tools; },
    request: async (address, options) => {
      const response = await http(new URL(String(address)).pathname, JSON.parse(String(options?.body)));
      return Response.json(response.body, { status: response.status });
    },
    dial: (_, options) => new WebSocket("ws://" + url.host + "/mcp/fleet/events", MESSAGE_PROTOCOL,
      { ...options, headers: { ...options.headers, host: hostname } }),
  });
  const close = async () => { abort.abort(); stream.close(); gateway.close(); await run; };
  try { await vi.waitFor(() => expect(rpc).toBeDefined(), { timeout: 4000 }); }
  catch (err) { await close(); throw err; }
  const host = (fm as unknown as { ownerAppHost: import("../src/connect/service.js").OwnerAppHost }).ownerAppHost;
  return { fm, host, http, rpc: rpc!, close, abort, revoke() {
    new MuseDoorTokens(dir).revoke(record.id);
    stream.revoke(record.id);
  } };
}

it("one personal assistant token lists and calls all six tools and retains operation IDs across transports", async () => {
  const f = await shared();
  try {
    const delivery = vi.spyOn(f.host, "deliver");
    const start = vi.spyOn(f.fm, "museDoorStartAgent").mockResolvedValue({ created: true });
    const list = { jsonrpc: "2.0", method: "tools/list", id: 1 };
    const web = await f.http("/mcp/fleet", list);
    expect(web.status).toBe(200);
    expect(await f.rpc("tools/list")).toMatchObject({ result: web.body.result });
    for (const [language, path] of [["en", ""], ["zh-TW", "zh-tw/"]]) {
      const params = { name: "setup_guide", arguments: { language } };
      const http = await f.http("/mcp/fleet", { ...list, method: "tools/call", params });
      const guide = http.body.result.content[0].text;
      expect(guide).toContain("--token-command");
      expect(guide).toContain("pending()");
      const page = await import("node:fs").then(fs => fs.readFileSync("website/src/content/docs/" + path + "docs/assistant-setup.md", "utf8"));
      expect(page.split("---")[2].trim()).toBe(guide);
      expect(await f.rpc("tools/call", params)).toMatchObject({ result: http.body.result });
    }
    const call = async (name: string, args = {}) => {
      const reply = await f.rpc("tools/call", { name, arguments: args });
      if ("error" in reply) throw Error(reply.error.message);
      return JSON.parse((reply.result.content as { text: string }[])[0].text);
    };
    expect((await call("list_agents")).agents[0].name).toBe("general");
    const text = "x".repeat(9000);
    const sent = await call("send_message", { text });
    expect(sent.status).toBe("handed_off");
    const retry = await f.http("/mcp/fleet", { ...list, method: "tools/call", params: {
      name: "send_message", arguments: { text, operation_id: sent.operation_id } } });
    expect(JSON.parse(retry.body.result.content[0].text)).toEqual(sent);
    expect(delivery).toHaveBeenCalledOnce();
    expect(delivery.mock.calls[0][4]).toMatchObject({ source: "muse-door", user: "From the personal assistant" });
    const via = delivery.mock.calls[0][4]!;
    expect(via.authorityCurrent?.()).toBe(true);
    vi.spyOn(f.host.history, "list").mockReturnValue([{ role: "agent", text, ts: "now" } as never]);
    expect((await call("read_answer", { agent: "general" })).answers[0].text).toBe(text);
    expect(await call("task_board")).toMatchObject({ available: false });
    expect(await call("start_agent", { name: "fixture" })).toEqual({ created: true });
    expect(start.mock.calls[0][2].source).toBe("muse-door");
    expect(start.mock.calls[0][4]()).toBe(true);
    expect(await f.rpc("tools/call", { name: "approve" })).toHaveProperty("error");
    f.revoke();
    expect(via.authorityCurrent?.()).toBe(false);
    expect(start.mock.calls[0][4]()).toBe(false);
    expect((await f.http("/mcp/fleet", list)).status).toBe(401);
  } finally { await f.close(); }
}, 15000);

it.each(["revoke", "peer close"])("%s during a socket read cancels the wait and withholds the result", async reason => {
  const f = await shared();
  try {
    let signal: AbortSignal | undefined;
    f.host.history.waitForAnswer = vi.fn((_agent, _after, _ms, s) => new Promise<never>((_, reject) => {
      signal = s;
      s?.addEventListener("abort", () => reject(Error("aborted")));
    }));
    const reply = expect(f.rpc("tools/call", { name: "read_answer", arguments: {
      agent: "general", wait_ms: 10000 } })).rejects.toThrow("uncertain");
    await vi.waitFor(() => expect(signal).toBeDefined());
    expect(signal?.aborted).toBe(false);
    if (reason === "peer close") f.abort.abort(); // Close only the client, leaving the grant live.
    else f.revoke();
    await reply;
    // The client may observe its own close before the server sees EOF.
    await vi.waitFor(() => expect(signal?.aborted).toBe(true));
  } finally { await f.close(); }
}, 15000);
