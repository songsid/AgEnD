/** M-4348: the "Fleet security notices" card above every Fleet page shows only while a notice waits for review. */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let client: any, ui: any;
const mounted: AppPage[] = [];
const FLEET = "1f1e2d3c-4b5a-4968-8776-655443322111";
const OLD = "0f1e2d3c-4b5a-4968-8776-655443322110", NEW = "2f1e2d3c-4b5a-4968-8776-655443322112";
const row = (id: string, label: string, reviewed: boolean) => ({ id, fleetId: FLEET, generation: 3, label, source: "group", at: 100, revoked: false, reviewed });
const pairing = { state: "paired", binding: "b1", hub: { hubId: "h1", webOrigin: "https://hub.example.test" } };
beforeAll(async () => {
  const p = page({ url: "http://127.0.0.1:19290/ui/", storage: { agend_lang: "en" } });
  client = await import("/ui/js/hub-client.js"); ui = await import("/ui/js/hub-quick-pairing.js"); p.restore();
});
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } client.setHubClient(null); });

/** The member client as the Fleet sees it: rows come from its own poll, and `push` stands in for the next poll. */
function member(rows: any[]) {
  let listener: (p: any) => void = () => {};
  const c: any = {
    member: true, pairing: async () => pairing, pairingNotices: () => rows,
    subscribe: (fn: (p: any) => void) => { listener = fn; return () => {}; },
    noticeReviewAvailable: () => true, reviewPairingNotice: vi.fn(async () => ({ ok: true })),
    push(next: any[]) { rows = next; listener(pairing); },
  };
  return c;
}
async function mount(c: any, component: any, props: any = {}, url = "http://127.0.0.1:19290/ui/") {
  const p = page({ url, storage: { agend_lang: "en" } }); mounted.push(p);
  client.setHubClient(c); await p.mount(h(component, props)); await settle(20); return p;
}
const card = (p: AppPage) => p.root.querySelector(".hub-security-notices");
const button = (p: AppPage, text: string) => [...p.root.querySelectorAll("button")].find((b: any) => b.textContent === text);

describe("M-4348: the Fleet's notice card closes once everything is reviewed", () => {
  const reviewedOnly = [row(OLD, "Old laptop", true)];
  it("only reviewed notices: the card above the Fleet pages is gone", async () => {
    expect(card(await mount(member(reviewedOnly), ui.MemberPairingNotices))).toBeNull();
  });
  it("control: Settings → Hub still lists the same reviewed notice in its history", async () => {
    const p = await mount(member(reviewedOnly), ui.PairingNotices, { memberNotices: reviewedOnly, memberOrigin: "https://hub.example.test" });
    expect(p.root.querySelector("details > summary")?.textContent).toBe("Notice history (1)");
  });

  it("an unreviewed notice shows with Mark as reviewed, and marking it closes the card", async () => {
    const c = member([row(OLD, "Old laptop", true), row(NEW, "New laptop", false)]);
    const p = await mount(c, ui.MemberPairingNotices);
    expect(p.root.querySelector(".hub-security-notices > [data-pairing-notice]")?.getAttribute("data-pairing-notice")).toBe(NEW);
    expect(p.root.querySelector("details > summary")?.textContent).toBe("Notice history (1)");
    fire(button(p, "Mark as reviewed"), "click"); await settle(20);
    expect(c.reviewPairingNotice).toHaveBeenCalledExactlyOnceWith(NEW, pairing);
    expect(card(p)).toBeNull();
  });

  it("a failed review keeps the card and says so", async () => {
    const c = member([row(NEW, "New laptop", false)]); c.reviewPairingNotice = vi.fn(async () => ({ ok: false }));
    const p = await mount(c, ui.MemberPairingNotices);
    fire(button(p, "Mark as reviewed"), "click"); await settle(20);
    expect(card(p)).not.toBeNull();
    expect(p.root.textContent).toContain("Couldn’t mark this notice");
  });

  it("while hidden, a new notice brings the card back at once with Mark as reviewed", async () => {
    const c = member([row(OLD, "Old laptop", true)]);
    const p = await mount(c, ui.MemberPairingNotices);
    expect(card(p)).toBeNull();
    c.push([row(NEW, "New laptop", false), row(OLD, "Old laptop", true)]); await settle(20);
    expect(p.root.querySelector(".hub-security-notices > [data-pairing-notice]")?.getAttribute("data-pairing-notice")).toBe(NEW);
    expect(button(p, "Mark as reviewed")).toBeDefined();
    expect(p.root.querySelector("details > summary")?.textContent).toBe("Notice history (1)");
  });

  it("acknowledgements: hiding the card still acks a new notice the moment it shows", async () => {
    let receive: (rows: any[]) => void = () => {};
    const c: any = {
      pairingNoticeSnapshotV1: true, subscribePairingNotices: (fn: any) => { receive = fn; return () => {}; },
      pairingNotices: vi.fn(async () => ({ ok: true, notices: [] })), acknowledgePairingNotice: vi.fn(async () => ({ ok: true })),
    };
    const p = await mount(c, ui.PairingNotices, { pendingOnly: true }, "http://127.0.0.1:19290/ui/hub?view=notices");
    receive([row(OLD, "Old laptop", true)]); await settle(20);
    expect(card(p)).toBeNull(); expect(c.acknowledgePairingNotice).not.toHaveBeenCalled();
    receive([row(NEW, "New laptop", false), row(OLD, "Old laptop", true)]); await settle(20);
    expect(card(p)).not.toBeNull();
    expect(c.acknowledgePairingNotice).toHaveBeenCalledExactlyOnceWith(NEW);
  });
});
