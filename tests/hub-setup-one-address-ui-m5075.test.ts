/** M-5075 (A2): the setup's one question about the address, mounted; the server's answers are given here. */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
let mod: any, i18n: any; const pages: AppPage[] = [], asked: string[] = [];
beforeAll(async () => { const p = page(); mod = await import("/ui/js/settings-hub-setup.js"); i18n = await import("/assets/app-i18n.js"); p.restore(); });
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } vi.unstubAllGlobals(); asked.length = 0; });
const ONE = ["192.0.2.10"], TWO = ["192.0.2.10", "198.51.100.7"];
async function step1({ addresses, place, existingFleet = false, url = "http://127.0.0.1:19290/settings/hub" }: { addresses?: string[]; place?: unknown; existingFleet?: boolean; url?: string } = {}) {
  const p = page({ url, storage: { agend_lang: "en" } }); pages.push(p); p.document.body.dataset.hubSetup = "1"; i18n.setLang("en", { store: false });
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: any = {}) => { if (path.endsWith("/address")) asked.push(JSON.parse(init.body).host); return { ok: true, status: 200, json: async () => path.endsWith("/address") ? place : { v: 1, initialized: false, incomplete: false, existingFleet, ...(addresses ? { addresses } : {}) } }; }));
  await p.mount(h(mod.HubSetupSettings, {})); await settle(12); press(p, "Set up on this computer"); await settle(5); return p;
}
const press = (p: AppPage, text: string) => fire([...p.root.querySelectorAll("button")].find((b: any) => b.textContent === text) as any, "click");
const el = (p: AppPage, name: string) => p.root.querySelector("#hubSetup-" + name) as any;
const fill = async (p: AppPage, name: string, value: string) => { const e = el(p, name); e.value = value; fire(e, e.tagName === "SELECT" ? "change" : "input"); await settle(3); };
const go = async (p: AppPage) => { fire(p.root.querySelector("form") as any, "submit"); await settle(15); };
const fields = (p: AppPage) => ["webOrigin", "memberOrigin", "webHost", "webPort", "memberHost", "memberPort"].map(k => el(p, k).value);
const at = (p: AppPage) => p.root.querySelector("#hubSetup-realm") ? "directory" : "address", said = (p: AppPage) => p.root.querySelector(".hub-setup-place")?.textContent ?? "", error = (p: AppPage) => p.root.textContent;

describe("one answer gives the rest", () => {
  it.each([
    ["hub.example.test", "https://hub.example.test:19443", "https://hub.example.test:19444", "19443", "19444"],
    ["https://hub.example.test", "https://hub.example.test:19443", "https://hub.example.test:19444", "19443", "19444"],
    ["Hub.Example.test:8443/", "https://hub.example.test:8443", "https://hub.example.test:8444", "8443", "8444"],
    ["https://hub.example.test:443", "https://hub.example.test", "https://hub.example.test:19444", "19443", "19444"],
    ["hub.example.test:65535", "https://hub.example.test:65535", "https://hub.example.test:65534", "65535", "65534"],
    ["192.0.2.10", "https://192.0.2.10:19443", "https://192.0.2.10:19444", "19443", "19444"],
    ["[2001:db8::5]", "https://[2001:db8::5]:19443", "https://[2001:db8::5]:19444", "19443", "19444"],
  ])("%s", (text, webOrigin, memberOrigin, webPort, memberPort) => { expect(mod.setupAddress(text)).toMatchObject({ webOrigin, memberOrigin, webPort, memberPort }); });
  it.each(["", "  ", "http://hub.example.test", "ftp://x", "hub.example.test/path", "user:pw@hub.example.test", "hub.example.test.", "hub.example.test:0", "hub.example.test:99999", "a b", "hub.example.test?x=1"])("%j is no address", text => { expect(mod.setupAddress(text)).toBeNull(); });
});
describe("step 1", () => {
  it("a name that leads here goes straight on: one lookup, everything filled in, and the sentence says it", async () => {
    const p = await step1({ addresses: TWO, place: { place: "here", listen: "198.51.100.7" } }); await fill(p, "address", "hub.example.test"); expect(asked).toEqual([]);
    expect(p.root.querySelector(".hub-setup-plan")!.textContent).toBe("People open https://hub.example.test:19443. Fleets connect to https://hub.example.test:19444.");
    await go(p); expect([at(p), asked]).toEqual(["directory", ["hub.example.test"]]); press(p, "Back"); await settle(5);
    expect(fields(p)).toEqual(["https://hub.example.test:19443", "https://hub.example.test:19444", "198.51.100.7", "19443", "198.51.100.7", "19444"]);
    expect(p.root.querySelector(".hub-setup-plan")!.textContent).toContain("This computer listens on 198.51.100.7, ports 19443 and 19444.");
    await go(p); expect([at(p), asked.length]).toEqual(["directory", 1]);
  });
  it.each([["elsewhere", "leads to another address"], ["unresolved", "can't be found yet"]])("%s: said once, the address of this computer is asked for, and the next Continue goes on", async (place, words) => {
    const p = await step1({ addresses: TWO, place: { place } }); await fill(p, "address", "hub.example.test"); await go(p);
    expect(at(p)).toBe("address"); expect(said(p)).toContain(words); await go(p); expect(at(p)).toBe("address"); expect(error(p)).toContain("Enter which address of this computer the Hub uses");
    await fill(p, "listenOn", "198.51.100.7"); await go(p); expect([at(p), asked.length]).toEqual(["directory", 1]);
  });
  it("this computer's own name, which leads to itself: its one address is used without a question; with several, it asks", async () => {
    const one = await step1({ addresses: ONE, place: { place: "self" } }); await fill(one, "address", "hub.example.test"); await go(one); expect(at(one)).toBe("directory");
    const two = await step1({ addresses: TWO, place: { place: "self" } }); await fill(two, "address", "hub.example.test"); await go(two); expect([at(two), said(two).includes("leads only to itself")]).toEqual(["address", true]);
  });
  it("only this computer: allowed, and said first", async () => {
    const p = await step1({ addresses: ONE, place: { place: "this-computer", listen: "127.0.0.1" } }); await fill(p, "address", "localhost"); await go(p); expect([at(p), said(p).includes("Only this computer can open this Hub"), el(p, "listenOn")]).toEqual(["address", true, null]);
    await go(p); expect(at(p)).toBe("directory");
  });
  it("the name this page is open at is refused before any lookup, whatever the port", async () => {
    const p = await step1({ addresses: ONE, place: { place: "here", listen: "192.0.2.10" }, url: "http://hub.example.test:19290/settings/hub" }); await fill(p, "address", "hub.example.test:8443"); await go(p);
    expect([at(p), asked]).toEqual(["address", []]); expect(error(p)).toContain("The Hub needs a different name");
  });
  it("what was changed by hand wins over the answer and over the lookup; a new name is looked up again", async () => {
    const p = await step1({ addresses: TWO, place: { place: "here", listen: "192.0.2.10" } }); await fill(p, "address", "hub.example.test"); await fill(p, "memberPort", "20000"); await fill(p, "memberHost", "198.51.100.7"); await fill(p, "address", "other.example.test:8443"); await go(p); press(p, "Back"); await settle(5);
    expect(fields(p)).toEqual(["https://other.example.test:8443", "https://other.example.test:8444", "192.0.2.10", "8443", "198.51.100.7", "20000"]); await fill(p, "address", "third.example.test"); await go(p); expect(asked).toEqual(["other.example.test", "third.example.test"]);
  });
  it("an address of this computer is one press, and 443 says that a reverse proxy passes it on", async () => {
    const p = await step1({ addresses: TWO, place: { place: "here", listen: "192.0.2.10" } }); press(p, "192.0.2.10"); await settle(3); expect(el(p, "address").value).toBe("192.0.2.10");
    await fill(p, "address", "hub.example.test:443"); expect(p.root.querySelector(".hub-setup-plan")!.textContent).toContain("Port 443 needs a reverse proxy that passes it on to port 19443 on this computer.");
  });
  it("without the address list (the fixed link, an older server) nothing is looked up, and the address of this computer is typed", async () => {
    const p = await step1(); await fill(p, "address", "hub.example.test"); await go(p); expect([at(p), asked, (p.root.querySelector("details") as any).open]).toEqual(["address", [], true]);
    await fill(p, "webHost", "192.0.2.10"); await fill(p, "memberHost", "192.0.2.10"); await go(p); expect(at(p)).toBe("directory");
  });
  it("beside a Fleet: a sentence, and the matching use is already chosen", async () => {
    const p = await step1({ addresses: ONE, existingFleet: true }); expect(el(p, "coexistence").value).toBe("same-user-pilot"); expect(p.root.textContent).toContain("The Hub runs beside it");
    const q = await step1({ addresses: ONE }); expect(el(q, "coexistence").value).toBe("dedicated"); expect(q.root.textContent).not.toContain("The Hub runs beside it");
  });
});
