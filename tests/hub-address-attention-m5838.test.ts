/** M-5838 (#6110): what Needs you says about the Hub's addresses, to whom, and what its buttons do. */
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { HubAddressAttention } from "../src/hub-address-attention.js";
import { deriveNeedsYou } from "../src/needs-you.js";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const WEB = "https://hub.example.com", A = "https://a.example.org", B = "https://b.example.org", OFFICE = "https://office.example.com", DAY = 24 * 60 * 60_000;
describe("the items", () => {
  let dir: string, now = 1_000; beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "hub-address-")); now = 1_000; }); afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const make = () => new HubAddressAttention(dir, () => now);
  const hub = (gates?: Record<string, string>, more = {}) => ({ enabled: true, webOrigin: WEB, webAliases: [A, B], webInternal: [OFFICE], ...(gates ? { webAliasGates: gates } : {}), ...more });
  it("names each external address nobody chose for, since it was first seen, until a choice is recorded", () => {
    const n = make(); expect(n.items(hub())).toEqual([{ origin: A, kind: "verify", since: 1_000 }, { origin: B, kind: "verify", since: 1_000 }]);
    now = 5_000; expect(n.items(hub({ [A]: "off", [B]: "unset" }))).toEqual([{ origin: B, kind: "verify", since: 1_000 }]); expect(n.items(hub({ [A]: "off", [B]: "on" }))).toEqual([]);
    for (const none of [undefined, {}, hub(undefined, { enabled: false }), hub(undefined, { webAliases: "broken" })]) expect(n.items(none)).toEqual([]);
  });
  it("names an address without a gate that was opened from outside, only while a gate is on and the address is the Hub's", () => {
    const n = make(), on = { [A]: "on", [B]: "off" }; expect(n.openedFromOutside(WEB)).toBe(true); expect(n.openedFromOutside(WEB)).toBe(false); n.openedFromOutside("https://gone.example.com");
    expect(n.items(hub(on))).toEqual([{ origin: WEB, kind: "public", since: 1_000 }]); expect(n.items(hub({ [A]: "off", [B]: "off" }))).toEqual([]);
  });
  it("stays quiet for 30 days after \"Got it\", also across a restart, and a damaged file only says it again", () => {
    const n = make(), on = hub({ [A]: "on", [B]: "off" }); n.openedFromOutside(WEB); n.gotIt(WEB); expect(n.items(on)).toEqual([]);
    expect(statSync(join(dir, "hub-address-notices.json")).mode & 0o777).toBe(0o600);
    now += 29 * DAY; expect(make().openedFromOutside(WEB)).toBe(false); expect(make().openedFromOutside(OFFICE)).toBe(true); now += 2 * DAY; expect(make().openedFromOutside(WEB)).toBe(true);
    writeFileSync(join(dir, "hub-address-notices.json"), "{"); now = 2_000; expect(make().openedFromOutside(WEB)).toBe(true);
  });
  it("becomes one Needs you item each", () => {
    const items = deriveNeedsYou({ prompts: [], instances: [], deliveries: [], ownerOf: () => null, hubAddresses: [{ origin: A, kind: "verify", since: 7 }] } as never);
    expect(items).toEqual([expect.objectContaining({ id: `hub-address:verify:${A}`, type: "hub", reason: "hub_address", since: 7, hubAddress: { origin: A, kind: "verify" } })]);
  });
});

describe("the panel", () => {
  let p: AppPage, app: any, i18n: any, panel: any, calls: { path: string; body: any }[] = [];
  beforeAll(async () => {
    p = page({ url: "http://127.0.0.1:19280/ui/needs", storage: { agend_tour_done: "1" } });
    (globalThis as any).fetch = async (path: string, o: any = {}) => {
      calls.push({ path, body: o.body ? JSON.parse(o.body) : undefined });
      return { ok: true, status: 200, json: async () => path === "/api/settings/hub/web-aliases" ? { ok: true, webOrigin: WEB, external: [A, B].map(origin => ({ origin, verify: "unset" })), internal: [], email: "no-email", max: 4 } : { ok: true, ref: "r" } };
    };
    app = await import("/assets/app-store.js" as string); i18n = await import("/assets/app-i18n.js" as string); panel = await import("/ui/js/panel-needs.js" as string);
    (await import("/assets/app-nav.js" as string)).startRouter(p.window);
  });
  afterAll(async () => { await p.unmount(); p.restore(); delete (globalThis as any).fetch; });
  const show = async (lang: string, kind: string, origin: string) => {
    await p.unmount(); i18n.setLang(lang); calls = [];
    app.appStore.set({ ready: true, needsLoaded: true, proposals: [], instances: [], needs: [{ id: `hub-address:${kind}:${origin}`, type: "hub", instance: "", reason: "hub_address", detail: "", since: Date.now(), hubAddress: { origin, kind } }] });
    await p.mount(h(panel.NeedsPanel, { route: { panel: "needs" }, navKey: `needs:|1|${lang}${kind}` })); await settle(4);
    const find = (text: string) => (Array.from(p.root.querySelectorAll("a,button")) as any[]).find(b => b.textContent.trim() === text);
    return { text: p.root.textContent ?? "", find, press: async (text: string) => { fire(find(text), "click"); await settle(12); } };
  };
  it.each([["en", A, "Hub address", "The external address a.example.org can be opened from outside without email verification.", "Open Settings", "Keep it off"], ["zh-TW", B, "Hub 位址", "外部位址 b.example.org 目前從外部開啟時不需要電子郵件驗證。", "開啟設定", "保持關閉"]])(
    "an address nobody chose for: Settings, or keep it off (%s)", async (lang, origin, title, line, open, keep) => {
      const f = await show(lang, "verify", origin); expect(f.text).toContain(title); expect(f.text).toContain(line); expect(f.find(open).getAttribute("href")).toBe("/settings/hub");
      await f.press(keep); await vi.waitFor(() => expect(calls.some(c => c.path.endsWith("/commit"))).toBe(true)); expect(calls.find(c => c.path.endsWith("/prepare"))?.body).toEqual({ addresses: { external: [A, B].map(x => ({ origin: x, verify: x === origin ? "off" : "unset" })), internal: [] } }); expect(calls.some(c => c.path === "/ui/needs/ack")).toBe(false);
    });
  it.each([["en", WEB, "The Hub was opened from a public network address at hub.example.com", "Got it"], ["zh-TW", OFFICE, "有人從公開網路位址開啟了 Hub 的 office.example.com", "知道了"]])("an address opened from outside: Got it (%s)", async (lang, origin, line, got) => {
    const f = await show(lang, "public", origin); expect(f.text).toContain(line); await f.press(got); expect(calls).toEqual([{ path: "/ui/needs/ack", body: { id: `hub-address:public:${origin}` } }]);
  });
});
