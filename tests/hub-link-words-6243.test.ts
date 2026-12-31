/** #6243: over a public link the person isn't at the AgEnD computer, so no card on the Hub tab that a link offers calls it "this computer". On the computer's own page no word changes. */
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";

const HERE = /this computer|這台電腦/i;
const pages: AppPage[] = []; let words: any, setup: any, i18n: any;
beforeAll(async () => { const p = page(); words = await import("/ui/js/settings-link-words.js" as string); setup = await import("/ui/js/settings-hub-setup.js" as string); i18n = await import("/assets/app-i18n.js"); p.restore(); });
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } vi.unstubAllGlobals(); });
const open = (link: "" | "fixed" | "temporary", lang: string) => {
  const p = page({ url: "http://127.0.0.1:19290/settings/hub", storage: { agend_lang: lang } }); pages.push(p); p.document.body.dataset.hubSetup = "1"; i18n.setLang(lang, { store: false });
  if (link) p.document.body.dataset.publicLink = "1"; if (link === "fixed") p.document.body.dataset.fixedLink = "verified"; return p;
};
/** Only the setup card's texts pass their key. */
const ownKey = (file: string, key: string) => file === "settings-hub-setup-strings" ? key : "";
/** Every text of the cards a link offers that says "this computer". */
const texts = ["settings-hub-setup", "settings-hub-setup-strings", "settings-hub-web-address", "settings-hub-member-address", "settings-hub-preview"]
  .flatMap(f => [...readFileSync(new URL(`../src/ui/${f}.js`, import.meta.url), "utf8").matchAll(/(\w+): "([^"]*(?:[Tt]his computer|這台電腦)[^"]*)"/g)].map(m => [f, m[1]!, m[2]!] as const));

describe("the AgEnD computer by its name over a link", () => {
  it("on the computer's own page every text is as it was", () => {
    expect(texts.length).toBeGreaterThan(40); open("", "en"); for (const [f, key, text] of texts) expect(words.atAgendComputer(text, ownKey(f, key)), `${f} ${key}`).toBe(text);
  });
  it.each(["fixed", "temporary"] as const)("over the %s link each text names it and keeps its places for values", link => {
    open(link, "en"); for (const [f, key, text] of texts) {
      const said = words.atAgendComputer(text, ownKey(f, key)); expect(said, `${f} ${key}`).not.toMatch(HERE); expect(said, `${f} ${key}`).toContain("AgEnD"); expect(said.match(/\{\d\}/g), `${f} ${key}`).toEqual(text.match(/\{\d\}/g)); expect(said, `${f} ${key}`).not.toMatch(/\p{Script=Han}AgEnD/u); }
  });
  it("the sentence that would name AgEnD twice has its own words", () => {
    open("fixed", "en"); expect(words.atAgendComputer("AgEnD already runs on this computer.", "besideFleet")).toBe("Your Fleet already runs on the AgEnD computer. The Hub runs beside it, and your Fleet's settings stay as they are.");
  });
  it.each([["en", "", "Run a team Hub on this computer.", "Set up on this computer"], ["en", "fixed", "Run a team Hub on the AgEnD computer.", "Set up on the AgEnD computer"],
    ["zh-TW", "", "在這台電腦執行團隊 Hub。", "在這台電腦設定"], ["zh-TW", "fixed", "在 AgEnD 電腦執行團隊 Hub。目錄會驗證登入。你指定的管理員", "在 AgEnD 電腦設定"]] as const)("the setup card (%s, link: %j)", async (lang, link, lead, button) => {
    const p = open(link, lang); vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ v: 1, initialized: false, incomplete: false, existingFleet: true }) })));
    await p.mount(h(setup.HubSetupSettings, {})); await settle(12); expect(p.root.textContent).toContain(lead); const start = [...p.root.querySelectorAll("button")].find((b: any) => b.textContent === button) as any; expect(start).toBeTruthy();
    start.click(); await settle(8); if (link) expect(p.root.textContent).not.toMatch(HERE); else expect(p.root.textContent).toMatch(HERE);
  });
});
