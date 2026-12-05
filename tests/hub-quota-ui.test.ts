import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, h, type AppPage } from "./helpers/app-harness.js";

let quota: any, words: any;
let pg: AppPage | null = null;
beforeAll(async () => {
  const p = page();
  quota = await import("/ui/js/hub-quota.js");
  words = await import("/assets/app-i18n.js");
  p.restore();
});
afterEach(async () => { if (pg) { await pg.unmount(); pg.restore(); pg = null; } words.setLang("en", { store: false }); });
async function mount(room: unknown) {
  pg ??= page();
  await pg.mount(h("div", null, h(quota.QuotaCard, { room }), h(quota.QuotaChip, { room }), h(quota.QuotaBanner, { room })));
  return pg.root;
}
describe("the lazy quota module for B and C", () => {
  it.each(["en", "zh-TW"])("renders all bands, chip/banner conditions and no percentages in %s", async language => {
    words.setLang(language, { store: false });
    for (const [band, text] of language === "en" ? [["available", "Available"], ["near_limit", "Near limit"], ["exhausted", "Exhausted"], ["unknown", "Unknown"]]
      : [["available", "充足"], ["near_limit", "快用完"], ["exhausted", "用完"], ["unknown", "未知"]]) {
      const root = await mount({ quota: { band } });
      expect(root.querySelector(".hub-quota-card").textContent).toContain(text);
      expect(!!root.querySelector(".hub-quota-chip")).toBe(band !== "available");
      expect(!!root.querySelector(".hub-quota-banner")).toBe(band === "exhausted");
      expect(root.textContent).not.toContain("%");
    }
  });
  it("omits every element for hidden, absent or unrecognised quota data", async () => {
    for (const room of [{}, null, { quota: null }, { quota: { band: "private-account-label" } }]) {
      const root = await mount(room); expect(root.textContent).toBe(""); expect(root.querySelector("section")).toBeNull();
    }
  });
  it("keeps B's ordinary access tag for absent or available quota, and replaces it with explicit unknown", async () => {
    pg = page();
    for (const room of [{}, { quota: { band: "available" } }, { quota: { band: "unknown" } }]) {
      await pg.mount(h(quota.QuotaChip, { room, fallback: h("span", { class: "access-tag" }, "Can ask") }));
      expect(!!pg.root.querySelector(".access-tag")).toBe(room.quota?.band !== "unknown");
      expect(!!pg.root.querySelector(".hub-quota-chip")).toBe(room.quota?.band === "unknown");
    }
  });
  it("formats only the coarse five-minute time in the browser's timezone", async () => {
    words.setLang("zh-TW", { store: false });
    const at = Date.parse("2026-11-06T12:15:00Z"), d = new Date(at);
    const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    const root = await mount({ quota: { band: "exhausted", resetsAt: at } });
    expect(root.querySelector(".hub-quota-chip").textContent).toBe(`用完，約 ${time} 恢復`);
    expect(root.querySelector(".hub-quota-banner").textContent).toContain("問題會排隊等候");
    expect(quota.quotaLabel({ band: "exhausted", resetsAt: at + 1 })).toBe("用完");
  });
});
