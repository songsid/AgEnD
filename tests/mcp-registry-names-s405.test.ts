/**
 * S-405 (M-4547 P1-1, behavior-neutral part): a session on instance A's socket must not take over configured instance
 * B's name. Before, `mcp_ready` overwrote the session registry unchecked and `fleet_outbound` auto-registered any sender
 * name — so a session claiming stopped B's name received what was sent to B. Now:
 *  - a configured instance's name is refused from another socket (mcp_ready and the outbound auto-register);
 *  - a socket ends only the sessions it registered;
 *  - routing never resolves a configured instance's name through the registry (a stale entry included);
 *  - external sessions still register, and reconnect, under their own names.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { IpcServer } from "../src/channel/ipc-bridge.js";
import { FleetManager } from "../src/fleet-manager.js";
import { externalSessionHost, outboundHandlers } from "../src/outbound-handlers.js";

const roots: string[] = [], servers: IpcServer[] = [], fms: any[] = [];
afterEach(async () => {
  for (const fm of fms.splice(0)) for (const c of fm.instanceIpcClients.values()) { c.removeAllListeners?.(); await c.close?.().catch(() => {}); }
  for (const s of servers.splice(0)) await s.close();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** A FleetManager whose instances "alpha" and "beta" are configured; alpha's (and `extra`'s) daemon socket is live. */
async function rig(extra: string[] = []) {
  const root = mkdtempSync(join(tmpdir(), "agend-s405-")); roots.push(root);
  const fm: any = new FleetManager(root); fms.push(fm);
  fm.fleetConfig = { defaults: {}, instances: { alpha: { working_directory: root }, beta: { working_directory: root } } };
  vi.spyOn(fm, "handleOutboundFromInstance").mockResolvedValue(undefined);
  vi.spyOn(fm, "captureRequestContextIpcCall").mockReturnValue(true);
  const sockets: Record<string, IpcServer> = {};
  for (const name of ["alpha", ...extra]) {
    const dir = fm.getInstanceDir(name); mkdirSync(dir, { recursive: true });
    const server = new IpcServer(join(dir, "channel.sock")); await server.listen(); servers.push(server);
    await fm.connectIpcToInstance(name);
    await vi.waitFor(() => expect((server as any).clients.size).toBe(1));
    sockets[name] = server;
  }
  const say = async (name: string, msg: Record<string, unknown>) => { sockets[name]!.broadcast(msg); await new Promise((r) => setTimeout(r, 30)); };
  return { fm, say, sockets };
}

it("mcp_ready on alpha's socket claiming configured beta's name is not registered; its own external name is", async () => {
  const { fm, say } = await rig();
  await say("alpha", { type: "mcp_ready", sessionName: "beta" });
  expect(fm.sessionRegistry.has("beta")).toBe(false);
  await say("alpha", { type: "mcp_ready", sessionName: "claude-desktop" });
  expect(fm.sessionRegistry.get("claude-desktop")).toBe("alpha");
});

it("an outbound call whose sender claims configured beta's name doesn't register it; a new external sender does", async () => {
  const { fm, say } = await rig();
  await say("alpha", { type: "fleet_outbound", senderSessionName: "beta", tool: "list_instances", args: {}, fleetRequestId: "r1" });
  expect(fm.sessionRegistry.has("beta")).toBe(false);
  await say("alpha", { type: "fleet_outbound", senderSessionName: "cursor", tool: "list_instances", args: {}, fleetRequestId: "r2" });
  expect(fm.sessionRegistry.get("cursor")).toBe("alpha");
});

it("external sessions reconnect under their own names (the same socket again, or another instance's); a socket ends only its own", async () => {
  const { fm, say } = await rig(["gamma"]);
  await say("alpha", { type: "mcp_ready", sessionName: "claude-desktop" });
  await say("gamma", { type: "session_disconnected", sessionName: "claude-desktop" });   // not gamma's session
  expect(fm.sessionRegistry.get("claude-desktop")).toBe("alpha");
  await say("alpha", { type: "session_disconnected", sessionName: "claude-desktop" });
  expect(fm.sessionRegistry.has("claude-desktop")).toBe(false);
  await say("alpha", { type: "mcp_ready", sessionName: "claude-desktop" });              // reconnects on alpha
  expect(fm.sessionRegistry.get("claude-desktop")).toBe("alpha");
  await say("gamma", { type: "mcp_ready", sessionName: "claude-desktop" });              // moved to gamma's
  expect(fm.sessionRegistry.get("claude-desktop")).toBe("gamma");
});

function ctx(registry: Map<string, string>) {
  const alphaIpc = { connected: true, send: vi.fn(() => true) };
  const admitted: unknown[] = [];
  return {
    alphaIpc, admitted,
    ctx: {
      fleetConfig: { channel: { type: "telegram", group_id: "-100777" }, defaults: {}, instances: { alpha: { working_directory: "/w/a" }, beta: { working_directory: "/w/b" }, sender: { working_directory: "/w/s" } } },
      adapter: { sendText: async () => ({ messageId: "m", chatId: "-100777" }) },
      instanceIpcClients: new Map([["alpha", alphaIpc]]),
      sessionRegistry: registry,
      lifecycle: { daemons: new Map(), isPaused: () => false },
      lastActivityMs: () => 0,
      getInstanceStatus: (name: string) => (name === "alpha" ? "running" : "stopped"),
      logger: { info() {}, warn() {}, error() {}, debug() {} },
      admitDurableDelivery: (record: unknown) => { admitted.push(record); return { deliveryId: "d1", state: "queued", duplicate: false }; },
      queueMirrorMessage: () => {},
      emitSseEvent: () => {},
    },
  };
}

it("a message to stopped beta is never pushed into alpha's session, even with a stale registry entry beta → alpha", async () => {
  const c = ctx(new Map([["beta", "alpha"]]));
  let error: unknown;
  await outboundHandlers.get("send_to_instance")!(c.ctx as never, { instance_name: "beta", message: "for beta only" } as never,
    (_r, err) => { error = err; }, { instanceName: "sender" } as never);
  expect(String(error)).toContain("stopped");
  expect(c.admitted).toEqual([]);
  expect(c.alphaIpc.send).not.toHaveBeenCalled();
});

it("an external session's own name still routes to its host; a configured name never does", () => {
  const registry = new Map([["claude-desktop", "alpha"], ["beta", "alpha"], ["constructor", "alpha"]]);
  const { ctx: c } = ctx(registry);
  expect(externalSessionHost(c as never, "claude-desktop")).toBe("alpha");
  expect(externalSessionHost(c as never, "beta")).toBeUndefined();
  expect(externalSessionHost(c as never, "constructor")).toBe("alpha");   // an own-property check: a prototype name is no instance
});
