/**
 * M-4300, M-5838: fleet Settings → Hub → "Internal addresses" and "External addresses", through the real cards and their real
 * client with fetch answered here: every change sends both lists; a switch asks first; without Hub email an address is added
 * only by its own button; each refusal is in words (never a raw code); a non-owner sees nothing; zh-TW.
 */
import { afterEach, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

type Answer = { status?: number; body: unknown };
const A = "https://a.example.org", B = "https://b.example.org", OFFICE = "https://office.example.com";
const mounted: AppPage[] = [];
afterEach(async () => { for (const pg of mounted.splice(0)) { await pg.unmount(); pg.restore(); } delete (globalThis as any).fetch; });

async function fixture(opts: { language?: string; external?: Record<string, string>; internal?: string[]; email?: string; read?: Answer; prepare?: (body: any) => Answer; commit?: (body: any) => Answer } = {}) {
  const pg = page({ url: "http://127.0.0.1:19280/settings/hub", storage: { agend_tour_done: "1" } }); mounted.push(pg);
  const calls: Array<{ path: string; method: string; body: any }> = [];
  const external = Object.entries(opts.external ?? {}).map(([origin, verify]) => ({ origin, verify }));
  (globalThis as any).fetch = async (path: string, options: any = {}) => {
    const body = options.body ? JSON.parse(options.body) : undefined;
    calls.push({ path, method: options.method ?? "GET", body });
    const a: Answer = path.endsWith("/prepare") ? (opts.prepare ?? (b => ({ body: { ok: true, ref: "r".repeat(32), expiresAt: Date.now() + 300_000, summary: { field: "web-addresses", from: {}, to: b.addresses } } })))(body)
      : path.endsWith("/commit") ? (opts.commit ?? (() => ({ body: { ok: true, receiptId: "x", summary: {} } })))(body)
      : (opts.read ?? { body: { ok: true, webOrigin: "https://hub.example.com", external, internal: opts.internal ?? [], email: opts.email ?? "ready", max: 4, aliases: external.map(x => x.origin) } });
    return { ok: (a.status ?? 200) < 300, status: a.status ?? 200, json: async () => a.body };
  };
  const i18n = await import("/assets/app-i18n.js" as string); i18n.setLang(opts.language ?? "en", { store: false });
  const mod = await import("/ui/js/settings-hub-web-aliases.js" as string);
  await pg.mount(h(mod.HubWebAliasesSettings, {})); await settle(6);
  const card = (list: "external" | "internal") => pg.root.querySelector(`[data-section=${list === "external" ? "hub-aliases" : "hub-internal-addresses"}]`) as any;
  const button = (text: string, within: any = pg.root) => (Array.from(within.querySelectorAll("button")) as any[]).find(b => b.textContent.trim() === text);
  const press = async (text: string, within?: any) => { fire(button(text, within), "click"); await settle(8); };
  const add = async (list: "external" | "internal", v: string) => { const el = card(list).querySelector("form:not(.hub-preview-address) input"); el.value = v; fire(el, "input"); await settle(); fire(card(list).querySelector("form:not(.hub-preview-address)"), "submit"); await settle(8); };
  const row = (origin: string) => (Array.from(card("external").querySelectorAll("li")) as any[]).find(li => li.textContent.includes(origin.slice(8)));
  const toggle = async (origin: string) => { const el = row(origin).querySelector("input[type=checkbox]"); el.checked = !el.checked; fire(el, "change"); await settle(8); };
  const sent = () => calls.filter(c => c.path.endsWith("/prepare")).map(c => c.body.addresses);
  return { pg, mod, calls, card, button, press, add, row, toggle, sent, text: () => pg.root.textContent ?? "" };
}
const lists = (external: Record<string, string>, internal: string[] = []) => ({ external: Object.entries(external).map(([origin, verify]) => ({ origin, verify })), internal });

describe("the Hub's internal and external addresses", () => {
  it("saves a preview only on its own row, keeps it on a switch change and allows clearing it", async () => {
    const f = await fixture({ external: { [A]: "on", [B]: "on" } });
    const change = async (value: string) => {
      const form = f.row(B).querySelector(".hub-preview-address"), el = form.querySelector("input");
      el.value = value; fire(el, "input"); await settle(); fire(form, "submit"); await settle(8);
    };
    await change("https://example.org/path"); expect(f.sent()).toEqual([]);
    await change("preview.example.org");
    const pair = { origin: B, verify: "on", preview: "https://preview.example.org" };
    expect(f.sent()[0].external).toEqual([{ origin: A, verify: "on" }, pair]);
    await f.toggle(B); await f.press("Turn off");
    expect(f.sent()[1].external[1]).toEqual({ ...pair, verify: "off" });
    await change(""); expect(f.sent()[2].external[1].preview).toBe("");
  });
  it("adds an external address with its switch on, as both whole lists (prepare, then commit with its ref)", async () => {
    const f = await fixture({ external: { [A]: "unset" }, internal: [OFFICE] });
    await f.add("external", "b.example.org");
    expect(f.calls.filter(c => c.method === "POST").map(c => [c.path, c.body])).toEqual([
      ["/api/settings/hub/web-aliases/prepare", { addresses: lists({ [A]: "unset", [B]: "on" }, [OFFICE]) }], ["/api/settings/hub/web-aliases/commit", { ref: "r".repeat(32) }]]);
    expect(f.row(B).querySelector("input").checked).toBe(true); expect(f.row(A).querySelector("input").checked).toBe(false); expect(f.card("external").textContent).toContain("Saved.");
  });
  it("adds and removes internal addresses, and always shows the Hub's own first without a Remove", async () => {
    const f = await fixture({ external: { [A]: "on" } });
    const own = f.card("internal").querySelector("li"); expect(own.textContent).toContain("hub.example.com"); expect(own.querySelector("button")).toBeNull();
    await f.add("internal", "office.example.com"); expect(f.sent()).toEqual([lists({ [A]: "on" }, [OFFICE])]); expect(f.card("internal").textContent).toContain("Saved.");
    await f.press("Remove", f.card("internal")); await f.press("Remove", f.card("external")); expect(f.sent().slice(1)).toEqual([lists({ [A]: "on" }), lists({})]); expect(f.card("external").textContent).toContain("None.");
  });
  it("asks before a switch changes, says what it does, and Cancel changes nothing", async () => {
    const f = await fixture({ external: { [A]: "on", [B]: "off" } });
    await f.toggle(A); expect(f.row(A).textContent).toContain("Turn off email verification for a.example.org? Anyone on the internet can then open its sign-in page."); expect(f.sent()).toEqual([]);
    await f.press("Cancel"); expect(f.row(A).textContent).not.toContain("Anyone on the internet"); expect(f.row(A).querySelector("input").checked).toBe(true);
    await f.toggle(A); await f.press("Turn off"); await f.toggle(B); expect(f.row(B).textContent).toContain("Everyone who uses this address needs a code and has to sign in again."); await f.press("Turn on");
    expect(f.sent()).toEqual([lists({ [A]: "off", [B]: "off" }), lists({ [A]: "off", [B]: "on" })]);
  });
  it("without Hub email adds an address only by the button that says so, and offers no switch to turn on", async () => {
    const f = await fixture({ email: "no-email", external: { [A]: "off" } });
    expect(f.row(A).querySelector("input").disabled).toBe(true); expect(f.row(A).textContent).toContain("Set up Hub email first");
    await f.add("external", "b.example.org"); expect(f.sent()).toEqual([]); expect(f.card("external").textContent).toContain("Email verification will be off for b.example.org until Hub email is set up.");
    await f.press("Add without email verification"); expect(f.sent()).toEqual([lists({ [A]: "off", [B]: "unset" })]);
  });
  it("while the Hub isn't running adds no external address, and says why", async () => {
    const f = await fixture({ email: "stopped" }); await f.add("external", "b.example.org");
    expect(f.sent()).toEqual([]); expect(f.button("Add without email verification")).toBeUndefined(); expect(f.card("external").textContent).toContain("Turn on Run this Hub first");
  });
  it("a switch that is on can still be turned off when Hub email is gone", async () => {
    const f = await fixture({ email: "no-email", external: { [A]: "on" } }); expect(f.row(A).querySelector("input").disabled).toBe(false);
    await f.toggle(A); await f.press("Turn off"); expect(f.sent()).toEqual([lists({ [A]: "off" })]);
  });
  it.each([["duplicate", "already in the list"], ["other-list", "already in the other list"], ["hub-address", "already the Hub address"], ["member-address", "Fleet connection address"], ["too-many", "up to 4 addresses"],
    ["invalid", "isn't an https address"], ["no-email", "Set up Hub email first"], ["stopped", "Turn on Run this Hub first"], ["choice", "changed in the meantime"]])(`says the "%s" refusal in words`, async (problem, words) => {
    const f = await fixture({ prepare: () => ({ status: 400, body: { ok: false, code: "invalid", problem } }) }); await f.add("external", "b.example.org");
    expect(f.pg.root.querySelector(".err")!.textContent).toContain(words); expect(f.pg.root.querySelector(".err")!.textContent).not.toContain(problem === "invalid" || problem === "stopped" || problem === "choice" ? "code" : problem);
  });
  it("says a change meanwhile in words, and refuses a non-https address before anything is sent", async () => {
    const f = await fixture({ commit: () => ({ status: 409, body: { ok: false, code: "stale" } }) });
    await f.add("internal", "http://office.example.com"); expect(f.sent()).toEqual([]); expect(f.card("internal").textContent).toContain("isn't an https address");
    await f.add("external", "b.example.org"); expect(f.card("external").textContent).toContain("changed in the meantime"); expect(f.row(B)).toBeUndefined();
  });
  it("at four addresses a list has no Add field", async () => {
    const f = await fixture({ external: Object.fromEntries([1, 2, 3, 4].map(i => [`https://h${i}.example.org`, "on"])) });
    expect(f.card("external").querySelector("form:not(.hub-preview-address)")).toBeNull(); expect(f.card("internal").querySelector("form:not(.hub-preview-address)")).toBeTruthy();
  });
  it.each([[404, { error: "public web request refused" }], [403, { ok: false, code: "host_session_required" }]])("hides where the route isn't passed or the reader isn't the owner (%i)", async (status, body) => {
    const f = await fixture({ read: { status: status as number, body } }); expect(f.pg.root.querySelector(".hub-web-aliases")).toBeNull();
  });
  it("Needs you's \"Keep it off\" records only that address's choice, once", async () => {
    const f = await fixture({ external: { [A]: "unset", [B]: "unset" }, internal: [OFFICE], email: "stopped" });
    expect(await f.mod.keepVerificationOff(A)).toEqual({ ok: true }); expect(f.sent()).toEqual([lists({ [A]: "off", [B]: "unset" }, [OFFICE])]);
    expect(await f.mod.keepVerificationOff("https://gone.example.org")).toEqual({ ok: true }); expect(f.sent()).toHaveLength(1);
  });
  it("zh-TW", async () => {
    const f = await fixture({ language: "zh-TW", external: { [A]: "on" } });
    for (const words of ["內部位址", "外部位址", "需要電子郵件驗證", "請不要在通道或反向代理中更改 Host 標頭"]) expect(f.text()).toContain(words);
    await f.toggle(A); expect(f.button("關閉")).toBeTruthy(); expect(f.button("移除")).toBeTruthy(); expect(f.text()).not.toMatch(/；/);
  });
});
