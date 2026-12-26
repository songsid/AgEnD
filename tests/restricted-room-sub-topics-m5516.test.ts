/**
 * M-5516: a room's sub-topics and restricted mode. A terminal agent is a really constructed Daemon and an ACP one runs the
 * real AcpRunner method: stand-ins for them are why nobody saw that a sub-topic refused its room's limits. Nothing is started.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { ServerResponse, type IncomingMessage } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { AcpRunner } from "../src/adapters/acp/acp-runner.js";
import { bindAdapter } from "../src/adapters/registry.js";
import { handleContactAuthorizationApi } from "../src/contact-auth-api.js";
import { RESTRICTED_ACP_ROOM, RESTRICTED_ACP_SUB_TOPIC, RestrictedOverAcpError } from "../src/contact-auth-store.js";
import type { ContactPerson } from "../src/contact-auth-types.js";
import { Daemon } from "../src/daemon.js";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { FleetManager } from "../src/fleet-manager.js";

const admin: ContactPerson = { platform: "discord", adapterId: "fake-bot", userId: "fake-admin", label: "Fake admin" };
const logger: any = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }; logger.child = () => logger;
const open: Array<() => void> = [];
afterEach(() => { for (const close of open.splice(0)) close(); vi.restoreAllMocks(); });

type How = "terminal" | "acp";
function rig(restrictedMode = false) {
  const dir = mkdtempSync(join(tmpdir(), "agend-m5516-")), outbox = new DeliveryOutbox(join(dir, "outbox.db"));
  open.push(() => { outbox.close(); rmSync(dir, { recursive: true, force: true }); });
  const room = { instanceName: "room", adapterId: "fake-bot", channelId: "fake-channel", createdAt: "2026-12-24T00:00:00.000Z", restrictedMode };
  const daemons = new Map<string, any>(), instances: Record<string, any> = {};
  const fm: any = Object.assign(Object.create(FleetManager.prototype), {
    deliveryOutbox: outbox, managerBootId: "fake-boot", dataDir: dir, logger, lifecycle: { daemons },
    fleetConfig: { channel: { type: "discord", id: "fake-bot", mode: "topic", group_id: "fake-guild" }, defaults: {}, instances },
    adapters: new Map([["fake-bot", { id: "fake-bot", type: "discord" }]]), worlds: new Map(), getInstanceAdapterId: () => "fake-bot",
    adminListOf: () => [admin.userId], isFleetAdmin: (id: string) => id === admin.userId, webChatOwner: () => ({ kind: "classic" }),
    hubAgentToken: () => "fake-generation", hubContactRestricted: () => false, emitSseEvent: vi.fn(), contactActor: () => admin,
    scheduleDeliveryOutboxPump: vi.fn(), needsYouItems: () => [],
    classicChannels: { getAll: () => [room], getBackendByInstance: () => "claude-code", getModel: () => undefined, isAdmin: () => true,
      getInstanceByChannel: () => "room", getChannelIdByInstance: () => room.channelId,
      setRestrictedMode: (_name: string, on: boolean) => { room.restrictedMode = on; } },
  });
  const agent = (name: string, how: How): any => {
    const config = { ...instances[name], backend: how === "acp" ? "grok" : "claude-code", working_directory: dir };
    if (how === "acp") {
      const runner = { name, setClassicRestriction: AcpRunner.prototype.setClassicRestriction, getProcessStatus: () => "running" };
      bindAdapter({ id: "acp", runner } as any);
      return runner;
    }
    const daemon: any = new Daemon(name, config, mkdtempSync(join(dir, `${name}-`)), false, { binaryName: "claude", classicNativeGuard: () => ({ state: "restart-required", backend: "claude-code", reason: "load-not-verified" }) } as any,
      undefined, logger, { kind: name === "room" ? "classic" : "fleet-topic", backend: config.backend, model: "default" });
    daemon.getProcessStatus = () => "running";
    return daemon;
  };
  const run = (name: string, how: How) => { const a = agent(name, how); daemons.set(name, a); return a; };
  const subTopic = (name: string, how: How, extra: object = {}) => {
    instances[name] = { parent: "room", sub_topic: { room: fm.classicSubTopicParent("room").agent_nonce, title: "Topic" }, ...extra };
    return run(name, how);
  };
  const page = () => fm.contactPermissions("room", admin);
  const change = (mode: "restricted" | "legacy") => fm.writeContactPermissions("room", { revision: page().revision, mode }, admin);
  return { fm, room, outbox, daemons, agent, run, subTopic, page, change };
}

it("switching a room to restricted reaches its running terminal sub-topic and its own agent", () => {
  const r = rig(), own = r.run("room", "terminal"), child = r.subTopic("child", "terminal", { display_name: "Release notes" });
  expect(r.change("restricted")).toMatchObject({ mode: "restricted", subTopicsToRestart: ["Release notes"] });
  for (const daemon of [own, child]) expect(daemon.classicRestriction).toMatchObject({ publicRead: true, allowedMcpTools: [] });
  child.getProcessStatus = () => "stopped";                                       // paused: it takes the limits when it wakes
  expect(r.page().subTopicsToRestart).toEqual([]);
  expect(r.change("legacy").subTopicsToRestart).toBeUndefined();
  for (const daemon of [own, child]) expect(daemon.classicRestriction).toBeUndefined();
});

it("M-5529: a running sub-topic whose CLI the guard doesn't cover is named with the reason, and isn't told to restart", () => {
  const r = rig(), guards: Record<string, object> = {
    old: { state: "not-covered", backend: "claude-code", version: "2.1.340", reason: "unsupported-version" },
    other: { state: "not-covered", backend: "codex", reason: "unsupported-backend" },
    partial: { state: "not-covered", backend: "claude-code", version: "2.1.358", reason: "missing-selected-mcp" },   // the base guard runs
    covered: { state: "ready", backend: "claude-code", version: "2.1.358" },
  };
  const children = Object.fromEntries(Object.entries(guards).map(([name, guard]) => {
    const child = r.subTopic(name, "terminal", name === "old" ? { display_name: "Release notes" } : {});
    child.backend.classicNativeGuard = () => guard;
    return [name, child];
  }));
  expect(r.page().subTopicsNotCovered).toBeUndefined();                             // a room without limits has none to miss
  const page = r.change("restricted");
  expect(page.subTopicsToRestart).toEqual([]);
  expect(page.subTopicsNotCovered).toEqual([{ name: "Release notes", guard: expect.objectContaining(guards.old!) }, { name: "other", guard: expect.objectContaining(guards.other!) }]);
  children.old.getProcessStatus = () => "stopped";
  expect(r.page().subTopicsNotCovered!.map((s: { name: string }) => s.name)).toEqual(["other"]);
});

it("M-5640 (#5958): a running sub-topic whose guard is failed is listed in subTopicsNotCovered and disappears when stopped", () => {
  const r = rig();
  const failedGuard = { state: "failed", backend: "claude-code", version: "2.1.358", reason: "guard-unavailable" };
  const broken = r.subTopic("broken", "terminal", { display_name: "Broken guard" });
  broken.backend.classicNativeGuard = () => failedGuard;
  const ok = r.subTopic("ok", "terminal");
  ok.backend.classicNativeGuard = () => ({ state: "ready", backend: "claude-code", version: "2.1.358" });

  expect(r.page().subTopicsNotCovered).toBeUndefined();
  const page = r.change("restricted");
  expect(page.subTopicsToRestart).toEqual([]);
  expect(page.subTopicsNotCovered).toEqual([{ name: "Broken guard", guard: expect.objectContaining(failedGuard) }]);

  broken.getProcessStatus = () => "stopped";
  expect(r.page().subTopicsNotCovered).toEqual([]);
});

it("a terminal sub-topic starts in a restricted room, with the room's limits", () => {
  const r = rig(true);
  const child = r.subTopic("child", "terminal");
  r.fm.configureClassicRestriction("child", child);                                // what the start does, before the CLI is launched
  expect(child.classicRestriction?.allowedAgendTools).toContain("reply");
  expect(child.classicRestriction?.allowedAgendTools).not.toContain("create_instance");
});

it("an ordinary fleet agent still can't be given a room's limits", () => {
  const r = rig(true);
  r.fm.fleetConfig.instances.worker = {};
  const worker = r.agent("worker", "terminal");
  expect(() => worker.setClassicRestriction({ mode: "restricted", policyRevision: 1, roomTools: { publicRead: true, allowedMcpTools: [] } })).toThrow("requires a Classic room");
});

it.each([
  ["a sub-topic", RESTRICTED_ACP_SUB_TOPIC, "Release notes", (r: ReturnType<typeof rig>) => { r.run("room", "terminal"); r.subTopic("child", "acp", { display_name: "Release notes" }); }],
  ["the room's own agent", RESTRICTED_ACP_ROOM, "room", (r: ReturnType<typeof rig>) => { r.run("room", "acp"); r.subTopic("child", "terminal"); }],
] as const)("%s over ACP: the switch is refused before anything is saved, and the page's request says which agent", async (_who, code, agent, start) => {
  const r = rig();
  start(r);
  const before = r.page(), origin = JSON.stringify(r.outbox.contactAuthorizations.origin("room") ?? null);
  const refused = (() => { try { r.change("restricted"); } catch (err) { return err; } })();
  expect(refused).toBeInstanceOf(RestrictedOverAcpError);
  expect(refused).toMatchObject({ message: code, agent });
  expect(r.room.restrictedMode).toBe(false);
  expect(r.page()).toEqual(before);
  expect(JSON.stringify(r.outbox.contactAuthorizations.origin("room") ?? null)).toBe(origin);
  for (const daemon of r.daemons.values()) expect(daemon.classicRestriction).toBeUndefined();

  const req = Readable.from([JSON.stringify({ revision: before.revision, mode: "restricted" })]) as unknown as IncomingMessage;
  req.method = "PUT";
  const answered = new Promise<{ status: number; body: unknown }>(resolve => {
    const res = new ServerResponse(req); let status = 0;
    res.writeHead = ((n: number) => { status = n; return res; }) as typeof res.writeHead;
    res.end = ((value?: unknown) => { resolve({ status, body: JSON.parse(String(value)) }); return res; }) as typeof res.end;
    handleContactAuthorizationApi(req, res, new URL("http://localhost/ui/api/instances/room/contact-permissions"), r.fm);
  });
  expect(await answered).toEqual({ status: 409, body: { error: code, agent } });

  // Once nothing runs over ACP, the same switch is saved.
  r.daemons.clear(); r.run("room", "terminal"); r.daemons.set("child", r.agent("child", "terminal"));
  expect(r.change("restricted").mode).toBe("restricted");
});

it("a stopped ACP sub-topic doesn't hold the switch: it is refused when it starts", () => {
  const r = rig();
  r.run("room", "terminal");
  const child = r.subTopic("child", "acp");
  r.daemons.delete("child");
  expect(r.change("restricted").mode).toBe("restricted");
  expect(() => r.fm.configureClassicRestriction("child", child)).toThrow("it is not started in a restricted room");
});
