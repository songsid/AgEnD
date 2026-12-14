/**
 * #4567 / #4657 v1 over HTTP, on a real FleetManager: the Test Room routes read and write the caller's own bucket and
 * sessions only; the upload checks the manifest; a session needs the preview listener's current boot id; the /scene
 * frame's policy is /frame's without a CDN; pack sets go through the pack upload flow; and /ui/send from a scene needs
 * the host page's gesture header for an in-game interaction.
 */
import { request, type IncomingHttpHeaders, type Server } from "node:http";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, settle, h } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
// @ts-expect-error — browser module, no types
import { TestRoomView } from "../src/ui/fleet-test-room.js";

vi.mock("node:child_process", async importOriginal => {
  const real = await importOriginal<typeof import("node:child_process")>();
  const refuse = (name: string) => () => { throw new Error(`test room: no child process may start (${name})`); };
  return { ...real, spawn: refuse("spawn"), spawnSync: refuse("spawnSync"), exec: refuse("exec"), execSync: refuse("execSync"),
    execFile: refuse("execFile"), execFileSync: refuse("execFileSync"), fork: refuse("fork") };
});

const { FleetManager } = await import("../src/fleet-manager.js");
const { csrfTokenFor, tokenEpoch } = await import("../src/web-session.js");
const { createPreviewListener, previewFrameCsp } = await import("../src/web-preview.js");

const dirs: string[] = [], servers: Server[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const s of servers.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface Res { status: number; headers: IncomingHttpHeaders; body: string }
function raw(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string | Buffer): Promise<Res> {
  return new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, method, path, headers }, res => {
      const chunks: Buffer[] = []; res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    r.on("error", reject); if (body !== undefined) r.write(body); r.end();
  });
}
const BOOT = "b".repeat(32);
const MANIFEST = { actions: [{ id: "wave", label: "Wave" }], state: { mood: { enum: ["calm", "sulky"], persist: true } }, interactions: [{ id: "pat", label: "Pat on the head" }] };

async function fleet(instances?: Record<string, Record<string, unknown>>) {
  const dir = mkdtempSync(join(tmpdir(), "agend-test-room-http-")); dirs.push(dir);
  const fm = new FleetManager(dir) as any;
  const quiet = () => {};
  fm.logger = { info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet, fatal: quiet, child: () => fm.logger };
  vi.spyOn(fm, "notifyFleetError").mockImplementation(() => true);
  fm.fleetConfig = { instances: instances ?? { alpha: { working_directory: "/tmp", scene_access: true }, beta: { working_directory: "/tmp" } }, defaults: {} };
  fm.initializeWebAuthTokens(); fm.startHealthServer(0);
  await vi.waitFor(() => expect(fm.getDashboardAccess().ready).toBe(true));
  // The preview listener as running (its boot id): a session is opened against it.
  fm.previewListener = { bootId: BOOT, close() {} }; fm.previewListening = true;
  const port = ((fm.healthServer as Server).address() as { port: number }).port, origin = `http://127.0.0.1:${port}`;
  const session = (tier: "admin" | "read" = "admin", owner?: { adapterId: string; userId: string }) => {
    const { sessionId } = fm.webSessions.create({ tier, surface: "local", label: "t", tokenEpoch: tokenEpoch(fm.webToken), ...(owner ? { owner } : {}) });
    const cookie = `agend_session=${sessionId}`;
    return { read: { cookie }, write: { cookie, origin, "x-agend-csrf": csrfTokenFor(sessionId), "content-type": "application/json" } };
  };
  const stop = () => new Promise<void>(r => { fm.testRoom.stop(); fm.previewListener = null; fm.previewListening = false; (fm.healthServer as Server).close(() => r()); });
  return { fm, dir, port, session, stop };
}
const body = (r: Res) => JSON.parse(r.body);

describe("the Test Room routes: the caller's own scenes and sessions only", () => {
  it("an upload checks the manifest; another person neither lists, reads, opens nor deletes it", async () => {
    const f = await fleet();
    try {
      const alice = f.session("admin", { adapterId: "dc", userId: "1" }), bob = f.session("admin", { adapterId: "dc", userId: "2" });
      const bad = await raw(f.port, "POST", "/ui/scenes", alice.write, JSON.stringify({ name: "Room", html: "<p>x</p>", manifest: { actions: [{ id: "x", label: "<b>" }] } }));
      expect([bad.status, body(bad).error]).toEqual([400, "scene_manifest"]);
      expect(body(bad).detail).toMatch(/label/);
      const up = await raw(f.port, "POST", "/ui/scenes", alice.write, JSON.stringify({ name: "Room", html: "<p>x</p>", manifest: MANIFEST }));
      expect(up.status).toBe(200);
      const id = body(up).id as string;
      expect(body(up)).toMatchObject({ actions: false, persists: true });
      expect(body(await raw(f.port, "GET", "/ui/scenes", alice.read)).scenes).toHaveLength(1);
      expect(body(await raw(f.port, "GET", "/ui/scenes", bob.read)).scenes).toEqual([]);
      expect((await raw(f.port, "GET", `/ui/scenes/${id}`, bob.read)).status).toBe(404);
      expect((await raw(f.port, "POST", "/ui/scene-sessions", bob.write, JSON.stringify({ scene: id, boot: BOOT }))).status).toBe(404);
      expect((await raw(f.port, "DELETE", `/ui/scenes/${id}`, bob.write)).status).toBe(404);
      expect(body(await raw(f.port, "GET", `/ui/scenes/${id}`, alice.read))).toMatchObject({ id, html: "<p>x</p>" });
    } finally { await f.stop(); }
  }, 30_000);

  it("keeps independent compatibility switches only in the owner's scene settings", async () => {
    const f = await fleet();
    try {
      const alice = f.session("admin", { adapterId: "dc", userId: "1" });
      const bob = f.session("admin", { adapterId: "dc", userId: "2" });
      const scene = { name: "Room", html: "<p>Example</p>", manifest: MANIFEST };
      const upload = (extra: Record<string, unknown>) => raw(f.port, "POST", "/ui/scenes", alice.write,
        JSON.stringify({ ...scene, ...extra }));
      const r = body(await upload({ features: { startupContext: true } }));
      const path = `/ui/scenes/${r.id}`;
      const set = (features: unknown, who = alice) => raw(f.port, "PUT", path + "/settings", who.write, JSON.stringify({ features }));
      expect(r).not.toHaveProperty("features");
      expect((await set({ startupContext: true }, bob)).status).toBe(404);
      expect(body(await set({ startupContext: true }))).toHaveProperty("features", { startupContext: true });
      expect(body(await set({ assetBytes: true }))).toHaveProperty("features", { startupContext: true, assetBytes: true });
      for (const bad of [null, [], { assetBytes: 0 }, { all: true }, JSON.parse('{"__proto__":true}')]) {
        expect(await set(bad)).toMatchObject({ status: 400 });
      }
      expect(body(await upload({ id: r.id, features: { actionMessage: true } }))).toHaveProperty(
        "features", { startupContext: true, assetBytes: true });
      expect(body(await set({ startupContext: false }))).toHaveProperty("features", { assetBytes: true });
      expect(body(await set({ assetBytes: false }))).not.toHaveProperty("features");
      expect(body(await raw(f.port, "GET", path, alice.read))).not.toHaveProperty("features");
      for (const flag of ["startupContext", "startupSave", "memberUpdates", "visibilityUpdates", "talkOpenId", "assetBytes", "actionMessage"]) {
        expect(body(await set({ [flag]: true }))).toHaveProperty("features", { [flag]: true });
        expect(body(await set({ [flag]: false }))).not.toHaveProperty("features");
      }
    } finally { await f.stop(); }
  }, 30_000);

  it("round trips opaque JSON under an owner-set byte limit, independently of agent visibility", async () => {
    const f = await fleet();
    try {
      const alice = f.session("admin", { adapterId: "dc", userId: "1" });
      const bob = f.session("admin", { adapterId: "dc", userId: "2" });
      const scene = { name: "Example", html: "<p>Example</p>", manifest: MANIFEST };
      const { id } = body(await raw(f.port, "POST", "/ui/scenes", alice.write, JSON.stringify({
        ...scene, saveBytes: 262144, features: { agentSave: true },
      })));
      const settings = (patch: unknown, who = alice) => raw(f.port, "PUT", `/ui/scenes/${id}/settings`, who.write, JSON.stringify(patch));
      const open = async () => body(await raw(f.port, "POST", "/ui/scene-sessions", alice.write,
        JSON.stringify({ scene: id, boot: BOOT, members: ["alpha"] })));
      const save = (sid: string, data: unknown, who = alice) => raw(f.port, "POST", `/ui/scene-sessions/${sid}/save`,
        who.write, JSON.stringify({ data }));
      const legacy = await open();
      expect(legacy).not.toHaveProperty("save");
      expect(legacy.scene).not.toHaveProperty("saveBytes");
      expect((await save(legacy.session, {})).status).toBe(403);
      expect((await settings({ saveBytes: 262144 }, bob)).status).toBe(404);
      for (const saveBytes of [-1, 1, 10.1, "262144", null, 1048577]) {
        expect(body(await settings({ saveBytes }))).toEqual({ error: "scene_save_limit" });
      }
      const prefix = { progress: { version: 1, slots: ["morning", "night"] }, note: "桌面" };
      const boundary = { ...prefix, text: "" };
      boundary.text = "x".repeat(262144 - Buffer.byteLength(JSON.stringify(boundary)));
      expect(Buffer.byteLength(JSON.stringify(boundary))).toBe(262144);
      expect(body(await settings({ saveBytes: 262144 }))).not.toHaveProperty("features");
      let next = await open();
      expect(next).toMatchObject({ save: null, saved: {} });
      expect((await save(next.session, boundary)).status).toBe(200);
      expect((await save(next.session, { ...boundary, text: boundary.text + "x" })).status).toBe(413);
      expect((await save(next.session, ["invalid"])).status).toBe(400);
      expect((await save(next.session, {}, bob)).status).toBe(410);
      expect((await save(legacy.session, {})).status).toBe(410);
      expect(await open()).toMatchObject({ save: boundary, saved: {} });
      expect(body(await settings({ features: { agentSave: true } }))).toMatchObject({ saveBytes: 262144, features: { agentSave: true } });
      expect(body(await settings({ saveBytes: 0 }))).toMatchObject({ features: { agentSave: true } });
      expect(await open()).not.toHaveProperty("save");
      expect(body(await settings({ saveBytes: 1024, features: { agentSave: false } }))).not.toHaveProperty("features");
      const smaller = await open();
      expect(smaller.save).toEqual(boundary);
      expect((await save(smaller.session, boundary)).status).toBe(413);
      expect((await raw(f.port, "POST", `/ui/scenes/${id}/reset`, alice.write, "{}")).status).toBe(200);
      expect((await save(smaller.session, {})).status).toBe(410);
      expect(await open()).toMatchObject({ save: null, saved: {} });
    } finally { await f.stop(); }
  }, 30_000);

  it.each(["disable", "delete"] as const)("removes a member from the mounted View after server-side %s", async (operation) => {
    const f = await fleet({
      alpha: { working_directory: "/tmp", scene_access: true, display_name: "Alpha" },
      beta: { working_directory: "/tmp", scene_access: true, display_name: "Beta" },
    });
    const p = page({ url: `http://127.0.0.1:${f.port}/ui/fleet/org` });
    const g = globalThis as any;
    const restore = { fetch: g.fetch, AgendPreview: g.AgendPreview, addEventListener: g.addEventListener, removeEventListener: g.removeEventListener };
    const inbox: Array<Record<string, unknown>> = [];
    let scenePort: MessagePort | undefined;
    const headers = f.session("admin").write;
    const states: Record<string, string> = { alpha: "idle", beta: "idle" };
    f.fm.officePeople = () => ({ stateOf: (name: string) => states[name], displayName: (name: string) => name });
    try {
      const uploaded = await raw(f.port, "POST", "/ui/scenes", headers, JSON.stringify({ name: "Example", html: "<p>Example</p>", manifest: MANIFEST }));
      const id = body(uploaded).id;
      expect((await raw(f.port, "PUT", `/ui/scenes/${id}/settings`, headers,
        JSON.stringify({ features: { memberUpdates: true } }))).status).toBe(200);
      g.fetch = async (url: string, init: RequestInit = {}) => {
        const response = await raw(f.port, init.method ?? "GET", url, headers, init.body as string | undefined);
        return { ok: response.status === 200, status: response.status, json: async () => body(response) };
      };
      g.addEventListener = p.window.addEventListener.bind(p.window);
      g.removeEventListener = p.window.removeEventListener.bind(p.window);
      g.AgendPreview = {
        availability: () => ({ ok: true }),
        mountScene: (document: Document) => {
          const frame = document.createElement("iframe");
          const target = { postMessage(_message: unknown, _origin: string, [port]: MessagePort[]) {
            scenePort = port;
            port.onmessage = ({ data }) => inbox.push(data);
          } };
          Object.defineProperty(frame, "contentWindow", { value: target });
          queueMicrotask(() => fire(p.window, "message", {
            source: target, origin: "null", data: { v: 1, type: "ready", ch: null, boot: BOOT },
          }));
          return frame;
        },
      };
      const org = { instances: { alpha: {}, beta: {} } };
      const app = { ready: true, instances: [{ name: "alpha", state: "idle" }, { name: "beta", state: "idle" }], needs: [], awaiting: {} };
      await p.mount(h(TestRoomView, { org, app }));
      await expect.poll(() => p.root.querySelectorAll(".tr-scene").length).toBe(1);
      fire(p.root.querySelector(".tr-scene"), "click");
      await settle();
      for (const input of p.root.querySelectorAll(".tr-people input")) {
        fire(input, "change");
        await settle();
      }
      fire(p.root.querySelector(".tr-actions .btn-primary"), "click");
      await expect.poll(() => inbox[0]).toMatchObject({ type: "init", members: [
        { id: "alpha", state: "idle" }, { id: "beta", state: "idle" },
      ] });
      states.alpha = "working";
      await expect.poll(() => inbox.find(message => message.type === "state"), { timeout: 2500 })
        .toMatchObject({ id: "alpha", state: "working" });
      // Change the actual server policy while the view retains its original agents and org state.
      if (operation === "delete") delete f.fm.fleetConfig.instances.alpha;
      else f.fm.fleetConfig.instances.alpha.scene_access = false;
      f.fm.testRoomSwitchesChanged();
      expect(f.fm.testRoomAgentAllowed("alpha")).toBe(false);
      states.alpha = "paused";
      await p.mount(h(TestRoomView, { org, app: { ...app, instances: [{ name: "alpha", state: "paused" }, app.instances[1]!] } }));
      await expect.poll(() => inbox.find(message => message.type === "members"), { timeout: 5000 })
        .toMatchObject({ members: [{ id: "beta", state: "idle" }] });
      states.beta = "working";
      await expect.poll(() => inbox.find(message => message.type === "state" && message.id === "beta"), { timeout: 2500 })
        .toMatchObject({ id: "beta", state: "working" });
      expect(inbox.filter(message => message.type === "state" && message.id === "alpha")).toEqual([
        { v: 1, type: "state", id: "alpha", state: "working" },
      ]);
    } finally {
      await p.unmount();
      p.restore();
      Object.assign(g, restore);
      scenePort?.close();
      await f.stop();
    }
  }, 30_000);

  it("the list names only agents whose scene switch is on; a read-only session and an anonymous request are refused", async () => {
    const f = await fleet();
    try {
      const list = body(await raw(f.port, "GET", "/ui/scenes", f.session("admin").read));
      expect(list.agents.map((a: { name: string }) => a.name)).toEqual(["alpha"]);
      expect((await raw(f.port, "GET", "/ui/scenes")).status).toBe(401);
      const read = await raw(f.port, "GET", "/ui/scenes", f.session("read").read);
      expect([read.status, body(read).error]).toEqual([403, "test_room_person_only"]);
    } finally { await f.stop(); }
  }, 30_000);

  it("a session needs the preview listener's current boot id; its events are the opener's alone", async () => {
    const f = await fleet();
    try {
      const alice = f.session("admin", { adapterId: "dc", userId: "1" }), alice2 = f.session("admin", { adapterId: "dc", userId: "1" });
      const id = body(await raw(f.port, "POST", "/ui/scenes", alice.write, JSON.stringify({ name: "Room", html: "<p>x</p>", manifest: MANIFEST }))).id;
      const stale = await raw(f.port, "POST", "/ui/scene-sessions", alice.write, JSON.stringify({ scene: id, boot: "c".repeat(32) }));
      expect([stale.status, body(stale).error]).toEqual([409, "boot"]);
      const open = await raw(f.port, "POST", "/ui/scene-sessions", alice.write, JSON.stringify({ scene: id, boot: BOOT }));
      expect(open.status).toBe(200);
      const sid = body(open).session as string;
      // Another web session of the same person (another sign-in) does not reach this tab's session either.
      expect((await raw(f.port, "GET", `/ui/scene-sessions/${sid}/events?after=0`, alice2.read)).status).toBe(410);
      const state = await raw(f.port, "POST", `/ui/scene-sessions/${sid}/state`, alice.write, JSON.stringify({ data: { mood: "sulky", hack: 1 } }));
      expect(body(state)).toEqual({ ok: true, kept: ["mood"] });
      const reset = await raw(f.port, "POST", `/ui/scenes/${id}/reset`, alice.write, "{}");
      expect(reset.status).toBe(200);
      const ev = await raw(f.port, "GET", `/ui/scene-sessions/${sid}/events?after=0`, alice.read);
      expect(body(ev).events).toEqual([{ type: "state.reset", n: 1 }]);
      // The preview listener restarts: the session is over.
      f.fm.previewListener = { bootId: "d".repeat(32), close() {} };
      expect((await raw(f.port, "GET", `/ui/scene-sessions/${sid}/events?after=1`, alice.read)).status).toBe(410);
    } finally { await f.stop(); }
  }, 30_000);
});

describe("POST /ui/send from a scene", () => {
  it("an interaction needs the gesture header; a typed message may not be a command; an ended session is refused", async () => {
    const f = await fleet();
    try {
      const alice = f.session("admin", { adapterId: "dc", userId: "1" });
      const id = body(await raw(f.port, "POST", "/ui/scenes", alice.write, JSON.stringify({ name: "Room", html: "<p>x</p>", manifest: MANIFEST }))).id;
      const sid = body(await raw(f.port, "POST", "/ui/scene-sessions", alice.write, JSON.stringify({ scene: id, boot: BOOT }))).session;
      const send = (b: unknown, extra: Record<string, string> = {}) => raw(f.port, "POST", "/ui/send", { ...alice.write, ...extra }, JSON.stringify(b));
      const noGesture = await send({ instance: "alpha", message: "", scene: { session: sid, interaction: "pat" } });
      expect([noGesture.status, body(noGesture).error]).toEqual([403, "gesture"]);
      const cmd = await send({ instance: "alpha", message: "/status", scene: { session: sid } });
      expect([cmd.status, body(cmd).error]).toEqual([400, "scene_no_commands"]);
      const unknown = await send({ instance: "alpha", message: "", scene: { session: sid, interaction: "slap" } }, { "x-agend-scene-gesture": "1" });
      expect([unknown.status, body(unknown).error]).toEqual([400, "interaction"]);
      const offAgent = await send({ instance: "beta", message: "hi", scene: { session: sid } });
      expect([offAgent.status, body(offAgent).error]).toEqual([403, "agent_not_in_test_room"]);
      await raw(f.port, "POST", `/ui/scene-sessions/${sid}/close`, alice.write, "{}");
      const ended = await send({ instance: "alpha", message: "hi", scene: { session: sid } });
      expect([ended.status, body(ended).error]).toEqual([410, "session_ended"]);
      const readOnly = await raw(f.port, "POST", "/ui/send", f.session("read").write, JSON.stringify({ instance: "alpha", message: "hi", scene: { session: sid } }));
      expect(readOnly.status).toBe(403);
    } finally { await f.stop(); }
  }, 30_000);
});

describe("pack sets through the pack upload flow", () => {
  it("GET lists, POST checks against the store (nothing kept on a refusal), DELETE removes; a read session cannot write", async () => {
    const f = await fleet();
    try {
      const admin = f.session("admin");
      expect(body(await raw(f.port, "GET", "/ui/office-pack-sets", admin.read))).toEqual({ sets: [] });
      const refused = await raw(f.port, "POST", "/ui/office-pack-sets", admin.write, JSON.stringify({ id: "class-a", name: "Class A", members: [{ pack: "ghost", sha: "x" }] }));
      expect([refused.status, body(refused).error]).toEqual([400, "missing"]);
      expect(body(await raw(f.port, "GET", "/ui/office-pack-sets", admin.read))).toEqual({ sets: [] });
      expect((await raw(f.port, "POST", "/ui/office-pack-sets", f.session("read").write, JSON.stringify({ id: "a", name: "A", members: [] }))).status).toBe(403);
      expect((await raw(f.port, "DELETE", "/ui/office-pack-sets/class-a", admin.write)).status).toBe(404);
    } finally { await f.stop(); }
  }, 30_000);
});

describe("the /scene frame", () => {
  it("has /frame's policy with the CDN off, and never names a CDN even when previews may use one", async () => {
    const listen = async (cdn: boolean) => {
      const l = createPreviewListener({ settings: { enabled: true, port: 0, origin: null }, healthPort: 19280, config: null, bootId: BOOT, cdn: () => cdn });
      servers.push(l.server);
      await new Promise<void>(r => l.server.listen(0, "127.0.0.1", () => r()));
      return (l.server.address() as { port: number }).port;
    };
    const off = await listen(false), on = await listen(true);
    const frame = await raw(off, "GET", "/frame", { host: "127.0.0.1" }), scene = await raw(off, "GET", "/scene", { host: "127.0.0.1" });
    expect(scene.status).toBe(200);
    expect(scene.headers["content-security-policy"]).toBe(frame.headers["content-security-policy"]);
    const ancestors = String(scene.headers["content-security-policy"]).match(/frame-ancestors ([^;]*)/)![1]!.split(" ");
    expect(scene.headers["content-security-policy"]).toBe(previewFrameCsp(ancestors));
    const sceneOn = await raw(on, "GET", "/scene", { host: "127.0.0.1" });
    expect(sceneOn.headers["content-security-policy"]).not.toMatch(/cdnjs|jsdelivr/);
    expect(scene.body).toContain("AgendScene");
    expect(scene.body).toContain(BOOT);
  }, 30_000);
});

describe("agent signals over HTTP (#4567: the scene's own switch, off by default)", () => {
  const instances = {
    alpha: { working_directory: "/tmp", scene_access: true }, gamma: { working_directory: "/tmp", scene_access: true },
    ghost: { working_directory: "/tmp", scene_access: true, cross_instance_visibility: "hidden" }, beta: { working_directory: "/tmp" },
  };
  it("the switch is off on upload and a PUT turns it on; only then do the room's agents' times reach the session, never a text", async () => {
    const f = await fleet(instances);
    try {
      const alice = f.session("admin", { adapterId: "dc", userId: "1" });
      const up = body(await raw(f.port, "POST", "/ui/scenes", alice.write, JSON.stringify({ name: "Room", html: "<p>x</p>", manifest: MANIFEST })));
      expect(up.signals).toBe(false);
      const sid = body(await raw(f.port, "POST", "/ui/scene-sessions", alice.write, JSON.stringify({ scene: up.id, boot: BOOT, members: ["alpha", "gamma", "ghost", "beta"] }))).session;
      const say = () => {
        f.fm.emitSseEvent("message", { instance: "alpha", role: "user", text: "a secret question", sender: "someone", ts: new Date().toISOString() });
        f.fm.emitSseEvent("message", { instance: "ghost", role: "user", text: "hidden", sender: "someone", ts: new Date().toISOString() });
        f.fm.publishTraffic({ kind: "fleet_inbound", sourceInstance: "alpha", targetInstance: "gamma", state: "queued", deliveryId: `d-${Math.random()}`, operationId: "o", payload: { text: "the task text" } });
        f.fm.publishTraffic({ kind: "fleet_inbound", sourceInstance: "alpha", targetInstance: "ghost", state: "queued", deliveryId: `d-${Math.random()}`, operationId: "o", payload: {} });
      };
      say();
      expect(body(await raw(f.port, "GET", `/ui/scene-sessions/${sid}/events?after=0`, alice.read)).events).toEqual([]);
      const bad = await raw(f.port, "PUT", `/ui/scenes/${up.id}/settings`, alice.write, JSON.stringify({ signals: "on" }));
      expect([bad.status, body(bad).error]).toEqual([400, "scene_signals"]);
      const on = await raw(f.port, "PUT", `/ui/scenes/${up.id}/settings`, alice.write, JSON.stringify({ signals: true }));
      expect(body(on)).toMatchObject({ signals: true, actions: false });
      say();
      const ev = await raw(f.port, "GET", `/ui/scene-sessions/${sid}/events?after=0`, alice.read);
      const got = body(ev).events as Array<Record<string, unknown>>;
      expect(got.map(e => [e.type, e.agent ?? `${e.from}>${e.to}`])).toEqual([["heard", "alpha"], ["traffic", "alpha>gamma"]]);
      expect(Object.keys(got[0]!).sort()).toEqual(["agent", "at", "n", "type"]);
      expect(Object.keys(got[1]!).sort()).toEqual(["at", "from", "kind", "n", "state", "to", "type"]);
      expect(ev.body).not.toMatch(/secret|task text|hidden|ghost/);
    } finally { await f.stop(); }
  }, 30_000);
});

describe("Use the current versions over HTTP (#4567)", () => {
  async function withSets() {
    const f = await fleet();
    const { PackSetStore } = await import("../src/web-office-pack-sets.js");
    const rec = (id: string, sha: string, files: string[]) => ({ version: 1, id, name: id.toUpperCase(), sha, bytes: files.length, uploaded_at: 0, by: "x", manifest: {},
      files: Object.fromEntries(files.map(n => [n, { id: n, bytes: 1, width: 1, height: 1 }])) });
    const packs = new Map<string, ReturnType<typeof rec>>([["shared", rec("shared", "s1", ["bg.png"])], ["mina", rec("mina", "m1", ["mina.png"])], ["bo", rec("bo", "b1", ["bo.png"])]]);
    const dir = mkdtempSync(join(tmpdir(), "agend-repin-http-")); dirs.push(dir);
    f.fm.packSetsInstance = new PackSetStore({ dir, records: () => ({ packs: [...packs.values()] as never, readable: true }), picture: () => null });
    return { ...f, packs, rec };
  }
  it("offers only admitted members and pinned pack names with extended startup enabled", async () => {
    const f = await withSets();
    try {
      const admin = f.session("admin", { adapterId: "dc", userId: "1" });
      const post = (path: string, data: object) => raw(f.port, "POST", path, admin.write, JSON.stringify(data));
      await post("/ui/office-pack-sets", { id: "example", name: "Example",
        members: [{ pack: "shared", sha: "s1" }, { pack: "mina", sha: "m1" }] });
      const id = body(await post("/ui/scenes", { name: "Room", html: "<p>Example</p>", manifest: MANIFEST })).id;
      const legacy = body(await post("/ui/scene-sessions", { scene: id, boot: BOOT, members: ["alpha"] }));
      expect(legacy).not.toHaveProperty("pack");
      expect(legacy).not.toHaveProperty("members");
      const settings = await raw(f.port, "PUT", `/ui/scenes/${id}/settings`, admin.write,
        JSON.stringify({ packSet: "example", features: { startupContext: true } }));
      expect(settings.status).toBe(200);
      f.packs.set("mina", f.rec("mina", "m2", ["changed.webp"]));
      const current = body(await post("/ui/scene-sessions", { scene: id, boot: BOOT, members: ["alpha", "unknown"] }));
      expect(current).toMatchObject({ pack: { id: "shared", files: ["bg.png"] }, members: ["alpha"] });
    } finally { await f.stop(); }
  }, 30_000);
  it("GET names the changed and deleted members; POST needs the exact confirmation (409), then re-pins; deleted stays; a read session cannot", async () => {
    const f = await withSets();
    try {
      const admin = f.session("admin", { adapterId: "dc", userId: "1" });
      const save = await raw(f.port, "POST", "/ui/office-pack-sets", admin.write, JSON.stringify({ id: "class-a", name: "Class A", members: [{ pack: "shared", sha: "s1" }, { pack: "mina", sha: "m1" }, { pack: "bo", sha: "b1" }] }));
      expect(save.status).toBe(200);
      f.packs.set("mina", f.rec("mina", "m2", ["mina.png"]));
      f.packs.delete("bo");
      const plan = body(await raw(f.port, "GET", "/ui/office-pack-sets/class-a/repin", admin.read));
      expect(plan).toEqual({ changed: [{ pack: "mina", name: "MINA", from: "m1", to: "m2" }], deleted: ["bo"] });
      expect((await raw(f.port, "GET", "/ui/office-pack-sets/nope/repin", admin.read)).status).toBe(404);
      const unconfirmed = await raw(f.port, "POST", "/ui/office-pack-sets/class-a/repin", admin.write, "{}");
      expect([unconfirmed.status, body(unconfirmed).error, body(unconfirmed).deleted]).toEqual([409, "confirm", ["bo"]]);
      expect((await raw(f.port, "POST", "/ui/office-pack-sets/class-a/repin", f.session("read").write, JSON.stringify({ confirm: [{ pack: "mina", sha: "m2" }] }))).status).toBe(403);
      // Without the session's CSRF value and origin (a cross-site post riding the cookie): refused, nothing moves.
      expect((await raw(f.port, "POST", "/ui/office-pack-sets/class-a/repin", { ...admin.read, "content-type": "application/json" }, JSON.stringify({ confirm: [{ pack: "mina", sha: "m2" }] }))).status).toBe(403);
      const ok = await raw(f.port, "POST", "/ui/office-pack-sets/class-a/repin", admin.write, JSON.stringify({ confirm: [{ pack: "mina", sha: "m2" }] }));
      expect([ok.status, body(ok).deleted]).toEqual([200, ["bo"]]);
      expect(body(ok).set.members).toEqual([{ pack: "shared", sha: "s1" }, { pack: "mina", sha: "m2" }, { pack: "bo", sha: "b1" }]);
      const again = await raw(f.port, "POST", "/ui/office-pack-sets/class-a/repin", admin.write, JSON.stringify({ confirm: [] }));
      expect([again.status, body(again).error]).toEqual([409, "nothing_to_repin"]);
      expect(body(again).message).toMatch(/"bo"/);
    } finally { await f.stop(); }
  }, 30_000);
  it("a re-pin that breaks a save rule is refused (400) and the same write rate limit applies", async () => {
    const f = await withSets();
    try {
      const admin = f.session("admin", { adapterId: "dc", userId: "1" });
      await raw(f.port, "POST", "/ui/office-pack-sets", admin.write, JSON.stringify({ id: "class-a", name: "Class A", members: [{ pack: "shared", sha: "s1" }, { pack: "mina", sha: "m1" }] }));
      f.packs.set("mina", f.rec("mina", "m2", ["bg.png"]));
      const clash = await raw(f.port, "POST", "/ui/office-pack-sets/class-a/repin", admin.write, JSON.stringify({ confirm: [{ pack: "mina", sha: "m2" }] }));
      expect([clash.status, body(clash).error]).toEqual([400, "file_name"]);
      expect(body(await raw(f.port, "GET", "/ui/office-pack-sets", admin.read)).sets[0].members[1]).toEqual({ pack: "mina", sha: "m1" });
      vi.spyOn(f.fm.officeSkinWrites, "check").mockReturnValue({ ok: false, retry_after_s: 7 });
      const limited = await raw(f.port, "POST", "/ui/office-pack-sets/class-a/repin", admin.write, JSON.stringify({ confirm: [{ pack: "mina", sha: "m2" }] }));
      expect([limited.status, body(limited).error, limited.headers["retry-after"]]).toEqual([429, "skins_rate_limited", "7"]);
    } finally { await f.stop(); }
  }, 30_000);
});

describe("opt-in scene action extensions over HTTP", () => {
  it("applies each setting separately and rejects foreign or revoked event acknowledgments", async () => {
    const f = await fleet();
    try {
      const owner = f.session("admin", { adapterId: "dc", userId: "1" });
      const other = f.session("admin", { adapterId: "dc", userId: "2" });
      const manifest = { ...MANIFEST, events: [{ id: "ready", values: ["card"] }] };
      const invoke = (method: string, path: string, data: unknown, caller = owner) =>
        raw(f.port, method, path, caller.write, JSON.stringify(data));
      const uploaded = body(await invoke("POST", "/ui/scenes", {
        name: "Example", html: "<p>Example</p>", manifest, stateBytes: 32768, features: { sceneEvents: true },
      }));
      expect(uploaded).not.toHaveProperty("stateBytes");
      expect(uploaded).not.toHaveProperty("features");
      const settings = `/ui/scenes/${uploaded.id}/settings`;
      for (const feature of ["actionReceipt", "liveActionState", "actionCancel", "arrayParams", "expandedEnums", "objectState", "durationParam", "sceneEvents", "talkCharacter"]) {
        expect(body(await invoke("PUT", settings, { features: { [feature]: true } })).features).toEqual({ [feature]: true });
        expect(body(await invoke("PUT", settings, { features: { [feature]: false } }))).not.toHaveProperty("features");
      }
      expect((await invoke("PUT", settings, { stateBytes: 32768 }, other)).status).toBe(404);
      expect(body(await invoke("PUT", settings, { stateBytes: 32768 })).stateBytes).toBe(32768);
      const opened = body(await invoke("POST", "/ui/scene-sessions", { scene: uploaded.id, boot: BOOT, members: ["alpha"] }));
      expect(opened.scene.stateBytes).toBe(32768);
      const path = `/ui/scene-sessions/${opened.session}/event`;
      const event = { id: "alpha", event: "ready", period: "game/2026-12-07", value: "card" };
      expect((await invoke("POST", path, event)).status).toBe(409);
      await invoke("PUT", settings, { features: { sceneEvents: true } });
      expect((await invoke("POST", path, event, other)).status).toBe(409);
      expect((await invoke("POST", path, event)).status).toBe(200);
      f.fm.fleetConfig.instances.alpha.scene_access = false;
      expect((await invoke("POST", path, event)).status).toBe(409);
    } finally { await f.stop(); }
  }, 30_000);
});

describe("scene split assets and private catalog", () => {
  const asset = "ui/atlas.png";
  const marker = "meta/build-0123456789abcdef.png";
  const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO9ZeLkAAAAASUVORK5CYII=";
  const bundle = { manifest: { format: 1, id: "example-common", characters: { default: {
    idle: { src: asset, frames: 1, w: 1, h: 1, row: 0, col: 0, fps: 0 },
    stand: { src: marker, frames: 1, w: 1, h: 1, row: 0, col: 0, fps: 0 },
  } } }, files: { [asset]: pixel, [marker]: pixel } };

  function markup(sha: string, catalog = false, files = [asset, marker]) {
    return `<script id="content" type="application/json">${JSON.stringify({ artwork: { packId: "example-common",
      atlas: asset, versionTag: marker, files, packageSet: { ...(catalog ? { version: 2 } : {}), legacyId: "example",
        members: [{ id: "example-common", label: "Shared", sha, versionTag: marker, files }] } } })}</script>`;
  }

  it.each([false, true])("serves only the selected Office member's font (multiPack=%s)", async multiPack => {
    const f = await fleet();
    try {
      const alice = f.session("admin", { adapterId: "dc", userId: "1" });
      const invoke = (method: string, path: string, data?: unknown) =>
        raw(f.port, method, path, method === "GET" ? alice.read : alice.write, data === undefined ? undefined : JSON.stringify(data));
      const fontFile = "fonts/title.woff2";
      const files = { ...bundle.files, [fontFile]: readFileSync("src/ui/shared/fonts/inter.woff2").toString("base64") };
      const saved = f.fm.officeSkins.add({ ...bundle, files, fontFile }, "test");
      const sha = saved.pack.sha;
      expect(f.fm.packSets.put({ id: "example", name: "Example", members: [{ pack: "example-common", sha }] }).ok).toBe(true);
      const html = markup(sha, false, Object.keys(files));
      const path = "/ui/scenes/" + body(await invoke("POST", "/ui/scenes", { html, manifest: {}, name: "Room" })).id;
      const version = body(await invoke("GET", path)).sha256;
      const base = path + "/asset?name=" + encodeURIComponent(fontFile) + (multiPack ? "&v=" + version : "");
      const url = base + "&kind=font";
      expect((await invoke("GET", url)).status).toBe(404);
      await invoke("PUT", path + "/settings", multiPack ? { features: { multiPack: true } } : { packSet: "example" });
      const served = await invoke("GET", url);
      expect(served.status).toBe(200);
      expect(served.headers["content-type"]).toBe("font/woff2");
      expect(served.headers["x-content-type-options"]).toBe("nosniff");
      expect(served.headers["content-security-policy"]).toContain("sandbox");
      expect(served.body.startsWith("wOF2")).toBe(true);
      expect((await invoke("GET", base)).status).toBe(404);
      expect((await invoke("GET", url.replace(encodeURIComponent(fontFile), encodeURIComponent(asset)))).status).toBe(404);
      if (multiPack) expect((await invoke("GET", url.replace(version, "old"))).status).toBe(409);
      f.fm.officeSkins.remove("example-common");
      const changed = Buffer.from(files[fontFile], "base64");
      changed[50] = changed[50]! ^ 1;
      const replaced = f.fm.officeSkins.add({ ...bundle, files: { ...files, [fontFile]: changed.toString("base64") }, fontFile }, "test");
      expect(replaced.ok).toBe(true);
      expect(replaced.pack.sha).not.toBe(sha);
      expect((await invoke("GET", url)).status).toBe(404);
    } finally { await f.stop(); }
  });

  it("serves a private font only on the owner’s current pinned scene and only as a font", async () => {
    const f = await fleet();
    try {
      const alice = f.session("admin", { adapterId: "dc", userId: "1" });
      const bob = f.session("admin", { adapterId: "dc", userId: "2" });
      const invoke = (method: string, path: string, data?: unknown, who = alice) =>
        raw(f.port, method, path, method === "GET" ? who.read : who.write, data === undefined ? undefined : JSON.stringify(data));
      const fontFile = "fonts/title.woff2";
      const files = { ...bundle.files, [fontFile]: readFileSync("src/ui/shared/fonts/inter.woff2").toString("base64") };
      const upload = { ...bundle, files, fontFile };
      expect(f.fm.officeSkins.add(upload, "test").ok).toBe(true);
      const create = async (sha: string) => {
        const html = markup(sha, true, Object.keys(files));
        const path = "/ui/scenes/" + body(await invoke("POST", "/ui/scenes", { html, manifest: {}, name: "Room" })).id;
        await invoke("PUT", path + "/settings", { features: { assetCatalog: true } });
        return path;
      };
      const put = (path: string) => invoke("POST", path + "/asset-library", upload);
      const seed = await create("0".repeat(32));
      const sha = body(await put(seed)).sha;
      expect(sha).toMatch(/^[0-9a-f]{32}$/);
      const path = await create(sha);
      const version = body(await invoke("GET", path)).sha256;
      const base = path + "/asset?name=" + encodeURIComponent(fontFile);
      const url = base + "&kind=font&v=" + version;
      expect((await invoke("GET", url)).status).toBe(404);
      expect((await put(path)).status).toBe(200);
      expect((await invoke("GET", base + "&kind=font")).status).toBe(409);
      expect((await invoke("GET", base + "&v=" + version)).status).toBe(404);
      expect((await invoke("GET", url, undefined, bob)).status).toBe(404);
      const served = await invoke("GET", url);
      expect(served.status).toBe(200);
      expect(served.headers["content-type"]).toBe("font/woff2");
      expect(served.headers["x-content-type-options"]).toBe("nosniff");
      expect(served.body.startsWith("wOF2")).toBe(true);
      await invoke("PUT", path + "/settings", { features: { assetCatalog: false } });
      expect((await invoke("GET", url)).status).toBe(404);
    } finally { await f.stop(); }
  });

  it("separates all-off, fleet suite and owner-only catalog while preserving pinned bytes", async () => {
    const f = await fleet();
    try {
      const alice = f.session("admin", { adapterId: "dc", userId: "1" });
      const bob = f.session("admin", { adapterId: "dc", userId: "2" });
      const invoke = (method: string, path: string, data?: unknown, who = alice) =>
        raw(f.port, method, path, method === "GET" ? who.read : who.write, data === undefined ? undefined : JSON.stringify(data));
      const pack = f.fm.officeSkins.add(bundle, "test");
      expect(pack.ok).toBe(true);
      const sha = pack.pack.sha;
      const upload = async (catalog: boolean) => {
        const r = await invoke("POST", "/ui/scenes", { html: markup(sha, catalog), manifest: {}, name: "Room", features: { assetCatalog: true } });
        expect(r.status).toBe(200);
        expect(body(r)).not.toHaveProperty("features");
        return `/ui/scenes/${body(r).id}`;
      };
      const open = async (scene: string) => body(await invoke("POST", "/ui/scene-sessions", { scene: scene.split("/").at(-1), boot: BOOT, members: ["alpha"] }));
      const legacy = await upload(false);
      const catalog = await upload(true);
      const lib = catalog + "/asset-library";
      const sceneVersion = body(await invoke("GET", legacy)).sha256;
      const catalogVersion = body(await invoke("GET", catalog)).sha256;
      const url = (scene: string, name = asset) => scene + "/asset?name=" + encodeURIComponent(name) +
        "&v=" + (scene === legacy ? sceneVersion : catalogVersion);
      expect(await open(legacy)).not.toHaveProperty("pack");
      expect((await invoke("GET", url(legacy))).status).toBe(404);
      expect((await invoke("POST", lib, bundle)).status).toBe(404);
      await invoke("PUT", legacy + "/settings", { features: { multiPack: true } });
      expect((await open(legacy)).pack).toEqual({ id: "example-common", files: [asset, marker], missing: [] });
      expect((await invoke("GET", url(legacy))).status).toBe(200);
      await invoke("PUT", catalog + "/settings", { features: { multiPack: true } });
      expect((await open(catalog)).pack).toBeNull();
      await invoke("PUT", catalog + "/settings", { features: { multiPack: false, assetCatalog: true } });
      expect((await open(catalog)).pack.files).toEqual([]);
      expect((await invoke("POST", lib, bundle, bob)).status).toBe(404);
      const inserted = await invoke("POST", lib, bundle);
      expect(body(inserted)).toMatchObject({ id: "example-common", sha });
      expect((await open(catalog)).pack).toEqual({ id: "example-common", files: [asset, marker], missing: [] });
      const served = await invoke("GET", url(catalog));
      expect(served.status).toBe(200);
      expect(served.headers["content-type"]).toBe("image/png");
      expect((await invoke("GET", url(catalog), undefined, bob)).status).toBe(404);
      expect((await invoke("GET", lib, undefined, bob)).status).toBe(404);
      expect((await invoke("GET", url(catalog, "../../outside.png"))).status).toBe(404);
      expect((await invoke("GET", url(catalog).replace(catalogVersion, sceneVersion))).status).toBe(409);
      expect((await invoke("DELETE", `${lib}/example-common/${sha}`, undefined, bob)).status).toBe(404);
      f.fm.officeSkins.remove("example-common");
      expect((await invoke("GET", url(legacy))).status).toBe(404);
      expect((await invoke("GET", url(catalog))).status).toBe(200);
      expect((await invoke("DELETE", `${lib}/example-common/${sha}`)).status).toBe(200);
      expect(body(await invoke("GET", url(catalog)))).toMatchObject({ error: "unavailable", missing: "Shared" });
      await invoke("PUT", catalog + "/settings", { features: { assetCatalog: false } });
      expect(await open(catalog)).not.toHaveProperty("pack");
    } finally { await f.stop(); }
  }, 30_000);
});

describe("scene dialogue admission", () => {
  it("requires the current signed-in room, the exact agent, and its enabled mode", async () => {
    const f = await fleet();
    try {
      const alice = f.session("admin", { adapterId: "dc", userId: "1" });
      const bob = f.session("admin", { adapterId: "dc", userId: "2" });
      const invoke = (path: string, data: unknown, who = alice, method = "POST") =>
        raw(f.port, method, path, who.write, JSON.stringify(data));
      const uploaded = body(await invoke("/ui/scenes", { name: "Dialog", html: "<p>Dialog</p>", manifest: MANIFEST }));
      const settings = `/ui/scenes/${uploaded.id}/settings`;
      await invoke(settings, { features: { talkPhone: true } }, alice, "PUT");
      const opened = body(await invoke("/ui/scene-sessions", { scene: uploaded.id, boot: BOOT, members: ["alpha", "beta"] }));
      expect(opened.members).toEqual(["alpha"]);
      expect(opened.roster.map((member: { id: string }) => member.id)).toEqual(["alpha"]);
      const path = `/ui/scene-sessions/${opened.session}/dialogue`;
      expect((await invoke(path, { agent:"alpha", mode:"phone" })).status).toBe(200);
      for (const mode of ["face", "unknown"]) expect((await invoke(path, { agent:"alpha", mode })).status).toBe(403);
      expect((await invoke(path, { agent:"beta", mode:"phone" })).status).toBe(403);
      expect((await invoke(path, { agent:"alpha", mode:"phone" }, bob)).status).toBe(403);
      await invoke(settings, { features: { talkPhone: false, talkDock: true } }, alice, "PUT");
      expect((await invoke(path, { agent:"alpha", mode:"phone" })).status).toBe(403);
      expect((await invoke(path, { agent:"alpha", mode:"face" })).status).toBe(200);
      f.fm.fleetConfig.instances.alpha.scene_access = false;
      expect((await invoke(path, { agent:"alpha", mode:"face" })).status).toBe(403);
    } finally { await f.stop(); }
  }, 30_000);
});

describe("a conversation with one of an agent's characters (talkCharacter, off by default)", () => {
  const CAST = { ...MANIFEST, characters: [{ id: "clerk", label: "Shop clerk" }, { id: "guard", label: "Gate guard" }] };
  const drawing = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");

  it.each([
    { mode: "the same character", talkCharacter: true },
    { mode: "talkCharacter off", talkCharacter: false },
  ])("refuses a photo during an active turn with $mode, then accepts it when idle", async ({ talkCharacter }) => {
    const f = await fleet();
    try {
      const alice = f.session("admin", { adapterId: "dc", userId: "1" });
      const delivered: unknown[] = [];
      f.fm.instanceIpcClients.set("alpha", { connected: true, send: (m: unknown) => { delivered.push(m); return true; } });
      const invoke = (method: string, path: string, data: unknown) => raw(f.port, method, path, alice.write, JSON.stringify(data));
      const market = body(await invoke("POST", "/ui/scenes", { name: "Market", html: "<p>Market</p>", manifest: CAST }));
      const settings = await invoke("PUT", `/ui/scenes/${market.id}/settings`, { features: { talkDock: true, talkCharacter } });
      expect(settings.status, settings.body).toBe(200);
      const { session } = body(await invoke("POST", "/ui/scene-sessions", { scene: market.id, boot: BOOT, members: ["alpha"] }));
      const scene = talkCharacter ? { session, character: "clerk" } : { session };
      const first = await invoke("POST", "/ui/send", { instance: "alpha", message: "price?", scene });
      expect(first.status, first.body).toBe(200);
      const turn = { messageId: body(first).messageId, generation: 1, serial: 1 };
      f.fm.daemons.set("alpha", { scenePersonTurn: () => turn });
      expect(f.fm.sceneTurnCharacter("alpha")).toBe(talkCharacter ? "clerk" : null);

      const upload = await raw(f.port, "POST", "/ui/upload?instance=alpha", { ...alice.write, "content-type": "image/png",
        "x-agend-filename": "drawing.png", "content-length": String(drawing.length) }, drawing);
      expect(upload.status, upload.body).toBe(200);
      const send = () => invoke("POST", "/ui/send", { instance: "alpha", message: "", attachments: [body(upload).id], scene });
      const before = delivered.length;
      const busy = await send();
      expect([busy.status, body(busy).error]).toEqual([409, "character_busy"]);
      expect(delivered).toHaveLength(before);
      expect(f.fm.webChatHistory.list("alpha", 10).at(-1)?.messageId).toBe(turn.messageId);

      f.fm.daemons.delete("alpha");
      const idle = await send();
      expect(idle.status, idle.body).toBe(200);
      expect(delivered).toHaveLength(before + 1);
    } finally { await f.stop(); }
  });

  it("sends only chat photos from a live dialogue, under the selected character", async () => {
    const f = await fleet();
    try {
      const alice = f.session("admin", { adapterId: "dc", userId: "1" });
      const delivered: any[] = [];
      f.fm.instanceIpcClients.set("alpha", { connected: true, send: (m: any) => { delivered.push(m); return true; } });
      const invoke = (method: string, path: string, data: unknown) => raw(f.port, method, path, alice.write, JSON.stringify(data));
      const scene = body(await invoke("POST", "/ui/scenes", { name: "Market", html: "<p>Market</p>", manifest: CAST }));
      await invoke("PUT", `/ui/scenes/${scene.id}/settings`, { features: { talkDock: true, talkCharacter: true } });
      const session = body(await invoke("POST", "/ui/scene-sessions", { scene: scene.id, boot: BOOT, members: ["alpha"] })).session;
      const upload = async (data: Buffer) => {
        const result = await raw(f.port, "POST", "/ui/upload?instance=alpha", { ...alice.write, "content-type": "image/png",
          "x-agend-filename": "drawing.png", "content-length": String(data.length) }, data);
        expect(result.status, result.body).toBe(200);
        return body(result).id;
      };
      const photo = await upload(drawing);
      const doc = await upload(Buffer.from("not a picture"));
      const send = (attachments: string[], extra = {}) => invoke("POST", "/ui/send", { instance: "alpha", message: "",
        attachments, scene: { session, character: "clerk", ...extra } });
      expect((await send([photo], { interaction: "pat" })).status).toBe(400);
      expect((await send([photo], { character: "unknown" })).status).toBe(400);
      f.fm.daemons.set("alpha", { scenePersonTurn: () => ({ messageId: "busy", generation: 1, serial: 1 }) });
      expect((await send([photo])).status).toBe(409);
      f.fm.daemons.delete("alpha");
      expect((await send([photo, doc])).status).toBe(400);
      expect(delivered).toHaveLength(0);
      const result = await send([photo]);
      expect(result.status, result.body).toBe(200);
      expect(delivered.at(-1).content).toContain("Shop clerk");
      expect(delivered.at(-1).content).toContain("[📷 Image:");
      expect(f.fm.webChatHistory.list("alpha", 10).at(-1)).toMatchObject({ role: "user", character: "clerk", attachments: [{ kind: "photo", id: photo }] });
      expect((await send([photo])).status).toBe(400);
    } finally { await f.stop(); }
  });

  it("off: a send or dialogue naming a character is refused and a plain send is as before; on: the agent is told the character and both sides of its turn keep it", async () => {
    const f = await fleet();
    try {
      const alice = f.session("admin", { adapterId: "dc", userId: "1" });
      const delivered: any[] = [];
      f.fm.instanceIpcClients.set("alpha", { connected: true, send: (m: any) => { delivered.push(m); return true; } });
      const invoke = (method: string, path: string, data: unknown) => raw(f.port, method, path, alice.write, JSON.stringify(data));
      const uploaded = body(await invoke("POST", "/ui/scenes", { name: "Market", html: "<p>Market</p>", manifest: CAST }));
      expect(uploaded.manifest.characters).toEqual(CAST.characters);
      const settings = `/ui/scenes/${uploaded.id}/settings`;
      await invoke("PUT", settings, { features: { talkPhone: true } });
      const sid = body(await invoke("POST", "/ui/scene-sessions", { scene: uploaded.id, boot: BOOT, members: ["alpha"] })).session;
      const dialogue = `/ui/scene-sessions/${sid}/dialogue`;
      const send = (scene: Record<string, unknown>, message = "hello") => invoke("POST", "/ui/send", { instance: "alpha", message, scene: { session: sid, ...scene } });
      const lastText = () => String(delivered.at(-1)?.content);

      // Off: as before — no character anywhere, and one named is refused before anything is sent or counted.
      expect((await invoke("POST", dialogue, { agent: "alpha", mode: "phone", character: "clerk" })).status).toBe(403);
      expect((await invoke("POST", dialogue, { agent: "alpha", mode: "phone" })).status).toBe(200);
      const refused = await send({ character: "clerk" });
      expect([refused.status, body(refused).error]).toEqual([400, "character"]);
      expect(delivered).toHaveLength(0);
      const plain = await send({});
      expect(plain.status, plain.body).toBe(200);
      expect(lastText()).toContain('[App origin: Test Room "Market". ');
      expect(lastText()).not.toContain("character");
      expect(f.fm.webChatHistory.list("alpha", 10).at(-1)).not.toHaveProperty("character");

      // On: a declared character only; the agent is told whom the person talks to; the row keeps its id.
      await invoke("PUT", settings, { features: { talkCharacter: true } });
      expect((await invoke("POST", dialogue, { agent: "alpha", mode: "phone", character: "clerk" })).status).toBe(200);
      expect((await invoke("POST", dialogue, { agent: "alpha", mode: "phone", character: "thief" })).status).toBe(403);
      const unknown = await send({ character: "thief" });
      expect([unknown.status, body(unknown).error]).toEqual([400, "character"]);
      const toClerk = await send({ character: "clerk" }, "how much is bread?");
      expect(toClerk.status, toClerk.body).toBe(200);
      expect(lastText()).toContain('[App origin: Test Room "Market", talking to "Shop clerk" (a character you play there). ');
      const row = f.fm.webChatHistory.list("alpha", 10).at(-1);
      expect(row).toMatchObject({ role: "user", text: "how much is bread?", character: "clerk" });
      const history = body(await raw(f.port, "GET", "/ui/history?instance=alpha&limit=10", alice.read));
      expect(history.messages.at(-1)).toMatchObject({ character: "clerk" });

      // The agent's reply in the turn that message started is the clerk's too; a reply in no such turn is nobody's.
      const turn = { messageId: body(toClerk).messageId, generation: 1, serial: 1 };
      f.fm.daemons.set("alpha", { scenePersonTurn: () => turn });
      await f.fm.afterReplyRouted("alpha", { text: "Two coins." });
      expect(f.fm.webChatHistory.list("alpha", 10).at(-1)).toMatchObject({ role: "agent", text: "Two coins.", character: "clerk" });
      f.fm.daemons.set("alpha", { scenePersonTurn: () => null });
      await f.fm.afterReplyRouted("alpha", { text: "Anything else?" });
      expect(f.fm.webChatHistory.list("alpha", 10).at(-1)).not.toHaveProperty("character");
      f.fm.daemons.delete("alpha");

      // Switched off again: as before.
      await invoke("PUT", settings, { features: { talkCharacter: false } });
      expect((await send({ character: "clerk" })).status).toBe(400);
    } finally { await f.stop(); }
  }, 30_000);

  it("while a turn is open, a message or gesture to another character waits; a reply keeps its turn's (or what it quotes') character; a gesture's line names its character", async () => {
    const f = await fleet();
    try {
      const alice = f.session("admin", { adapterId: "dc", userId: "1" }), bob = f.session("admin", { adapterId: "dc", userId: "2" });
      const delivered: any[] = [];
      f.fm.instanceIpcClients.set("alpha", { connected: true, send: (m: any) => { delivered.push(m); return true; } });
      const invoke = (method: string, path: string, data: unknown, who = alice, extra: Record<string, string> = {}) =>
        raw(f.port, method, path, { ...who.write, ...extra }, JSON.stringify(data));
      const uploaded = body(await invoke("POST", "/ui/scenes", { name: "Market", html: "<p>Market</p>", manifest: CAST }));
      await invoke("PUT", `/ui/scenes/${uploaded.id}/settings`, { features: { talkPhone: true, talkCharacter: true } });
      const sid = body(await invoke("POST", "/ui/scene-sessions", { scene: uploaded.id, boot: BOOT, members: ["alpha"] })).session;
      const send = (scene: Record<string, unknown>, message = "hello", extra: Record<string, string> = {}) =>
        invoke("POST", "/ui/send", { instance: "alpha", message, scene: { session: sid, ...scene } }, alice, extra);
      const rows = () => f.fm.webChatHistory.list("alpha", 20);
      let turn: { messageId: string; generation: number; serial: number } | null = null;
      f.fm.daemons.set("alpha", { scenePersonTurn: () => turn });

      // "price?" to the clerk; the agent is still on it when the person opens the guard and says "halt".
      const price = await send({ character: "clerk" }, "price?");
      expect(price.status, price.body).toBe(200);
      turn = { messageId: body(price).messageId, generation: 1, serial: 1 };
      const sentBefore = delivered.length, rowsBefore = rows().length;
      for (const other of [{ character: "guard" }, {}]) {
        const busy = await send(other, "halt");
        expect([busy.status, body(busy).error]).toEqual([409, "character_busy"]);
      }
      const busyGesture = await send({ interaction: "pat", character: "guard" }, "", { "x-agend-scene-gesture": "1" });
      expect([busyGesture.status, body(busyGesture).error]).toEqual([409, "character_busy"]);
      expect([delivered.length, rows().length]).toEqual([sentBefore, rowsBefore]);   // nothing sent, nothing kept
      // The same character may go on; the reply to "price?" is the clerk's, never the guard's.
      expect((await send({ character: "clerk" }, "and milk?")).status).toBe(200);
      await f.fm.afterReplyRouted("alpha", { text: "Two coins." });
      expect(rows().at(-1)).toMatchObject({ role: "agent", text: "Two coins.", character: "clerk" });

      // The turn over, the guard is free; a gesture to the guard carries the guard, and its line names the guard.
      turn = null;
      const halt = await send({ character: "guard" }, "halt");
      expect(halt.status, halt.body).toBe(200);
      turn = { messageId: body(halt).messageId, generation: 2, serial: 2 };
      // A reply in the guard's turn that quotes the clerk's message is in the clerk's conversation.
      await f.fm.afterReplyRouted("alpha", { text: "Sorry, the bread is sold out.", reply_to: body(price).messageId });
      expect(rows().at(-1)).toMatchObject({ role: "agent", character: "clerk" });
      await f.fm.afterReplyRouted("alpha", { text: "Who goes there?" });
      expect(rows().at(-1)).toMatchObject({ role: "agent", character: "guard" });
      turn = null;
      const pat = await send({ interaction: "pat", character: "guard" }, "", { "x-agend-scene-gesture": "1" });
      expect(pat.status, pat.body).toBe(200);
      expect(String(delivered.at(-1)?.content)).toContain('talking to "Gate guard" (a character you play there), in-game gesture "Pat on the head"');
      expect(rows().at(-1)).toMatchObject({ role: "user", character: "guard" });
      const events = body(await raw(f.port, "GET", `/ui/scene-sessions/${sid}/events?after=0`, alice.read)).events as Array<Record<string, unknown>>;
      expect(events.filter(e => e.type === "line")).toEqual([expect.objectContaining({ agent: "alpha", gesture: "Pat on the head", messageId: body(pat).messageId, character: "guard" })]);

      // A character named in someone else's session, or in an ended one, is refused as an ended session (410).
      const bobs = await invoke("POST", "/ui/send", { instance: "alpha", message: "hi", scene: { session: sid, character: "clerk" } }, bob);
      expect([bobs.status, body(bobs).error]).toEqual([410, "session_ended"]);
      await invoke("POST", `/ui/scene-sessions/${sid}/close`, {});
      const ended = await send({ character: "clerk" });
      expect([ended.status, body(ended).error]).toEqual([410, "session_ended"]);
      f.fm.daemons.delete("alpha");
    } finally { await f.stop(); }
  }, 30_000);

  it("a manifest's characters are checked at upload", async () => {
    const f = await fleet();
    try {
      const alice = f.session("admin", { adapterId: "dc", userId: "1" });
      for (const characters of [[], [{ id: "Bad Id", label: "x" }], [{ id: "a", label: "<b>" }], [{ id: "a", label: "A" }, { id: "a", label: "B" }], [{ id: "a", label: "A", extra: 1 }]]) {
        const r = await raw(f.port, "POST", "/ui/scenes", alice.write, JSON.stringify({ name: "Room", html: "<p>x</p>", manifest: { ...MANIFEST, characters } }));
        expect([r.status, body(r).error]).toEqual([400, "scene_manifest"]);
      }
    } finally { await f.stop(); }
  }, 30_000);
});
