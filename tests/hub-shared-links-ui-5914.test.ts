/** #5914 on the page: the choices a Hub's limit leaves, where the sharer finds their links, and the administrator's list. */
import { afterEach, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { HUB_PREVIEW_SHARE_LIMITS } from "../src/hub/preview-shares.js";

const mounted: AppPage[] = [];
/** What the page asked, and the answer it gets (the harness answers the app's own dialog with globalThis.confirm). */
let asked: string[] = [], yes = true;
afterEach(() => { for (const pg of mounted.splice(0)) pg.restore(); });
const share = { id: "0a1b2c3d", sharer: "Asker", title: "Q3 report", kind: "group", place: "Sales", createdAt: Date.UTC(2026, 11, 26, 4), expiresAt: Date.UTC(2027, 0, 25, 4) };

async function open(lang = "en") {
  const pg = page(); mounted.push(pg); asked = []; yes = true;
  (globalThis as any).confirm = (message: string) => { asked.push(message); return yes; };
  const i18n = await import("/assets/app-i18n.js");
  i18n.setLang(lang, { store: false });
  return pg;
}
function client(over: Record<string, unknown> = {}) {
  const stopped: unknown[][] = [];
  let shares = [share, { ...share, id: "4e5f6a7b", title: "", kind: "direct", place: "Atlas" }];
  return { stopped, previewShareScope: () => "scope",
    previewShares: async (_scope: string, admin = false) => ({ ok: true, canShare: true, maxMinutes: 43_200, shares, ...(admin ? { origin: "https://hub.example.test:9445" } : {}) }),
    stopPreviewShare: async (...args: unknown[]) => { stopped.push(args); shares = shares.filter(s => s.id !== args[1]); return { ok: true }; },
    createPreviewShare: async () => ({ ok: true, url: "https://hub.example.test:9445/p/x", share }), ...over };
}

describe("the share dialog", () => {
  it.each([
    [43_200, ["15 minutes", "1 hour", "8 hours", "24 hours", "3 days", "7 days", "30 days"]],
    [10_080, ["15 minutes", "1 hour", "8 hours", "24 hours", "3 days", "7 days"]],
    [60, ["15 minutes", "1 hour"]],
  ])("a limit of %i minutes leaves out the longer choices", async (maxMinutes, choices) => {
    const pg = await open(), { HubShareButton } = await import("/ui/js/hub-preview-sharing.js");
    const api = client({ previewShares: async () => ({ ok: true, canShare: true, maxMinutes, shares: [] }) });
    await pg.mount(h(HubShareButton, { preview: { client: api, scope: "scope", input: {}, key: "k" }, Icon: () => null })); await settle(10);
    pg.root.querySelector("button.btn-sm")!.click(); await settle(10);
    expect([...pg.root.querySelectorAll("option")].map(o => o.textContent!.trim())).toEqual(choices);
  });

  it("says when the link ends, and leads to the sharer's list", async () => {
    const pg = await open(), { HubShareButton } = await import("/ui/js/hub-preview-sharing.js"), api = client();
    await pg.mount(h(HubShareButton, { preview: { client: api, scope: "scope", input: {}, key: "k" }, Icon: () => null })); await settle(10);
    pg.root.querySelector("button.btn-sm")!.click(); await settle(10);
    (pg.root.querySelector(".dlg-actions .btn-primary") as HTMLElement).click(); await settle(10);
    const made = pg.root.querySelector(".os-made")!;
    expect(made.textContent).toMatch(/Expires Jan 25, 2027/);
    expect(made.querySelector("a")!.getAttribute("href")).toBe("/ui/hub?view=links");
    // Its own Stop sharing asks first too: No keeps the link and the dialog, Yes ends it.
    const stop = () => (pg.root.querySelector(".dlg-actions .btn.danger") as HTMLElement).click();
    yes = false; stop(); await settle(10); expect([asked.length, api.stopped.length, !!pg.root.querySelector(".os-made")]).toEqual([1, 0, true]);
    yes = true; stop(); await settle(10); expect([asked.length, api.stopped, !!pg.root.querySelector(".os-made")]).toEqual([2, [["scope", share.id]], false]);
  });
});

describe("the lists", () => {
  it.each([["en", ["Room: Sales", "Chat with Atlas", "Untitled page"], "Shared by Asker"], ["zh-TW", ["房間：Sales", "和 Atlas 的聊天", "未命名的頁面"], "由 Asker 分享"]] as const)(
    "the sharer's names page, place and times; the administrator's also names who shared (%s)", async (lang, words, by) => {
      const { SharedLinks } = await import("/ui/js/hub-shared-links.js");
      for (const admin of [false, true]) {
        const pg = await open(lang);
        await pg.mount(h(SharedLinks, { client: client(), admin })); await settle(10);
        const text = pg.root.textContent!;
        for (const word of ["Q3 report", "2027", ...words]) expect(text).toContain(word);
        // Each half stands alone, so a phone can put them on two lines and neither date breaks.
        const [made, ends] = [...pg.root.querySelectorAll(".shared-link-times")[0]!.children].filter(x => x.tagName === "SPAN").map(x => x.textContent!);
        expect([made, ends]).toEqual(lang === "en" ? [expect.stringMatching(/^Created .*2026/), expect.stringMatching(/^Expires .*2027/)] : [expect.stringMatching(/^建立於 2026/), expect.stringMatching(/^2027.* 到期$/)]);
        expect([text.includes(by), text.includes("hub.example.test:9445")]).toEqual([admin, admin]);
      }
    });

  it.each([false, true])("Stop sharing ends that link and says so (administrator: %s)", async admin => {
    const pg = await open(), { SharedLinks } = await import("/ui/js/hub-shared-links.js"), api = client();
    await pg.mount(h(SharedLinks, { client: api, admin })); await settle(10);
    (pg.root.querySelector(".os-row button") as HTMLElement).click(); await settle(15);
    expect(api.stopped).toEqual([["scope", share.id, admin]]);
    expect(asked).toEqual([`${admin ? "Shared by Asker · " : ""}Room: Sales\n\nThe link stops working at once for everyone who has it, and you can't turn it back on.`]);
    expect(pg.root.querySelectorAll(".os-row")).toHaveLength(1);
    expect(pg.root.querySelector('[role="status"]')!.textContent).toBe("“Q3 report” is no longer shared.");
  });

  it.each([false, true])("the question before stopping names the page, and Cancel stops nothing (administrator: %s)", async admin => {
    const pg = await open(), { SharedLinks } = await import("/ui/js/hub-shared-links.js"), { confirmStore } = await import("/assets/ui-confirm.js"), api = client(); yes = false;
    const titles: string[] = [], off = confirmStore.subscribe((s: any) => { if (s.queue[0]) titles.push(s.queue[0].title); });
    await pg.mount(h(SharedLinks, { client: api, admin })); await settle(10);
    for (const button of pg.root.querySelectorAll(".os-row button")) { (button as HTMLElement).click(); await settle(10); }
    off();
    expect([...new Set(titles)]).toEqual(["Stop sharing “Q3 report”?", "Stop sharing “Untitled page”?"]);
    expect([asked.length, api.stopped, pg.root.querySelectorAll(".os-row").length]).toEqual([2, [], 2]);
  });

  const rows = (pg: AppPage) => [...pg.root.querySelectorAll(".os-row strong")].map(x => x.textContent);
  it.each([false, true])("a stopped link is gone from the list also when the refresh after it fails (administrator: %s)", async admin => {
    const pg = await open(), { SharedLinks } = await import("/ui/js/hub-shared-links.js"), good = client(); let down = false;
    const api = { ...good, previewShares: async (scope: string, all: boolean) => (down ? { ok: false } : good.previewShares(scope, all)),
      stopPreviewShare: async (...args: unknown[]) => { down = true; return good.stopPreviewShare(...args); } };
    await pg.mount(h(SharedLinks, { client: api, admin })); await settle(10);
    (pg.root.querySelector(".os-row button") as HTMLElement).click(); await settle(15);
    expect(rows(pg)).toEqual(["Untitled page"]);
    expect(pg.root.querySelector('[role="status"]')!.textContent).toBe("“Q3 report” is no longer shared.");
  });

  it.each([false, true])("a read from before the stop that answers last brings nothing back, and starts no second round of reads (administrator: %s)", async admin => {
    const pg = await open(), { SharedLinks } = await import("/ui/js/hub-shared-links.js"), good = client();
    let reads = 0, late: (() => void) | undefined;
    // The second read (a link ends soon, so it comes after a second) hangs with the list as it was before the stop.
    const soon = (r: any) => ({ ...r, shares: r.shares.map((s: any) => ({ ...s, expiresAt: Date.now() })) });
    const api = { ...good, previewShares: async (scope: string, all: boolean) => { const r = await good.previewShares(scope, all); reads++;
      if (reads === 1) return soon(r); if (reads === 2) await new Promise<void>(done => { late = done; }); return reads === 2 ? soon(r) : r; } };
    await pg.mount(h(SharedLinks, { client: api, admin })); await settle(10);
    for (let i = 0; i < 200 && !late; i++) await settle(10);
    (pg.root.querySelector(".os-row button") as HTMLElement).click(); await settle(15);
    expect([rows(pg), reads]).toEqual([["Untitled page"], 3]);
    late!(); await settle(1300);
    expect([rows(pg), reads]).toEqual([["Untitled page"], 3]);
  });

  it("the menu shows Shared links to someone who may share or still has a link, and to nobody else", async () => {
    const { SharedLinksEntry } = await import("/ui/js/hub-shared-links.js");
    for (const [canShare, shares, shown] of [[true, [], true], [false, [share], true], [false, [], false]] as const) {
      const pg = await open();
      await pg.mount(h(SharedLinksEntry, { client: client({ previewShares: async () => ({ ok: true, canShare, shares }) }), active: false })); await settle(10);
      expect(!!pg.root.querySelector("a.side-row")).toBe(shown);
    }
  });

  it("the administrator reads the same limits the Hub keeps", async () => {
    const pg = await open(), { PreviewSharingAdmin } = await import("/ui/js/hub-preview-sharing.js");
    const settings = { ok: true, revision: 1, enabled: true, everyone: true, subjects: [], maxMinutes: 43_200 };
    await pg.mount(h(PreviewSharingAdmin, { client: client({ previewShareSettings: async () => settings }) })); await settle(5);
    fire(pg.document.querySelector("link[data-hub-apps-css]")!, "load"); await settle(15);
    const { perPerson, perHub, totalBytes } = HUB_PREVIEW_SHARE_LIMITS;
    expect(pg.root.textContent).toContain(`up to ${perPerson} live links. This Hub can have up to ${perHub}, and ${totalBytes / 1024 / 1024} MB of pages in all.`);
    expect(pg.root.textContent).toContain("A link keeps its own copy of the page until it ends");
  });
});
