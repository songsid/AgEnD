/**
 * M-5148: a phone takes a background page away without a pagehide. The unsent text of the chat is set aside as the page is
 * hidden and comes back in the next page: once, only to the same sign-in, and never while the page that wrote it is still
 * there (it holds a Web Lock). Pages are fresh instances of the real page-reload.js on one storage and one lock manager.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { page, type AppPage } from "./helpers/app-harness.js";

let p: AppPage, held: Map<string, () => void>, standalone = false, ended: Array<() => void> = [], over = false;
const PREFIX = "agend.aside.v1.";
const copies = () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter(k => k.startsWith(PREFIX));
const tick = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)); };
const locks = {
  async request(name: string, a: any, b?: any) {
    const fn = b ?? a, ifAvailable = b ? a.ifAvailable : false;
    if (held.has(name)) { if (ifAvailable) return fn(null); throw new Error("the page's own name is its own"); }
    let let_go!: () => void; const gone = new Promise<void>(r => { let_go = r; });
    held.set(name, let_go);
    try { return await Promise.race([Promise.resolve(fn({ name })), gone]); } finally { held.delete(name); }
  },
};
const nav = (value: unknown) => Object.defineProperty(globalThis.navigator, "locks", { configurable: true, value });
let hidden = false;
const show = (v: boolean) => { hidden = v; document.dispatchEvent(new Event("visibilitychange")); };
const leave = (type: string, persisted = false) => { const e: any = new Event(type); e.persisted = persisted; window.dispatchEvent(e); };

beforeAll(() => {
  p = page({ url: "http://localhost/ui/chat/w", storage: { agend_lang: "en" } });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  // The mini DOM's storage cannot be listed (no length, no key()); a browser's can.
  const m = new Map<string, string>();
  vi.stubGlobal("localStorage", { get length() { return m.size; }, key: (i: number) => [...m.keys()][i] ?? null, getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, String(v)); }, removeItem: (k: string) => { m.delete(k); } });
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: standalone && /standalone/.test(q), addEventListener() {}, removeEventListener() {} }));
});
afterAll(() => { vi.unstubAllGlobals(); p.restore(); });
beforeEach(() => {
  held = new Map(); nav(locks); hidden = false; standalone = false; ended = []; over = false;
  for (const k of copies()) localStorage.removeItem(k); sessionStorage.removeItem("agend.reload.v1");
  (globalThis as any).AgendAuth = { onSessionEnd: (f: () => void) => { ended.push(f); return () => {}; }, sessionEnded: () => over };
});
const offs: Array<() => void> = [];
afterEach(() => { for (const o of offs.splice(0)) o(); });

/** A page of this browser with one chat composer; `kill()`: the browser took it away (its locks go, nothing else runs). */
async function open(o: { text?: string; who?: string | null; aside?: boolean } = {}) {
  vi.resetModules();
  const mineOn: Array<[any, string, any]> = [], real = [document, window].map((t: any) => [t, t.addEventListener] as const);
  for (const [t, add] of real) t.addEventListener = function (n: string, f: any, ...r: any[]) { mineOn.push([t, n, f]); return add.call(t, n, f, ...r); };
  const before = new Set(held.keys()), R = await import("/assets/page-reload.js").finally(() => { for (const [t, add] of real) t.addEventListener = add; }) as any, got: unknown[] = [], c = { text: o.text ?? "" };
  const off = R.registerDraftSource({ id: "chat", ...(o.aside === false ? {} : { aside: true }), save: () => (c.text ? { w: c.text } : null), restore: (v: any) => { got.push(v); c.text = v.w; },
    unsent: () => ({ text: !!c.text, files: false }), who: async () => (o.who === undefined ? "fleet-session:A" : o.who) });
  offs.push(off); await tick();
  const mine = [...held.keys()].find(k => !before.has(k));
  return { R, got, c, kill: async () => { for (const [t, n, f] of mineOn) t.removeEventListener(n, f); off(); hidden = false; if (mine) held.get(mine)?.(); await tick(); } };
}

describe("text set aside while the page is in the background", () => {
  it("comes back in the next page after the browser took this one away, once", async () => {
    const a = await open({ text: "half a thought" });
    expect(copies()).toEqual([]);                                       // nothing on disk while it is shown
    show(true); expect(copies()).toHaveLength(1);
    await a.kill();
    const b = await open(); expect(b.got).toEqual([{ w: "half a thought" }]);
    expect(copies()).toEqual([]);
    await b.kill(); const c = await open(); expect(c.got).toEqual([]);
  });
  it("is taken away again when the page is shown, so a message sent since never comes back", async () => {
    const a = await open({ text: "sent soon" });
    show(true); show(false); expect(copies()).toEqual([]);
    a.c.text = ""; show(true); expect(copies()).toEqual([]);
    await a.kill(); expect((await open()).got).toEqual([]);
  });
  it("another open tab's text is left alone while that tab lives", async () => {
    const a = await open({ text: "tab one" }); show(true);
    const b = await open(); expect(b.got).toEqual([]); expect(copies()).toHaveLength(1);
    await b.kill(); await a.kill();
    expect((await open()).got).toEqual([{ w: "tab one" }]);
  });
  it("only the same sign-in gets it back; another one's page removes it; an unknown one leaves it", async () => {
    const a = await open({ text: "mine" }); show(true); await a.kill();
    const n = await open({ who: null }); expect([n.got, copies().length]).toEqual([[], 1]); await n.kill();
    const b = await open({ who: "fleet-session:B" }); expect([b.got, copies()]).toEqual([[], []]); await b.kill();
    expect((await open()).got).toEqual([]);
  });
  it("nothing is kept once the sign-in has ended, and hearing that end removes every copy", async () => {
    const a = await open({ text: "mine" }); show(true); expect(copies()).toHaveLength(1);
    for (const f of ended) f(); expect(copies()).toEqual([]);
    show(false); over = true; show(true); expect(copies()).toEqual([]); await a.kill();
  });
  it("an old copy and a broken one are removed, not restored", async () => {
    localStorage.setItem(PREFIX + "old", JSON.stringify({ at: Date.now() - 8 * 86_400_000, drafts: { chat: { who: "fleet-session:A", v: { w: "old" } } } }));
    localStorage.setItem(PREFIX + "bad", "{not json");
    expect((await open()).got).toEqual([]); expect(copies()).toEqual([]);
  });
  it("any page that loads removes copies past their age, with no composer and nobody signed in; a newer one stays", async () => {
    const copy = (days: number) => JSON.stringify({ at: Date.now() - days * 86_400_000, drafts: { chat: { who: "fleet-session:gone", v: { w: "left behind" } } } });
    localStorage.setItem(PREFIX + "old", copy(7.1)); localStorage.setItem(PREFIX + "new", copy(6.9)); localStorage.setItem("agend_lang_other", "kept");
    vi.resetModules(); await import("/assets/page-reload.js");
    expect(copies()).toEqual([PREFIX + "new"]); expect(localStorage.getItem("agend_lang_other")).toBe("kept");
    localStorage.removeItem("agend_lang_other");
  });
  it("closing or reloading a tab leaves it to sessionStorage; the installed app keeps its copy", async () => {
    const a = await open({ text: "tab" }); show(true); leave("pagehide"); show(true);
    expect(copies()).toEqual([]); expect(sessionStorage.getItem("agend.reload.v1")).toContain("tab");
    await a.kill(); sessionStorage.removeItem("agend.reload.v1"); standalone = true;
    const b = await open({ text: "app" }); show(true); leave("pagehide"); await b.kill();
    sessionStorage.removeItem("agend.reload.v1");                                             // the app's next start is a new tab
    expect((await open()).got).toEqual([{ w: "app" }]);
  });
  it("into the back-forward cache: no copy and no lock (it would keep the page out); shown again, it works as before", async () => {
    const a = await open({ text: "kept in memory" }); expect(held.size).toBe(1);
    show(true); leave("pagehide", true); await tick();
    expect([copies().length, held.size]).toEqual([0, 0]);
    show(false); leave("pageshow", true); await tick(); expect(held.size).toBe(1);
    show(true); expect(copies()).toHaveLength(1); await a.kill();
  });
  it("a composer that does not ask for it, and a browser without locks, set nothing aside", async () => {
    const a = await open({ text: "hub", aside: false }); show(true); expect(copies()).toEqual([]); await a.kill();
    nav(undefined); const b = await open({ text: "old browser" }); show(true); expect(copies()).toEqual([]); await b.kill();
  });
  it("a page with no composer that asks for it listens to nothing more; one that has it listens once", async () => {
    const count = () => (document as any).listenerCount("visibilitychange"), before = count();
    const a = await open({ text: "hub", aside: false }); expect(count()).toBe(before); await a.kill();
    const b = await open({ text: "chat" }); expect(count()).toBe(before + 1);
    leave("pagehide", true); leave("pageshow", true); await tick(); expect(count()).toBe(before + 1); await b.kill();
  });
  it("the chat asks for it, and the sign-in page removes copies only once it shows its form", () => {
    const src = (f: string) => readFileSync(join(process.cwd(), "src/ui", f), "utf8");
    expect(src("chat-store.js")).toMatch(/return \{ id: "chat", aside: true,/);
    const signin = src("shared/signin.js"), form = signin.indexOf("function showForm()"), at = signin.indexOf('"agend.aside.v1."');
    expect(form).toBeGreaterThan(0); expect(at).toBeGreaterThan(form);
    expect(signin.slice(form, at)).not.toMatch(/\n {2}\}\n/);           // inside showForm, not after it
    expect(src("shared/page-reload.js")).toContain('ASIDE_PREFIX = "agend.aside.v1."');
  });
});
