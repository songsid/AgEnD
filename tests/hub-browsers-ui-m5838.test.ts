/** M-5838 (#6110): "Registered browsers" for a person and for administrators, and the sign-in page's line about this browser. */
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let ui: any, words: any; const pages: AppPage[] = [], NOW = Date.UTC(2026, 11, 29, 4), DAY = 86_400_000;
beforeAll(async () => { const p = page(); ui = await import("/ui/js/hub-browsers.js" as string); words = await import("/assets/app-i18n.js" as string); p.restore(); });
afterEach(async () => { for (const p of pages.splice(0).reverse()) { await p.unmount(); p.restore(); } vi.restoreAllMocks(); delete (globalThis as any).fetch; });
const row = (id: string, over = {}) => ({ id, address: "https://hub.example.org", browser: "Chrome on Windows", registeredAt: NOW - 40 * DAY, usedAt: NOW, current: false, ...over });
async function mount(admin: boolean, answer: any, language = "en") {
  const p = page({ url: "http://127.0.0.1/ui/hub", storage: { agend_lang: language } }); pages.push(p); words.setLang(language, { store: false });
  const client = { myBrowsers: vi.fn(async () => answer), allBrowsers: vi.fn(async () => answer), removeBrowser: vi.fn(async () => ({ ok: true })) };
  await p.mount(h(ui.RegisteredBrowsers, { client, scope: "s", admin })); await settle(10);
  const press = async (text: string) => { fire((Array.from(p.window.document.querySelectorAll("button")) as any[]).filter(b => b.textContent.trim() === text).at(-1), "click"); await settle(10); };
  return { p, client, press, text: () => p.root.textContent ?? "" };
}
it("shows a person's browsers, marks this one, and says when there are none", async () => {
  const f = await mount(false, { ok: true, browsers: [row("a", { current: true }), row("b", { browser: "", usedAt: NOW - DAY })] });
  expect(f.client.myBrowsers).toHaveBeenCalledWith("s"); expect(f.text()).toContain("Chrome on Windows"); expect(f.text().match(/This browser/g)).toHaveLength(1); expect(f.text()).toContain("Unknown browser"); expect(f.text()).toContain("hub.example.org"); expect(f.text()).not.toContain("Codes that");
  expect((await mount(false, { ok: true, browsers: [] })).text()).toContain("You have no registered browsers.");
  expect((await mount(false, { ok: false, status: 503 })).text()).toContain("Couldn't load the registered browsers.");
});
it("shows an administrator whose each one is, codes that weren't sent, and searches", async () => {
  const f = await mount(true, { ok: true, browsers: [row("a", { name: "Anna Lin", login: "anna" })], more: true, unknownNames: 3, limitsFullAt: NOW, failed: [{ at: NOW, login: "ben", address: "https://hub.example.org", reason: "limit" }, { at: NOW, login: "", address: "https://hub.example.org", reason: "directory" }] });
  for (const words of ["Anna Lin (anna)", "Showing the 1 most recently used", "This account reached the limit of 20 codes a day.", "The organization directory didn't answer.", "matches no account: 3", "a limit was full at"]) expect(f.text()).toContain(words);
  const input = f.p.root.querySelector("input[type=search]") as any; input.value = " ben "; fire(input, "input"); await settle(); fire(f.p.root.querySelector("form"), "submit"); await settle(10);
  expect(f.client.allBrowsers.mock.calls).toEqual([["s", ""], ["s", "ben"]]);
});
it("speaks Traditional Chinese, browser names included", async () => {
  const f = await mount(true, { ok: true, browsers: [row("a", { name: "Anna", login: "anna" })], unknownNames: 0, failed: [] }, "zh-TW");
  for (const words of ["已登記的瀏覽器", "Windows 上的 Chrome", "沒有寄出的驗證碼", "移除"]) expect(f.text()).toContain(words); expect(f.text()).not.toMatch(/；|hubBrowsers\./);
});
it("names the account this browser is registered for on the sign-in page, with a plain form to change it", async () => {
  for (const [answer, shown] of [[{ signedIn: false, device: { login: "anna" } }, true], [{ signedIn: false }, false]] as const) {
    const p = page({ url: "http://127.0.0.1/ui/hub" }); pages.push(p); words.setLang("en", { store: false }); (globalThis as any).fetch = async () => ({ ok: true, json: async () => answer });
    await p.mount(h(ui.BrowserAccount, {})); await settle(10); const form = p.root.querySelector("form") as any;
    if (!shown) { expect(form).toBeNull(); continue; }
    expect(form.textContent).toContain("This browser is registered for anna."); expect([form.getAttribute("method"), form.getAttribute("action")]).toEqual(["post", "/hub/device/forget"]);
  }
});
it("a page left open goes to the gate's page when its connection is refused because its browser was removed, and only then", async () => {
  const hub = await import("/ui/js/panel-hub.js" as string), { createHubRoomsFixture } = await import("./support/hub-rooms-fixture.js"), { createHubWebClient, setHubClient } = await import("/ui/js/hub-client.js" as string);
  const p = page({ url: "https://hub.example.org/ui/hub" }); pages.push(p); const fx = createHubRoomsFixture(), sources: any[] = []; let removed = false, asked = 0, busy = false;
  const answer = async (path: string, init: any = {}) => { if (path === "/hub/v1/session") asked++; return removed ? { ok: false, status: 401, headers: { get: () => null }, json: async () => ({ code: "device-required" }) } : busy ? { ok: false, status: 503, headers: { get: () => null }, json: async () => ({ code: "backpressure" }) } : fx.fetch(path, init); };
  (globalThis as any).fetch = answer; const real = (globalThis as any).EventSource, reload = vi.fn(); (p.window as any).location.reload = reload;
  (globalThis as any).EventSource = class { readyState = 0; on = new Map<string, (() => void)[]>(); constructor() { sources.push(this); } addEventListener(n: string, f: () => void) { this.on.set(n, [...this.on.get(n) ?? [], f]); } close() { this.readyState = 2; } refuse() { this.readyState = 2; for (const f of this.on.get("error") ?? []) f(); } };
  const client = createHubWebClient({ fetchImpl: answer }); setHubClient(client);
  try {
    await p.mount(h(() => { hub.useSession(); return null; }, {})); await settle(20); expect(sources).toHaveLength(1);
    busy = true; asked = 0; sources[0].refuse(); await settle(20); expect(asked).toBe(1); expect(reload).not.toHaveBeenCalled(); busy = false;
    await vi.waitFor(() => expect(sources).toHaveLength(2), { timeout: 6000 }); removed = true; sources[1].refuse(); await settle(20);
    expect(reload).toHaveBeenCalledTimes(1);
  } finally { (globalThis as any).EventSource = real; setHubClient(null); }
}, 15_000);
it("asks before Hub email is turned off while an external address needs codes, and only then", async () => {
  const { HubEmailAdmin } = await import("/ui/js/hub-email.js" as string);
  for (const [deviceGates, answer, saves] of [[true, "Cancel", 0], [true, "Turn off", 1], [false, "", 1]] as const) {
    const p = page({ url: "https://hub.example.test/ui/hub/admin" }); pages.push(p); words.setLang("en", { store: false });
    const saved = { ok: true, enabled: true, host: "mail.example.test", port: 25, security: "none", user: "", sender: "hub@example.test", senderName: "", language: "follow", deviceGates }, save = vi.fn(async (_scope: string, value: any) => ({ ...saved, ...value }));
    const asked = vi.fn((_text: string) => answer === "Turn off"); (globalThis as any).confirm = asked; (p.window as any).confirm = asked;
    await p.mount(h(HubEmailAdmin, { client: { emailAdmin: async () => saved, saveEmailAdmin: save }, scope: "s" })); await settle(20);
    const box = p.root.querySelector("input[role=switch]") as any; box.checked = false; fire(box, "change"); await settle(20); fire(p.root.querySelector("form"), "submit"); await settle(20);
expect(asked).toHaveBeenCalledTimes(answer ? 1 : 0); if (answer) expect(asked.mock.calls[0]![0]).toContain("new browsers can't get in there");
    expect(save, `${deviceGates} ${answer}`).toHaveBeenCalledTimes(saves);
  }
});
it("keeps each date with its label, and its styles in a sheet every Hub page loads", async () => {
  const f = await mount(true, { ok: true, browsers: [row("a", { name: "Anna Lin", login: "anna" })], unknownNames: 0, failed: [] });
  const parts = (Array.from(f.p.root.querySelectorAll(".hub-parts")) as any[]).map(x => Array.from(x.querySelectorAll("span")).map((s: any) => s.textContent));
  expect(parts).toEqual([["Anna Lin (anna)", "hub.example.org"], [expect.stringMatching(/^Registered .*\d{4}$/), expect.stringMatching(/^Last used .*\d{4}$/)]]);
  const css = (name: string) => readFileSync(new URL(`../src/ui/shared/${name}`, import.meta.url), "utf8"); expect(css("app.css")).toContain(".hub-browsers-find input"); expect(css("hub-signin.css")).not.toContain(".hub-browsers-find");
});
