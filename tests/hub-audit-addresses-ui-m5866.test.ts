import { afterEach, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const mounted: AppPage[] = [];
afterEach(async () => { for (const pg of mounted.splice(0).reverse()) { await pg.unmount(); pg.restore(); } });
const until = async (test: () => unknown) => { for (let i = 0; i < 120 && !test(); i++) await settle(3); };
async function fixture(language: string, first: { status?: number; addresses?: unknown }, then: { status: number; body: unknown } = { status: 200, body: {} }) {
  const pg = page({ url: "http://127.0.0.1:19280/settings/access", storage: { agend_tour_done: "1" } }); mounted.push(pg);
  const calls: Array<{ path: string; options: any }> = [];
  (globalThis as any).fetch = async (path: string, options: any = {}) => {
    calls.push({ path, options }); const status = options.method ? then.status : first.status ?? 200;
    return { ok: status === 200, status, json: async () => options.method ? then.body : { ok: true, addresses: first.addresses ?? null } };
  };
  await import("/ui/js/settings-strings.js");
  const i18n = await import("/assets/app-i18n.js"); i18n.setLang(language, { store: false });
  const module = await import("/ui/js/settings-hub-audit-addresses.js");
  await pg.mount(h(module.HubAuditAddressSettings, {})); await until(() => calls.length); await settle(5);
  return { pg, calls, box: () => pg.root.querySelector("input") as any, button: () => pg.root.querySelector("button") as any };
}
const off = { on: false, revision: 3, changedAt: null, deleting: false };
describe("the host's card for full IP addresses", () => {
  it("isn't there while this Hub keeps no audit log of its own", async () => {
    const { pg } = await fixture("en", { addresses: null }); expect(pg.root.querySelector(".hub-audit-addresses")).toBeNull(); expect(pg.root.textContent).toBe("");
  });
  it.each([["en", "Every Hub administrator can see them", "Saved.", "On since"], ["zh-TW", "所有 Hub 管理員都看得到", "已儲存。", "開始保存"]])("says in %s who will see them, and saves only what was changed", async (language, who, saved, since) => {
    const { pg, calls, box, button } = await fixture(language, { addresses: off }, { status: 200, body: { ok: true, addresses: { on: true, revision: 4, changedAt: 1_800_000_000_000, deleting: false } } });
    expect(pg.root.textContent).toContain(who); expect(pg.root.textContent).not.toContain("hubAuditAddresses."); expect(box().checked).toBe(false); expect(button().disabled).toBe(true);
    box().checked = true; fire(box(), "change"); await settle(); expect(button().disabled).toBe(false); expect(calls).toHaveLength(1);
    fire(pg.root.querySelector("form")!, "submit"); await until(() => pg.root.textContent.includes(saved));
    expect(calls).toHaveLength(2); expect([calls[1]!.options.method, JSON.parse(calls[1]!.options.body)]).toEqual(["PUT", { on: true, revision: 3 }]);
    expect(pg.root.textContent).toContain(saved); expect(pg.root.textContent).toContain(since); expect(button().disabled).toBe(true);
  });
  it("says when somebody else changed it, when it can't be read, and that deleting goes on", async () => {
    const one = await fixture("en", { addresses: { ...off, on: true, changedAt: 1_800_000_000_000 } }, { status: 409, body: { error: "conflict" } });
    one.box().checked = false; fire(one.box(), "change"); await settle(); fire(one.pg.root.querySelector("form")!, "submit"); await until(() => one.pg.root.textContent.includes("Reload before saving")); expect(one.pg.root.textContent).toContain("Reload before saving");
    expect((await fixture("en", { status: 503 })).pg.root.textContent).toContain("could not be read");
    expect((await fixture("en", { addresses: { ...off, deleting: true } })).pg.root.textContent).toContain("still being deleted");
  });
});
describe("the audit page", () => {
  it("shows a Hub administrator the addresses, everybody else only that there is one", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/hub/admin" }); mounted.push(pg);
    const i18n = await import("/assets/app-i18n.js"); i18n.setLang("en", { store: false });
    const { auditFromLines } = await import("/ui/js/hub-audit-record.js");
    expect(auditFromLines(null)).toEqual([]); expect(auditFromLines("hidden")).toEqual(["IP address stored"]);
    expect(auditFromLines({ list: [{ seen: "203.0.113.9", told: null, count: 1 }, { seen: "10.0.0.2", told: "198.51.100.7", count: 1200 }], more: 3, dropped: 4 })).toEqual([
      "203.0.113.9", "10.0.0.2, forwarding for 198.51.100.7 (1,200 times)", "and 3 times from other addresses", "4 times without an address, too many at once"]);
    i18n.setLang("zh-TW", { store: false }); expect(auditFromLines("hidden")).toEqual(["已保存 IP 位址"]);
    expect(auditFromLines({ list: [{ seen: "10.0.0.2", told: "198.51.100.7", count: 5 }], more: 0, dropped: 0 })).toEqual(["10.0.0.2，為 198.51.100.7 轉送（5 次）"]);
  });
});
