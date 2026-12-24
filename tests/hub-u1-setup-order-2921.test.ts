/** M-2921 (spec 1.1): 「設定 Hub」 comes after the connection card, and folds to one line once this Fleet has a connection. */
import { afterEach, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const mounted: AppPage[] = [];
// Real time, not ticks: each card is its own lazy module, and a loaded CI runner can take seconds to import them.
const until = async (test: () => unknown) => { const end = Date.now() + 10_000; while (!test() && Date.now() < end) { await settle(3); await new Promise(r => setTimeout(r, 20)); } };
const response = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });
afterEach(async () => { for (const pg of mounted.splice(0)) { await pg.unmount(); pg.restore(); } });
const paired = { state: "paired", binding: "b".repeat(64), hub: { hubId: "11111111-2222-4333-8444-555555555555", name: null, memberOrigin: "https://member.example.test", webOrigin: "https://hub.example.test", fingerprint: { kind: "hub-key", digest: "f".repeat(64) } }, link: "online" };

async function section(pairing: unknown, folded = false, { hubHost = false, hash = "" } = {}) {
  const pg = page({ url: "http://127.0.0.1:19280/settings/hub", storage: { agend_tour_done: "1" } }); mounted.push(pg);
  pg.document.body.dataset.hubSetup = "1";
  // Answer every read the cards make as the real server would for this one pairing (the embedded pairing card re-reads
  // /api/hub/member/pairing; an empty answer there would read as "not connected" and unfold the card mid-test).
  (globalThis as any).fetch = async (path: string) => {
    const p = path.split("?")[0];
    return response(p === "/api/settings/hub/membership" ? { ok: true, enabled: true, connectionCardV1: true, pairing }
      : p === "/api/hub/member/pairing" ? { ok: true, pairing, notices: [] }
      : p === "/api/hub/member/exposures" ? { ok: true, rows: [] } : p === "/api/settings/hub/run" ? { ok: true, initialized: true, enabled: true } : p === "/api/settings/hub/setup" ? { v: 1, initialized: false, incomplete: false, existingFleet: false } : { ok: true, operation: null, display: null });
  };
  (await import("/assets/app-i18n.js")).setLang("en", { store: false });
  const { HubSection } = await import("/ui/js/settings-hub-section.js");
  if (hash) pg.window.location.hash = hash;
  await pg.mount(h(HubSection, { hubHost, hubOrigin: hubHost ? "https://hub.example.test:19443" : "", overPublicLink: false }));
  // The fold follows the connection card's reported state (an effect after its read): wait for the state this case expects.
  await until(() => { const c = pg.root.querySelector("#hub-connection"); return c && c.getAttribute("data-state") !== "unknown" && (hubHost ? pg.root.querySelector(".hub-run-settings a") : pg.root.querySelector("#hub-setup"))
    && (!folded || pg.root.querySelector(".hub-setup-folded #hub-setup")); });
  await settle(10);
  return pg;
}
const order = (pg: AppPage) => [...pg.root.querySelectorAll("#hub-connection, #hub-setup")].map((el: any) => el.id);

describe("M-2921: the Hub setup card's place", () => {
  it("not connected: the connection card first, then 設定 Hub, open", async () => {
    const pg = await section({ state: "unpaired" });
    expect(order(pg)).toEqual(["hub-connection", "hub-setup"]);
    expect(pg.root.querySelector(".hub-setup-folded")).toBeNull();
  });
  it("connected: 設定 Hub folds into one closed line under the connection card", async () => {
    const pg = await section(paired, true);
    await new Promise(r => setTimeout(r, 1000)); await settle(10);                    // the fold stays after the cards' later re-reads
    expect(order(pg)).toEqual(["hub-connection", "hub-setup"]);
    const folded = pg.root.querySelector(".hub-setup-folded");
    expect(folded?.open).toBeFalsy(); expect(folded?.querySelector("summary")?.textContent).toBe("Set up a Hub");
    expect(folded?.querySelector("#hub-setup")).toBeTruthy();
  });
  // M-5075 (A1, A8): one thing leads the page, and the cards are moved and folded, never made anew.
  const cards = (pg: AppPage) => ({ first: (pg.root.querySelector(".s-hub-section") as any).children[0].className, fold: pg.root.querySelector(".s-hub-connect-fold") as any, card: pg.root.querySelector("#hub-connection") as any });
  it("while a Hub is being set up here, the card for joining one folds to a line; cancelled, it is back, the same card", async () => {
    const pg = await section({ state: "unpaired" }), before = cards(pg), press = async (label: string) => { fire([...pg.root.querySelectorAll("#hub-setup button")].find((b: any) => b.textContent.trim() === label) as any, "click"); await settle(10); };
    expect([before.fold.open, before.fold.querySelector("summary").hidden]).toEqual([true, true]);
    await press("Set up on this computer"); const open = cards(pg);
    expect([!!open.fold.open, open.fold.querySelector("summary").hidden, open.fold.querySelector("summary").textContent, open.card === before.card]).toEqual([false, false, "Connect this Fleet to a Hub", true]);
    await press("Cancel setup"); const back = cards(pg);
    expect([back.fold.open, back.fold.querySelector("summary").hidden, back.card === before.card, order(pg)]).toEqual([true, true, true, ["hub-connection", "hub-setup"]]);
  });
  it("on a Hub's own computer this Hub leads, with its sign-in link; joining another is last and folded, unless this Fleet has a connection or somebody came for it", async () => {
    const look = async (pairing: unknown, hash = "") => { const pg = await section(pairing, false, { hubHost: true, hash }), c = cards(pg), link = pg.root.querySelector(".hub-run-settings a"); const seen = [c.first, !!c.fold.open, link?.getAttribute("href") ?? null, link?.textContent ?? null]; mounted.splice(mounted.indexOf(pg), 1); await pg.unmount(); pg.restore(); return seen; };
    expect(await look({ state: "unpaired" })).toEqual(["s-hub-own", false, "https://hub.example.test:19443/ui/hub", "Open Hub sign-in"]);
    expect((await look(paired))[1]).toBe(true);
    expect((await look({ state: "unpaired" }, "#join=x"))[1]).toBe(true);
  });
});
