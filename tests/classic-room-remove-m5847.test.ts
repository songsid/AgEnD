/**
 * M-5847: a ClassicBot room's agent is not in fleet.yaml, so the dashboard can't delete, start or stop it. Its menu says how it is removed (/stop in the room)
 * instead of offering a Delete that fails; a write that fails after its confirmation says why on its card; and its chat is never kept in the browser (M-5444).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppPage } from "./helpers/app-harness.js";
import { FleetManager } from "../src/fleet-manager.js";
import { handleWebRequest } from "../src/web-api.js";
import { SettingsConfirmationStore } from "../src/settings-confirmation.js";
import { SettingsHttpConfirmation } from "../src/settings-http-confirmation.js";
import type { SubTopicRecord } from "../src/sub-topic.js";

const ROOM = "classic-demo", room = { name: ROOM, display_name: "Demo room", backend: "codex", status: "running", state: "idle", classic: true, tags: ["classic"] };
const agent = { name: "dev", backend: "codex", status: "running", state: "idle", tags: ["classic"] };   // a fleet.yaml agent may carry that tag too
let p: AppPage | undefined, confirm: any, h: any, settle: (n?: number) => Promise<void>; const undo: Array<() => void> = [];
afterEach(async () => { vi.useRealTimers(); confirm?.resetConfirmations(); confirm = undefined; if (p) { await p.unmount(); p.restore(); p = undefined; } for (const f of undo.splice(0)) f(); vi.unstubAllGlobals(); });
/** A page of its own for each test: the harness and the page's modules are loaded anew together, so they draw with the same Preact. */
const open = async () => { vi.resetModules(); const harness = await import("./helpers/app-harness.js"); ({ h, settle } = harness); p = harness.page({ url: `http://localhost/ui/chat/${ROOM}`, storage: { agend_tour_done: "1" } }); };

describe("the chat's menu", () => {
  it("offers a room Restart and how to remove it: no Delete, Start or Stop; a fleet agent keeps them, whatever its tags", async () => {
    await open(); const chat: any = await import("/ui/js/panel-chat.js" as string);
    const keys = (inst: any) => chat.chatAgentMenuItems({ name: inst.name, inst, wide: false, onDelete: vi.fn(), onPins: vi.fn() }).filter(Boolean).map((x: any) => x.key).filter((k: string) => /^(start|stop|restart|delete|removeRoom)$/.test(k));
    expect(keys(room)).toEqual(["restart", "removeRoom"]); expect(keys({ ...room, status: "stopped" })).toEqual(["restart", "removeRoom"]);
    expect(keys(agent)).toEqual(["restart", "stop", "delete"]); expect(keys({ ...agent, status: "stopped" })).toEqual(["start", "delete"]);
  });
  for (const [lang, says] of [["en", /ClassicBot admin sends \/stop in that room/], ["zh-TW", /ClassicBot 管理員在 Discord 或 Telegram 的那個房間輸入 \/stop/]] as const)
    it(`${lang}: the room's dialog names /stop and has nothing to confirm or send`, async () => {
      await open(); const fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) })); vi.stubGlobal("fetch", fetch);
      const i18n: any = await import("/assets/app-i18n.js" as string), chat: any = await import("/ui/js/panel-chat.js" as string), onClose = vi.fn(); i18n.setLang(lang, { store: false });
      await p!.mount(h(chat.DeleteDialog, { name: ROOM, inst: room, onClose })); await settle(5); const dialog = p!.root.querySelector("dialog") as any;
      expect(dialog.textContent).toMatch(says); expect(dialog.textContent).toContain("Demo room"); expect(dialog.querySelector("input, .btn-danger")).toBeNull();
      expect(fetch.mock.calls.filter(([u]: any) => String(u).includes("/ui/instances/"))).toEqual([]);
      dialog.querySelector(".btn").click(); expect(onClose).toHaveBeenCalled();
    });
});

describe("the server", () => {
  it("the status says which agents are ClassicBot rooms", () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-m5847-")); undo.push(() => rmSync(dir, { recursive: true, force: true }), () => vi.restoreAllMocks()); const fm = new FleetManager(dir);
    fm.fleetConfig = { defaults: { backend: "claude-code" }, instances: { dev: { working_directory: dir, tags: ["classic"] } } } as never;
    fm.classicChannels = { getAll: () => [{ instanceName: ROOM, channelId: "c1", name: "Demo", displayName: "Demo room" }], getChannelIdByInstance: () => undefined, getBackendByInstance: () => "claude-code", getModel: () => undefined } as never;
    vi.spyOn(fm, "getInstanceStatus").mockReturnValue("running");
    expect((fm.getUiStatus() as any).instances.map((i: any) => [i.name, i.classic])).toEqual([["dev", undefined], [ROOM, true]]);
  });
  it("and which sub-topics were opened from a room, also when the room is gone; never the room's own id", () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-m5847-")); undo.push(() => rmSync(dir, { recursive: true, force: true }), () => vi.restoreAllMocks()); const fm = new FleetManager(dir);
    const record: SubTopicRecord = { title: "Fix", started_by: "Ann", started_at: "2026-12-11T00:00:00.000Z", state: "open", folder: "folder" };
    fm.fleetConfig = { defaults: { backend: "claude-code" }, instances: { dev: { working_directory: dir }, "dev-sub1": { working_directory: dir, parent: "dev", sub_topic: record }, "room-sub1": { working_directory: dir, parent: ROOM, sub_topic: { ...record, room: "room-pin-1" } } } } as never;
    vi.spyOn(fm, "getInstanceStatus").mockReturnValue("running"); const rows = (fm.getUiStatus() as any).instances;
    expect(rows.map((i: any) => [i.name, i.sub_topic?.from_room])).toEqual([["dev", undefined], ["dev-sub1", undefined], ["room-sub1", true]]); expect(JSON.stringify(rows)).not.toContain("room-pin-1");
  });
  it("a delete that arrives all the same is refused with the way to do it, and the confirmed request keeps those words", async () => {
    const ctx: any = { fleetConfig: { instances: {} }, webToken: "t".repeat(48), logger: { info() {}, warn() {}, error() {} }, removeInstance: vi.fn(), classicRoomFor: (n: string) => (n === ROOM ? { name: ROOM } : null) };
    const store = new SettingsConfirmationStore({ audit: vi.fn() }); undo.push(() => store.close());
    const gate = new SettingsHttpConfirmation(store, { principal: () => ({ id: "b", label: "b", source: "web_session", current: () => true, localAdmin: () => true }), baseline: async () => ({ fingerprint: "f", config: { instances: {} }, classic: {} }), snapshot: () => ({}) } as any);
    const target = `/ui/instances/${ROOM}/delete`, held = await new Promise<any>((yes) => {
      const req: any = new EventEmitter(); Object.assign(req, { method: "POST", url: target, headers: { cookie: "x", "idempotency-key": "k" }, destroy() {} });
      const res: any = { setHeader() {}, once() {}, writeHead(s: number) { this.status = s; this.headersSent = true; }, end(b: string) { yes({ status: this.status, body: JSON.parse(b) }); } };
      gate.handle(req, res, new URL(target, "http://localhost"), (a, b, u) => handleWebRequest(a, b, u, ctx)); queueMicrotask(() => { req.emit("data", Buffer.from(JSON.stringify({ confirm: `delete ${ROOM}` }))); req.emit("end"); });
    });
    expect(held.status).toBe(202);
    const done: any = await store.decide(held.body.pending_change.id, "confirm", { label: "F", current: () => true });
    expect(done).toMatchObject({ state: "failed", outcome: { reason_code: "apply_failed", detail: `apply_rejected: ${ROOM} belongs to a ClassicBot room. To remove it, a ClassicBot admin sends /stop in that room.` } });
    expect(ctx.removeInstance).not.toHaveBeenCalled();
  });
});

describe("a confirmed change that could not be applied", () => {
  const show = async (outcome: any) => {
    await open(); vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }))); confirm = await import("/ui/js/settings-confirm.js" as string); const { PendingChanges } = await import("/assets/app-shell.js" as string);
    void confirm.track({ id: "a".repeat(32), state: "failed", remaining_ms: 0, summary: ["x: deleted"], outcome: { state: "failed", message: "Change could not be applied.", ...outcome } }, "Delete x");
    await p!.mount(h(PendingChanges, { inline: true })); await settle(5); return p!.root.querySelector(".pending-card") as any;
  };
  it("says why on its card, in the server's words and without its prefix", async () => {
    const card = await show({ reason_code: "apply_failed", detail: "apply_rejected: dev is busy" });
    expect(card.querySelector(".pending-ended").textContent).toBe("Change could not be applied."); expect(card.querySelector(".pending-reason").textContent).toBe("Reason: dev is busy");
  });
  it.each([[{ reason_code: "apply_failed", detail: "apply_rejected" }], [{ reason_code: "apply_failed" }], [{ reason_code: "fleet_stopped", detail: "x" }]])("shows no empty or second reason: %j", async (o) => { expect((await show(o)).querySelector(".pending-reason")).toBeNull(); });
});

describe("the copy of a chat kept in the browser (M-5444)", () => {
  const child = (name: string, parent: string, more = {}) => ({ name, backend: "codex", status: "running", state: "idle", parent, sub_topic: { title: "Fix", state: "open", ...more } });
  it("never holds a room's messages or its sub-topics', and one made before goes; an agent's own chat and sub-topics stay", async () => {
    await open(); const only = vi.fn(async (_names: Set<string>) => {}), write = vi.fn(async (_name: string) => {});
    vi.doMock("/assets/chat-copy.js", () => ({ openChatCopy: async () => ({ only, write, read: async () => null, close() {}, prune() {} }), dropChatCopy: async () => {}, lockOf: async () => ({}), takeChatCopyMark: () => ({ on: true, key: "k", mark: "0123456789abcdef" }) })); undo.push(() => vi.doUnmock("/assets/chat-copy.js"));
    const keep: any = await import("/ui/js/chat-copy-keep.js" as string), app: any = await import("/assets/app-store.js" as string), subs: Array<(n: string, k: string) => void> = [];
    keep.startChatCopy({ dataset: {} }); keep.keepChats({ subscribe: (f: any) => subs.push(f), settledMessages: () => [{ id: 1, text: "x" }] });
    app.applyStatus({ uptime: 1, connections: 0, instances: [agent, room, child("dev-sub1", "dev"), child("room-sub1", ROOM, { from_room: true })] }); await settle(5); expect([...only.mock.calls.at(-1)![0]]).toEqual(["dev", "dev-sub1"]);
    vi.useFakeTimers(); for (const f of subs) for (const n of ["dev", ROOM, "dev-sub1", "room-sub1"]) f(n, "msgs"); await vi.advanceTimersByTimeAsync(10_000); expect(write.mock.calls.map(([n]) => n)).toEqual(["dev", "dev-sub1"]);
  });

  /** The parts of IndexedDB the copy uses, for one database: opened with a newer version, it runs onupgradeneeded first. */
  const memoryDb = () => {
    const stores = new Map<string, Map<string, unknown>>(), state = { version: 0, stores }, later = (f: () => void) => setTimeout(f, 0);
    const ask = (get: () => unknown) => { const r: any = {}; queueMicrotask(() => { r.result = get(); r.onsuccess?.(); }); return r; };
    const objectStore = (n: string) => { const m = stores.get(n)!; return { get: (k: string) => ask(() => m.get(k)), put: (v: unknown, k: string) => void m.set(k, v), delete: (k: string) => void m.delete(k), clear: () => m.clear() }; };
    const db = { get objectStoreNames() { return [...stores.keys()]; }, deleteObjectStore: (n: string) => void stores.delete(n), createObjectStore: (n: string) => void stores.set(n, new Map()), close() {},
      transaction: () => { const tx: any = { objectStore }; later(() => tx.oncomplete?.()); return tx; } };
    return { state, open: (_name: string, version: number) => { const r: any = { result: db }; later(() => { if (version < state.version) { r.error = new Error("VersionError"); r.onerror?.(); return; } if (version > state.version) { r.onupgradeneeded?.(); state.version = version; } r.onsuccess?.(); }); return r; } };
  };
  /** The page as it opens on the room, with a copy of it written by a page of `version`; the server has not said yet which chats there are. */
  const visit = async (version: "this" | "before") => {
    await open(); const copy: any = await import("/assets/chat-copy.js" as string), idb = memoryDb(), sign = { on: true, key: Buffer.alloc(32, 7).toString("base64"), mark: "0123456789abcdef" }, at = new Date().toISOString();
    const opened = async () => copy.openChatCopy(sign, { store: await copy.openIndexedDb(idb) });
    const first = await opened(); await first.write(ROOM, [{ boot: "b0", id: 1, role: "user", sender: "Someone", text: "words of another person", ts: at }]); expect(await first.read(ROOM)).not.toBeNull(); first.close();
    if (version === "before") idb.state.version = 1;
    const app: any = await import("/assets/app-store.js" as string), chat: any = await import("/ui/js/panel-chat.js" as string), asked: string[] = [];
    const offline = async (u: string) => { asked.push(String(u)); throw new TypeError("offline"); }; vi.stubGlobal("fetch", offline);
    const now = await opened(); chat.boot({ stream: { on: () => () => {} }, boot: null, deps: { fetch: offline, chatCopy: { read: (n: string) => now.read(n) } } }); app.appStore.set({ ready: false, instances: [] });
    await p!.mount(h(chat.ChatPanel, { route: { panel: "chat", instance: ROOM }, navKey: `chat:${ROOM}|1` })); for (let i = 0; i < 10; i++) await settle(5);
    const before = (p!.root.textContent ?? "").includes("words of another person");
    app.applyStatus({ uptime: 1, connections: 0, instances: [room] }); for (let i = 0; i < 10; i++) await settle(5);
    return { before, after: (p!.root.textContent ?? "").includes("words of another person"), history: asked.some((u) => u.includes("/ui/history")), kept: await now.read(ROOM) };
  };
  it("a room's copy from before this version is gone before the first paint: not shown while the server hasn't answered, nor when its history can't be read", async () => {
    expect(await visit("before")).toEqual({ before: false, after: false, history: true, kept: null });
  });
  it("a copy of this version is still there at once, before the server has said which chats there are", async () => { expect((await visit("this")).before).toBe(true); });
});
