/** #6243: over a public link the person isn't at the AgEnD computer, so no card on the Hub tab that a link offers calls it "this computer". On the computer's own page no word changes. */
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";

const HERE = /this computer|這台電腦/i;
const pages: AppPage[] = []; let words: any, setup: any, member: any, i18n: any;
beforeAll(async () => { const p = page(); words = await import("/ui/js/settings-link-words.js" as string); setup = await import("/ui/js/settings-hub-setup.js" as string); member = await import("/ui/js/settings-hub-member-address.js" as string); await import("/ui/js/settings-hub-web-address.js" as string); await import("/ui/js/settings-hub-preview.js" as string); i18n = await import("/assets/app-i18n.js"); p.restore(); });
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } vi.unstubAllGlobals(); });
const open = (link: "" | "fixed" | "temporary", lang: string) => {
  const p = page({ url: "http://127.0.0.1:19290/settings/hub", storage: { agend_lang: lang } }); pages.push(p); p.document.body.dataset.hubSetup = "1"; i18n.setLang(lang, { store: false });
  if (link) p.document.body.dataset.publicLink = "1"; if (link === "fixed") p.document.body.dataset.fixedLink = "verified"; return p;
};
/** Every text of the cards a link offers that says "this computer": its language, full key and words. */
const CARDS = { "settings-hub-setup": "hubSetupReady", "settings-hub-setup-strings": "hubSetup", "settings-hub-web-address": "hubWebAddress", "settings-hub-member-address": "hubMemberAddress", "settings-hub-preview": "hubPreview" };
const texts = Object.entries(CARDS).flatMap(([file, ns]) => [...readFileSync(new URL(`../src/ui/${file}.js`, import.meta.url), "utf8").matchAll(/(\w+): "([^"]*(?:[Tt]his computer|這台電腦)[^"]*)"/g)]
  .map(m => ({ lang: m[2]!.includes("這台電腦") ? "zh-TW" : "en", key: `${ns}.${m[1]!}`, text: m[2]! })));
const said = (lang: string, link: "" | "fixed" | "temporary") => { open(link, lang); return texts.filter(x => x.lang === lang).map(x => ({ ...x, now: words.atAgendComputer(x.key) as string })); };

describe("the AgEnD computer by its name over a link", () => {
  it.each(["en", "zh-TW"])("on the computer's own page every text is as it was (%s)", lang => {
    const all = said(lang, ""); expect(all.length).toBeGreaterThan(20); for (const x of all) expect(x.now, x.key).toBe(x.text);
  });
  it.each([["en", "fixed"], ["en", "temporary"], ["zh-TW", "fixed"], ["zh-TW", "temporary"]] as const)("%s over the %s link: each text names it and keeps its places for values", (lang, link) => {
    for (const x of said(lang, link)) { expect(x.now, x.key).not.toMatch(HERE); expect(x.now, x.key).toContain("AgEnD"); expect(x.now.match(/\{\d\}/g), x.key).toEqual(x.text.match(/\{\d\}/g)); expect(x.now, x.key).not.toMatch(/\p{Script=Han}AgEnD/u); }
  });
  it("the sentence that would name AgEnD twice has its own words", () => {
    open("fixed", "en"); expect(words.atAgendComputer("hubSetup.besideFleet")).toBe("Your Fleet already runs on the AgEnD computer. The Hub runs beside it, and your Fleet's settings stay as they are.");
  });
  it.each([["en", ""], ["en", "fixed"], ["en", "temporary"], ["zh-TW", ""], ["zh-TW", "fixed"], ["zh-TW", "temporary"]] as const)("only the page's own words change: a Fleet keeps the name its owner gave it (%s, link: %j)", (lang, link) => {
    open(link, lang); const names = ["This computer", "Lab: this computer", "這台電腦", "我的這台電腦", "Costs $1 {0}"];
    for (const followed of [0, 2]) { const done = member.outcomeText({ state: "ready", followed, reconnect: names.map((label, i) => ({ id: String(i), label })) }, 9555); for (const name of names) expect(done).toContain(name); }
  });
  it.each([["en", "this computer", "On the AgEnD computer, this computer leads only to itself."], ["zh-TW", "這台電腦", "在 AgEnD 電腦上，這台電腦 只會指向電腦自己。"]])("a value goes in after the change, in a sentence that itself names the computer (%s)", (lang, value, now) => {
    open("fixed", lang); expect(words.atAgendComputer("hubSetup.placeSelf", value)).toContain(now);
  });
  it.each([["en", "", "Run a team Hub on this computer.", "Set up on this computer"], ["en", "fixed", "Run a team Hub on the AgEnD computer.", "Set up on the AgEnD computer"],
    ["zh-TW", "", "在這台電腦執行團隊 Hub。", "在這台電腦設定"], ["zh-TW", "fixed", "在 AgEnD 電腦執行團隊 Hub。目錄會驗證登入。你指定的管理員", "在 AgEnD 電腦設定"]] as const)("the setup card (%s, link: %j)", async (lang, link, lead, button) => {
    const p = open(link, lang); vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ v: 1, initialized: false, incomplete: false, existingFleet: true }) })));
    await p.mount(h(setup.HubSetupSettings, {})); await settle(12); expect(p.root.textContent).toContain(lead); const start = [...p.root.querySelectorAll("button")].find((b: any) => b.textContent === button) as any; expect(start).toBeTruthy();
    start.click(); await settle(8); if (link) expect(p.root.textContent).not.toMatch(HERE); else expect(p.root.textContent).toMatch(HERE);
  });
});
