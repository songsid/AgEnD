/**
 * M-4320 (#5053): POST /mcp/fleet through the fleet's real request path —
 * dispatchWebHttp with a FleetManager-prototype context, as a loopback
 * dashboard call. A bearer-authed door call passes the global web gate with
 * no session, and the route uses the FleetManager's own hooks (a misnamed ctx
 * field would 503 here, while a fake ctx in the route test would not).
 */
import { EventEmitter } from "node:events";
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
      .toEqual(["list_agents", "read_answer", "send_message", "start_agent", "task_board"]);   // M-4349: the door adds start_agent
  });

  it("a wrong bearer is the door's 401, not a gate refusal", async () => {
    const { fm } = rig();
    const r = await post(fm, { jsonrpc: "2.0", id: 1, method: "tools/list" }, "f".repeat(64));
    expect([r.status, (r.body as { error: string }).error]).toEqual([401, "invalid_token"]);
  });
});
