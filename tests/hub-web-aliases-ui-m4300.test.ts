/**
 * M-4300: fleet Settings → Hub → "Also accept these addresses", through the real card and its real client with fetch
 * answered here: the list, Add (prepare + commit of the whole list), Remove, each refusal in words (never a raw code),
 * the cap, a non-owner sees nothing, and zh-TW.
 */
import { afterEach, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

type Answer = { status?: number; body: unknown };
const mounted: AppPage[] = [];
afterEach(async () => { for (const pg of mounted.splice(0)) { await pg.unmount(); pg.restore(); } delete (globalThis as any).fetch; });

async function fixture(opts: { language?: string; aliases?: string[]; read?: Answer; prepare?: (body: any) => Answer; commit?: (body: any) => Answer } = {}) {
  const pg = page({ url: "http://127.0.0.1:19280/settings/hub", storage: { agend_tour_done: "1" } }); mounted.push(pg);
  const calls: Array<{ path: string; method: string; body: any }> = [];
  (globalThis as any).fetch = async (path: string, options: any = {}) => {
    const body = options.body ? JSON.parse(options.body) : undefined;
    calls.push({ path, method: options.method ?? "GET", body });
    const a: Answer = path.endsWith("/prepare") ? (opts.prepare ?? (b => ({ body: { ok: true, ref: "r".repeat(32), expiresAt: Date.now() + 300_000, summary: { field: "web-aliases", from: [], to: b.aliases } } })))(body)
      : path.endsWith("/commit") ? (opts.commit ?? (() => ({ body: { ok: true, receiptId: "x", summary: {} } })))(body)
      : (opts.read ?? { body: { ok: true, webOrigin: "https://hub.example.com", aliases: opts.aliases ?? [], max: 4 } });
    return { ok: (a.status ?? 200) < 300, status: a.status ?? 200, json: async () => a.body };
  };
  const i18n = await import("/assets/app-i18n.js"); i18n.setLang(opts.language ?? "en", { store: false });
  const mod = await import("/ui/js/settings-hub-web-aliases.js");
  await pg.mount(h(mod.HubWebAliasesSettings, {})); await settle(6);
  const q = (s: string) => pg.root.querySelector(s) as any;
  const button = (text: string) => (Array.from(pg.root.querySelectorAll("button")) as any[]).find(b => b.textContent.trim() === text);
  const add = async (v: string) => { const el = q(".hub-web-aliases input"); el.value = v; fire(el, "input"); await settle(); fire(q(".hub-web-aliases form"), "submit"); await settle(8); };
  const text = () => pg.root.textContent ?? "";
  return { pg, calls, q, button, add, text };
}

describe("Also accept these addresses", () => {
  it("shows none, adds an address as the whole list (prepare, then commit with its ref), and shows it", async () => {
    const f = await fixture();
    expect(f.text()).toContain("Also accept these addresses");
    expect(f.text()).toContain("None.");
    await f.add("hub.example.org");
    expect(f.calls.filter(c => c.method === "POST").map(c => [c.path, c.body])).toEqual([
      ["/api/settings/hub/web-aliases/prepare", { aliases: ["https://hub.example.org"] }],
      ["/api/settings/hub/web-aliases/commit", { ref: "r".repeat(32) }]]);
    expect(f.q(".hub-alias-list").textContent).toContain("hub.example.org");
    expect(f.text()).toContain("Saved.");
  });
  it("Remove sends the list without it", async () => {
    const f = await fixture({ aliases: ["https://a.example.org", "https://b.example.org"] });
    const rm = Array.from(f.pg.root.querySelectorAll(".hub-alias-list li")).find((li: any) => li.textContent.includes("a.example.org")) as any;
    fire(rm.querySelector("button"), "click"); await settle(8);
    expect(f.calls.find(c => c.path.endsWith("/prepare"))!.body).toEqual({ aliases: ["https://b.example.org"] });
    expect(f.q(".hub-alias-list").textContent).not.toContain("a.example.org");
  });
  for (const [problem, words] of [["duplicate", "already in the list"], ["hub-address", "already the Hub address"],
    ["member-address", "Fleet connection address"], ["too-many", "up to 4 other addresses"], ["invalid", "isn't an https address"]] as const) {
    it(`the "${problem}" refusal is said in words`, async () => {
      const f = await fixture({ prepare: () => ({ status: 400, body: { ok: false, code: "invalid", problem } }) });
      await f.add("hub.example.org");
      expect(f.q(".hub-web-aliases .err").textContent).toContain(words);
      expect(f.q(".hub-web-aliases .err").textContent).not.toContain(problem);
    });
  }
  it("a change meanwhile is said in words", async () => {
    const f = await fixture({ commit: () => ({ status: 409, body: { ok: false, code: "stale" } }) });
    await f.add("hub.example.org");
    expect(f.q(".err").textContent).toContain("changed in the meantime");
  });
  it("a non-https address is refused before anything is sent", async () => {
    const f = await fixture();
    await f.add("http://hub.example.org");
    expect(f.calls.some(c => c.method === "POST")).toBe(false);
    expect(f.q(".err").textContent).toContain("isn't an https address");
  });
  it("at the cap there's no Add field", async () => {
    const f = await fixture({ aliases: ["https://a.example.org", "https://b.example.org", "https://c.example.org", "https://d.example.org"] });
    expect(f.q(".hub-web-aliases")).toBeTruthy();
    expect(f.q(".hub-web-aliases input")).toBeNull();
  });
  it("over the fixed link, where this route isn't passed (a bare 404), the card hides", async () => {
    const f = await fixture({ read: { status: 404, body: { error: "public web request refused" } } });   // the gateway's refusal
    expect(f.q(".hub-web-aliases")).toBeNull();
  });
  it("a non-owner sees nothing", async () => {
    const f = await fixture({ read: { status: 403, body: { ok: false, code: "host_session_required" } } });
    expect(f.q(".hub-web-aliases")).toBeNull();
  });
  it("zh-TW", async () => {
    const f = await fixture({ language: "zh-TW", aliases: ["https://a.example.org"] });
    expect(f.text()).toContain("也接受這些位址");
    expect(f.button("移除")).toBeTruthy();
    expect(f.text()).not.toMatch(/；/);
  });
});
