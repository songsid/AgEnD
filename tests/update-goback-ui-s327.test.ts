/**
 * S-327: Settings → Advanced → "Version and update" → Go back, over a faked server. The row shows only for an admin with
 * an offered step back; its button reads what Go back sets aside (GET /ui/update/go-back?attempt=), asks once naming it and
 * the update's date, and only then POSTs /ui/update/go-back with the literal confirmation, the attempt and a key.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";

type Req = { method: string; url: string; key: string | null; body: any };
let reqs: Req[] = [];
let answer: (r: Req) => { status?: number; body?: unknown } | undefined = () => undefined;
async function fetchFake(url: string, init: any = {}) {
  const headers = init.headers || {};
  const r: Req = { method: init.method || "GET", url, key: headers["Idempotency-Key"] ?? null, body: init.body ? JSON.parse(init.body) : null };
  reqs.push(r);
  const a = answer(r) ?? (url === "/api/settings/restart-pending" ? { body: { pending: false } } : { status: 404, body: {} });
  const status = a.status ?? 200;
  return { ok: status >= 200 && status < 300, status, json: async () => a.body, text: async () => JSON.stringify(a.body) };
}
const ID = "20261127T180000Z-a1b2c3d4", COMMITTED = Date.parse("2026-11-27T18:00:00Z");
const OFFER = { eligible: { attemptId: ID, from: "2.4.0", version: "2.4.1", committedAt: COMMITTED, expiresAt: COMMITTED + 7 * 86_400_000 }, unavailable: null };
const INFO = (goBack: unknown, admin = true) => ({ admin, current: "2.4.1", offer: null, checked_at: 1, check_failed: false, progress: null, now: Date.now(), goBack });
const CHANGES = (changed: string[]) => ({ attemptId: ID, from: "2.4.0", committedAt: COMMITTED, changed });

let p: AppPage, upd: any, Toasts: any, ConfirmHost: any;
beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19283/ui/settings", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fetchFake;
  upd = await import("/assets/app-update.js");
  Toasts = (await import("/assets/ui-toast.js")).Toasts;
  ConfirmHost = (await import("/assets/ui-confirm.js")).ConfirmHost;
});
beforeEach(async () => {
  await p.unmount();
  reqs = []; answer = () => undefined;
  (globalThis as any).confirm = undefined; p.window.confirm = undefined;   // the dialog itself is driven (app-harness)
  upd.updateStore.set({ info: null, loadedVersion: null, skew: 0, starting: false, later: null, dismissed: null, reloadDismissed: null, log: null });
});
const mount = async (info: unknown, more: (r: Req) => { status?: number; body?: unknown } | undefined = () => undefined) => {
  answer = r => (r.url === "/ui/update" ? { body: info } : r.url === "/api/settings/fleet" ? { body: {} } : more(r));
  const { UpdateSection } = await import("/ui/js/settings-update.js");
  await p.mount(h("div", {}, h(UpdateSection, {}), h(ConfirmHost, {}), h(Toasts, {}))); await settle(10);
};
const goBackButton = () => ([...p.root.querySelectorAll("#settings-update button")] as any[]).find(b => b.textContent === "Go back to v2.4.0");
const dialog = () => (p.root.ownerDocument as Document).querySelector("dialog.dlg") as any;
const posts = () => reqs.filter(r => r.url === "/ui/update/go-back" && r.method === "POST");
const toasts = () => [...p.root.querySelectorAll(".toasts .toast")].map((e: any) => e.textContent);

describe("S-327: Go back in Settings → Version and update", () => {
  it("an offered step back: a row naming the version and its deadline, and the button", async () => {
    await mount(INFO(OFFER));
    expect(p.root.querySelector(".s-goback")?.textContent).toMatch(/^Go backYou can go back to v2\.4\.0 until .+\.$/);
    expect(goBackButton()).toBeDefined();
  });

  it("nothing offered, an older server (no goBack), or a read session: no row, no button", async () => {
    for (const info of [INFO({ eligible: null, unavailable: "the update's Go back window has ended" }), INFO(undefined), INFO(OFFER, false)]) {
      await p.unmount(); upd.updateStore.set({ info: null });
      await mount(info);
      expect(goBackButton()).toBeUndefined();
      expect(p.root.querySelector(".s-goback")).toBeNull();
    }
  });

  it("the confirmation names the version, the update's date and what is set aside; Go back POSTs the literal, the attempt and a key", async () => {
    await mount(INFO(OFFER), r => (r.url === `/ui/update/go-back?attempt=${ID}` ? { body: CHANGES(["fleet.yaml", "instances"]) }
      : r.url === "/ui/update/go-back" ? { status: 202, body: { started: true } } : undefined));
    goBackButton().click();
    await vi.waitFor(() => expect(dialog()).not.toBeNull()); await settle(5);
    const text = dialog().textContent as string;
    expect(text).toContain("Go back to v2.4.0?");
    expect(text).toContain("AgEnD returns to v2.4.0, and its data returns to how it was on ");
    expect(text).toContain("just before v2.4.1 was installed. Changes made since then are moved aside, and AgEnD stops using them.");
    expect(text).toContain("Moved aside (2)");
    expect([...dialog().querySelectorAll(".confirm-more li")].map((li: any) => li.textContent)).toEqual(["fleet.yaml", "instances"]);
    expect(posts()).toHaveLength(0);                                                  // nothing started before the answer
    (dialog().querySelector("[data-confirm=yes]") as any).click();
    await vi.waitFor(() => expect(posts()).toHaveLength(1)); await settle(10);
    expect(posts()[0]!.body).toEqual({ confirm: "go-back-agend", attemptId: ID, setAside: ["fleet.yaml", "instances"] });
    expect(posts()[0]!.key).toMatch(/^go-back-/);
    expect(toasts()).toContain("Started going back to v2.4.0.");
  });

  it("S-334: a web sign-in file set aside: the confirmation says later sign-ins sign in again and sign-outs stay; otherwise it says nothing of sign-in", async () => {
    for (const [changed, says] of [[["fleet.yaml", "web-sessions.json"], true], [["web-authority.json"], true], [["fleet.yaml", "instances"], false], [[], false]] as const) {
      await p.unmount(); upd.updateStore.set({ info: null });
      await mount(INFO(OFFER), r => (r.url === `/ui/update/go-back?attempt=${ID}` ? { body: CHANGES([...changed]) } : undefined));
      goBackButton().click();
      await vi.waitFor(() => expect(dialog()).not.toBeNull()); await settle(5);
      const line = "Browsers that signed in after v2.4.1 was installed will need to sign in again. Sign-outs made since then stay in effect.";
      if (says) expect(dialog().textContent).toContain(line); else expect(dialog().textContent).not.toContain("sign in again");
      ([...dialog().querySelectorAll("button")] as any[]).find(b => b.textContent === "Cancel").click();
      await vi.waitFor(() => expect(dialog()).toBeNull()); await settle(5);
    }
    expect(posts()).toHaveLength(0);
  });

  it("Prism #4896 P2-1: more set aside than shown (go_back_changed): says so and asks again with the fresh list", async () => {
    let previews = 0;
    await mount(INFO(OFFER), r => (r.url === `/ui/update/go-back?attempt=${ID}` ? { body: CHANGES(++previews === 1 ? ["fleet.yaml"] : ["fleet.yaml", "new-thing"]) }
      : r.url === "/ui/update/go-back" ? (posts().length === 1 ? { status: 409, body: { error: "go_back_changed" } } : { status: 202, body: { started: true } }) : undefined));
    goBackButton().click();
    await vi.waitFor(() => expect(dialog()).not.toBeNull()); await settle(5);
    (dialog().querySelector("[data-confirm=yes]") as any).click();
    await vi.waitFor(() => expect(toasts()).toContain("What Go back moves aside has changed. Check it again."));
    await vi.waitFor(() => expect([...(dialog()?.querySelectorAll(".confirm-more li") ?? [])].map((li: any) => li.textContent)).toEqual(["fleet.yaml", "new-thing"]));
    expect(posts()).toHaveLength(1);                                                  // nothing more until asked again
    (dialog().querySelector("[data-confirm=yes]") as any).click();
    await vi.waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]!.body.setAside).toEqual(["fleet.yaml", "new-thing"]);
    await vi.waitFor(() => expect(toasts()).toContain("Started going back to v2.4.0."));
  });

  it("Cancel: nothing is started", async () => {
    await mount(INFO(OFFER), r => (r.url === `/ui/update/go-back?attempt=${ID}` ? { body: CHANGES([]) } : undefined));
    goBackButton().click();
    await vi.waitFor(() => expect(dialog()).not.toBeNull()); await settle(5);
    expect(dialog().textContent).toContain("Nothing has changed in AgEnD's data since then.");
    expect(dialog().textContent).not.toContain("moved aside");                         // the sheet's review: no contradiction
    ([...dialog().querySelectorAll("button")] as any[]).find(b => b.textContent === "Cancel").click();
    await settle(10);
    expect(posts()).toHaveLength(0);
  });

  it("the changes answer for another update: asks nothing, starts nothing", async () => {
    await mount(INFO(OFFER), r => (r.url === `/ui/update/go-back?attempt=${ID}` ? { body: { ...CHANGES(["fleet.yaml"]), attemptId: "20261128T180000Z-a1b2c3d4" } } : undefined));
    goBackButton().click();
    await vi.waitFor(() => expect(reqs.filter(r => r.url === "/ui/update").length).toBeGreaterThan(1)); await settle(10);
    expect(dialog()).toBeNull();
    expect(posts()).toHaveLength(0);
  });

  it("the offer gone when the confirmation opens (409): says so, asks nothing, starts nothing", async () => {
    await mount(INFO(OFFER), r => (r.url === `/ui/update/go-back?attempt=${ID}` ? { status: 409, body: { error: "go_back_unavailable" } } : undefined));
    goBackButton().click();
    await vi.waitFor(() => expect(toasts()).toContain("Go back isn't available any more.")); await settle(5);
    expect(dialog()).toBeNull();
    expect(posts()).toHaveLength(0);
  });

  it("a refusal is said in words, never a code: stopping, unreadable, not recorded, anything else", async () => {
    for (const [status, error, words] of [[409, "stopping", "Going back could not be started: AgEnD is stopping."],
      [503, "progress_not_recorded", "Going back could not be started: its progress couldn't be recorded."],
      [400, "attemptId must be an update's id", "Going back could not be started: AgEnD didn't finish the request."]] as const) {
      await p.unmount(); upd.updateStore.set({ info: null }); reqs = [];
      await mount(INFO(OFFER), r => (r.url === `/ui/update/go-back?attempt=${ID}` ? { body: CHANGES([]) } : r.url === "/ui/update/go-back" ? { status, body: { error } } : undefined));
      goBackButton().click();
      await vi.waitFor(() => expect(dialog()).not.toBeNull()); await settle(5);
      (dialog().querySelector("[data-confirm=yes]") as any).click();
      await vi.waitFor(() => expect(toasts()).toContain(words));
    }
    await p.unmount(); upd.updateStore.set({ info: null });
    await mount(INFO(OFFER), r => (r.url === `/ui/update/go-back?attempt=${ID}` ? { status: 409, body: { error: "go_back_unreadable" } } : undefined));
    goBackButton().click();
    await vi.waitFor(() => expect(toasts()).toContain("Going back could not be started: what it would move aside can't be read."));
    expect(toasts().some((x: string) => /_|\d{3}/.test(x))).toBe(false);
  });
});

describe("S-327: the update line during a Go back", () => {
  const line = () => p.root.querySelector(".update-line") as any;
  const mountLine = async (progress: unknown) => {
    answer = r => (r.url === "/ui/update" ? { body: { ...INFO(null), progress } } : undefined);
    await p.mount(h(upd.UpdateLine, {})); await settle(10);
  };
  it("running: \"Going back to v2.4.0…\", not an update's stage words", async () => {
    await mountLine({ stage: "preparing", started_at: Date.now(), version: "2.4.0", web: true, kind: "go-back" });
    expect(line()?.querySelector(".update-text")?.textContent).toContain("Going back to v2.4.0…");
    expect(line()?.textContent).not.toContain("Preparing the update");
  });
  it("control: an update's line is unchanged", async () => {
    await mountLine({ stage: "preparing", started_at: Date.now(), version: "2.4.2", web: true });
    expect(line()?.textContent).toContain("Preparing the update to v2.4.2…");
  });
  it("failed: \"Going back did not finish.\", with no Try again (that would start an update)", async () => {
    await mountLine({ stage: "failed", failed_stage: "preparing", cause: "other", started_at: Date.now(), version: "2.4.0", web: true, kind: "go-back" });
    expect(line()?.textContent).toContain("Going back did not finish.");
    expect([...line()!.querySelectorAll("button")].map((b: any) => b.textContent)).not.toContain("Try again");
  });
});
