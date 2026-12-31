/**
 * S-1554: a Fleet that was connected to a Hub when its agents became able to read room history by default is told once, in
 * Needs you: who is told, what it says, and that one "Got it" (the page or a chat) puts it away for everybody.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { HUB_ROOM_HISTORY_NOTICE_FILE, HubRoomHistoryNotice } from "../src/hub-room-history-notice.js";
import { FleetManager } from "../src/fleet-manager.js";
import * as pairing from "../src/hub/member/pairing-api.js";
import { setLocale, t } from "../src/locale.js";
import { deriveNeedsYou, HUB_ROOM_HISTORY_ITEM } from "../src/needs-you.js";
import { NeedsYouHub, type NeedsYouHubContext } from "../src/needs-you-hub.js";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

vi.mock("../src/hub/member/pairing-api.js", async actual => ({ ...await actual<object>(), currentBinding: vi.fn(() => null) }));
const binding = vi.mocked(pairing.currentBinding);
const dirs: string[] = []; const scratch = () => { const d = mkdtempSync(join(tmpdir(), "room-history-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); setLocale("en"); binding.mockReset(); binding.mockReturnValue(null); });
const member = (more = {}) => ({ hub_member: { enabled: true, ...more } }), ON = member();
const TEXT = { en: ["Hub room history", "Agents on this Fleet can now read earlier text messages in the Hub rooms they belong to. When they answer a question in a room, they read only that room. This is now on by default. To turn it off, go to Settings → Hub → Let agents read Hub room history.", "Open Settings", "Got it"],
  "zh-TW": ["Hub 房間歷史", "這個 Fleet 的 Agent 現在可以讀取自己所在 Hub 房間較早的文字訊息。回答房間裡的提問時，只會讀那個房間。這項功能現在預設開啟。如果要關閉，請到「設定 → Hub → 允許 Agent 讀取 Hub 房間歷史」。", "開啟設定", "知道了"] } as const;

describe("who is told", () => {
  it.each([["connected, and nobody set the switch", ON, true, false, true], ["not connected", ON, false, false, false], ["agents could read it before", ON, true, true, false],
    ["already turned off", member({ room_history: false }), true, false, false], ["already turned on", member({ room_history: true }), true, false, false], ["no Hub at all", {}, false, false, false]])(
    "%s", (_, raw, connected, couldRead, told) => {
      const dir = scratch(), n = new HubRoomHistoryNotice(dir, () => 7); expect(n.settled).toBe(false); expect(n.item(raw)).toBeNull();
      n.settle(raw, connected, couldRead); expect(n.item(raw)).toEqual(told ? { since: 7 } : null); expect(n.settled).toBe(true);
      expect(statSync(join(dir, HUB_ROOM_HISTORY_NOTICE_FILE)).mode & 0o777).toBe(0o600);
      // Settled for good: connecting later, or another start, changes nothing.
      const later = new HubRoomHistoryNotice(dir, () => 99); later.settle(ON, true, false); expect(later.item(raw)).toEqual(told ? { since: 7 } : null);
    });
  it("goes once the switch is set either way, and for good after Got it", () => {
    const dir = scratch(), n = new HubRoomHistoryNotice(dir, () => 7); n.settle(ON, true, false);
    for (const room_history of [true, false]) expect(n.item(member({ room_history }))).toBeNull();
    expect(n.item(ON)).toEqual({ since: 7 }); expect(n.gotIt()).toBe(true); expect(n.gotIt()).toBe(false); expect(n.item(ON)).toBeNull();
    const again = new HubRoomHistoryNotice(dir); again.settle(ON, true, false); expect(again.item(ON)).toBeNull();
  });
  it("a file that can't be read is left alone and says nothing, for it may have been put away", () => {
    for (const text of ["{", "[]", '{"due":"yes","since":1}', '{"due":true}']) {
      const dir = scratch(), file = join(dir, HUB_ROOM_HISTORY_NOTICE_FILE); writeFileSync(file, text);
      const n = new HubRoomHistoryNotice(dir); n.settle(ON, true, false); expect(n.item(ON), text).toBeNull(); expect(n.gotIt()).toBe(false); expect(readFileSync(file, "utf8")).toBe(text);
    }
  });
  it("can't be saved: still there, and the next try works", () => {
    const n = new HubRoomHistoryNotice(join(scratch(), "missing")); expect(() => n.settle(ON, true, false)).toThrow(); expect(n.settled).toBe(false);
  });
});

describe("the Fleet's start", () => {
  const fleet = (raw: object, over: Record<string, unknown> = {}) => {
    const dir = scratch(), fm = new FleetManager(dir) as any, quiet = () => {}, order: string[] = [];
    fm.logger = { info: quiet, warn: vi.fn(), error: quiet, debug: quiet, trace: quiet, fatal: quiet, child: () => fm.logger };
    Object.assign(fm, { rawFleetConfig: raw, hubEffectsReady: true, hubRuntimeCreated: async () => { order.push("runtime"); return {}; }, observeHubMemberPairing: async () => { order.push(existsSync(join(dir, HUB_ROOM_HISTORY_NOTICE_FILE)) ? "settled" : "not yet"); throw Error("no Hub in this test"); }, ...over });
    return { fm, dir, order, item: () => fm.hubRoomHistoryNotice().item(fm.rawFleetConfig) };
  };
  it("a connected Fleet is told, settled before anything can connect it", async () => {
    binding.mockReturnValue({ hubId: "h" }); const f = fleet(ON); await f.fm.applyHubSwitches(); expect(f.item()).toEqual({ since: expect.any(Number) }); expect(f.order).toEqual(["runtime", "settled"]);
  });
  it("a new Fleet is settled without looking for a Hub, and connecting afterwards says nothing", async () => {
    const f = fleet({}); await f.fm.applyHubSwitches(); expect(binding).not.toHaveBeenCalled(); expect(f.order).toEqual([]);
    f.fm.rawFleetConfig = ON; binding.mockReturnValue({ hubId: "h" }); await f.fm.applyHubSwitches(); expect(f.item()).toBeNull(); expect(f.order).toEqual(["runtime", "settled"]);
  });
  it("request-based contact approvals: its agents could read before", async () => {
    binding.mockReturnValue({ hubId: "h" }); const f = fleet(ON, { requestContextPolicy: { instructionMode: () => "active", installedMode: () => "active", mode: () => "active" } }); await f.fm.applyHubSwitches(); expect(f.item()).toBeNull();
  });
  it("an update's trial settles nothing; a failure to settle never keeps the Hub from starting", async () => {
    const trial = fleet(ON, { updateTrial: { detail: "x" } }); await trial.fm.applyHubSwitches(); expect(existsSync(join(trial.dir, HUB_ROOM_HISTORY_NOTICE_FILE))).toBe(false);
    binding.mockImplementation(() => { throw Error("broken"); }); const f = fleet(ON); await f.fm.applyHubSwitches(); expect(f.order).toEqual(["runtime", "not yet"]); expect(f.item()).toBeNull();
  });
  it("changes nothing about when the Hub's runtime starts: at once, so that a Stop right after waits for it and closes it", async () => {
    binding.mockReturnValue({ hubId: "h" }); const f = fleet(ON), started = f.fm.applyHubSwitches(); expect(f.order).toEqual(["runtime"]);
    f.fm.shuttingDown = true; await started; expect(f.order).toEqual(["runtime"]); expect(existsSync(join(f.dir, HUB_ROOM_HISTORY_NOTICE_FILE))).toBe(false);
  });
});

describe("in a chat", () => {
  const chat = (over: Partial<NeedsYouHubContext> = {}) => {
    const dir = scratch(), notice = new HubRoomHistoryNotice(dir, () => 5); let mono = 0, timers: { at: number; fn: () => void }[] = []; notice.settle(ON, true, false);
    const shown = { text: "", choices: [] as { id: string; label: string }[] };
    const show = (alert: { message: string; choices?: { id: string; label: string }[] }) => { shown.text = alert.message; shown.choices = alert.choices ?? []; };
    const adapter = { type: "discord", notifyAlert: async (chatId: string, alert: any, o?: any) => { show(alert); return { messageId: "m1", chatId, threadId: o?.threadId }; }, editAlert: async (_c: string, _m: string, alert: any) => show(alert),
      deleteMessage: async () => show({ message: "" }), sendText: async () => ({ messageId: "s", chatId: "c" }), sendDirect: async () => ({ messageId: "d", chatId: "c" }), isGroupMember: async () => true };
    const hub = new NeedsYouHub({ dataDir: dir, now: () => 1_000_000, mono: () => mono, setTimer: (fn: () => void, ms: number) => { const timer = { at: mono + ms, fn }; timers.push(timer); return timer; }, clearTimer: (timer: unknown) => { timers = timers.filter(x => x !== timer); }, prompts: () => [], instances: () => [], deliveries: () => [], ownerOf: () => undefined,
      worlds: () => [{ id: "dc", place: { type: "discord", groupId: "111111" }, adapter: adapter as any }], noticeTarget: () => ({ chatId: "111111", threadId: "900001" }), isFleetAdmin: u => u === "100", fleetAdmins: () => ["100"], emitSse: () => {},
      acknowledge: () => false, settings: () => ({ liveMessage: true, dm: false }), stopping: () => false, t, log: () => {},
      hubRoomHistory: () => { const item = notice.item(ON); return item && { ...item, detail: t("needs.hub_room_history") }; }, hubRoomHistoryGotIt: () => notice.gotIt(), ...over } as NeedsYouHubContext);
    const turn = async () => {   // ten seconds of its clock
      const end = mono + 10_000, rest = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); }; await rest();
      for (let next; (next = timers.sort((a, b) => a.at - b.at)[0]) && next.at <= end;) { timers.shift(); mono = next.at; next.fn(); await rest(); }
      mono = end;
    };
    const press = (userId: string) => { let said = ""; hub.handleCallback({ callbackData: shown.choices[0]!.id, chatId: "111111", threadId: "900001", messageId: "m1", userId, ack: (n?: string) => { said = n ?? ""; } } as any, "dc"); return said; };
    return { hub, shown, turn, press, notice };
  };
  it.each(["en", "zh-TW"] as const)("says it whole, with a button that puts it away for everybody; only an administrator's press counts (%s)", async lang => {
    setLocale(lang); const c = chat(); c.hub.start(); await c.turn();
    expect(c.shown.text).toContain(TEXT[lang][0]); expect(c.shown.text).toContain(TEXT[lang][1]); expect(c.shown.choices.map(x => x.label)).toEqual([`${TEXT[lang][3]} · ${TEXT[lang][0]}`]);
    expect(c.press("200")).toBe(t("buttons.admin_only")); expect(c.notice.item(ON)).not.toBeNull();
    expect(c.press("100")).toBe(t("needs.ack_done")); expect(c.notice.item(ON)).toBeNull(); await c.turn(); expect(c.shown.text).not.toContain(TEXT[lang][1]);
    expect(c.hub.webAcknowledge(HUB_ROOM_HISTORY_ITEM, "web:x")).toMatchObject({ status: 409, message: t("needs.ack_already") });
  });
  it("from the page: put away once; one that can't be saved says so and stays", async () => {
    const c = chat(); c.hub.start(); expect(c.hub.webAcknowledge(HUB_ROOM_HISTORY_ITEM, "web:x")).toMatchObject({ status: 200 }); expect(c.notice.item(ON)).toBeNull();
    const log = vi.fn(), bad = chat({ hubRoomHistoryGotIt: () => { throw Error("disk full"); }, log }); bad.hub.start(); expect(bad.hub.webAcknowledge(HUB_ROOM_HISTORY_ITEM, "web:x")).toMatchObject({ status: 500, message: t("needs.ack_failed") }); expect(log).toHaveBeenCalled(); expect(bad.notice.item(ON)).not.toBeNull();
  });
});

describe("the page", () => {
  let p: AppPage, app: any, i18n: any, panel: any, calls: { path: string; body: any }[] = [];
  beforeAll(async () => {
    p = page({ url: "http://127.0.0.1:19280/ui/needs", storage: { agend_tour_done: "1" } });
    (globalThis as any).fetch = async (path: string, o: any = {}) => { calls.push({ path, body: o.body ? JSON.parse(o.body) : undefined }); return { ok: true, status: 200, json: async () => ({ ok: true }) }; };
    app = await import("/assets/app-store.js" as string); i18n = await import("/assets/app-i18n.js" as string); panel = await import("/ui/js/panel-needs.js" as string); (await import("/assets/app-nav.js" as string)).startRouter(p.window);
  });
  afterAll(async () => { await p.unmount(); p.restore(); delete (globalThis as any).fetch; });
  it.each(["en", "zh-TW"] as const)("names it, says it in the page's language, and has both buttons (%s)", async lang => {
    const [title, text, open, got] = TEXT[lang], needs = deriveNeedsYou({ prompts: [], instances: [], deliveries: [], ownerOf: () => undefined, hubRoomHistory: { since: 7, detail: "the host's language" } } as never);
    expect(needs).toEqual([expect.objectContaining({ id: "hub-room-history", type: "hub", instance: "", reason: "hub_room_history", since: 7 })]);
    i18n.setLang(lang); calls = []; app.appStore.set({ ready: true, needsLoaded: true, proposals: [], instances: [], needs });
    await p.mount(h(panel.NeedsPanel, { route: { panel: "needs" }, navKey: `needs:|1|${lang}` })); await settle(4);
    const find = (label: string) => (Array.from(p.root.querySelectorAll("a,button")) as any[]).find(b => b.textContent.trim() === label);
    expect(p.root.textContent).toContain(title); expect(p.root.textContent).toContain(text); expect(p.root.textContent).not.toContain("the host's language"); expect(find(open).getAttribute("href")).toBe("/settings/hub");
    fire(find(got), "click"); await settle(12); expect(calls).toEqual([{ path: "/ui/needs/ack", body: { id: "hub-room-history" } }]);
    app.appStore.set({ needs: [] }); await settle(4); await p.unmount();   // the page keeps the press until the Fleet's list is without it
  });
  it.each(["en", "zh-TW"] as const)("names the switch as Settings does (%s)", async lang => {
    await import("/ui/js/settings-hub-connection.js" as string); i18n.setLang(lang); const label = i18n.t("hubConnection.roomHistoryLabel"); expect(label).not.toContain("roomHistoryLabel"); expect(TEXT[lang][1]).toContain(label);
  });
});
