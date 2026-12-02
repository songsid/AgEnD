/**
 * M-4059: a Hub tab opened before the Hub restarted. The Hub makes a new preview boot id each time it starts
 * (hub/compose/server.ts), and the page read its id once, at load. The new listener's frame then answered with an id the
 * page did not know, and every Preview said "something else answered on the preview port" until the page was reloaded.
 *
 * Now preview.js asks the page's server again (init's opts.recheck, which only the Hub page passes). It takes the frame
 * only when the server names exactly that id at the same addresses. Anything else still stops with nothing sent.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { serveHubWorkspaceShell } from "../src/web-api.js";

const PREVIEW = readFileSync(join(process.cwd(), "src", "ui", "shared", "preview.js"), "utf8");
const DASH = "https://hub.example.test:8443", PV = "https://hub.example.test:19445";
const OLD = "a".repeat(32), NEW = "b".repeat(32), OTHER = "c".repeat(32);
const data = (boot: string, o: Partial<Record<string, string>> = {}) => ({ dashboardOrigin: DASH, previewOrigin: PV, previewBoot: boot, ...o });

type Frame = { attrs: Record<string, string>; src: string; style: Record<string, string>; className: string; classList: { add(): void }; parentNode: unknown; contentWindow: { posted: unknown[]; postMessage(m: unknown): void }; setAttribute(k: string, v: string): void };
function load() {
  const timers: Array<{ at: number; f: () => void; id: number }> = [];
  let clock = 0, nextId = 1;
  const local = new Map([["agend_html_preview", "on"]]);
  const root: Record<string, unknown> = {
    location: { origin: DASH },
    localStorage: { getItem: (k: string) => local.get(k) ?? null, setItem: (k: string, v: string) => { local.set(k, v); }, removeItem: (k: string) => { local.delete(k); } },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    crypto: { getRandomValues: (a: Uint8Array) => { for (let i = 0; i < a.length; i++) a[i] = (i * 37 + 11) & 255; return a; } },
    TextEncoder, performance: { now: () => clock },
    setTimeout: (f: () => void, ms: number) => { const id = nextId++; timers.push({ at: clock + ms, f, id }); return id; },
    clearTimeout: (id: number) => { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1); },
    requestAnimationFrame: (f: () => void) => { f(); return 0; },
    addEventListener() {}, document: { visibilityState: "visible" },
  };
  root.window = root;
  vm.runInContext(PREVIEW, vm.createContext(root));
  const P = (root as { AgendPreview: any }).AgendPreview;
  const advance = (ms: number) => {
    const end = clock + ms;
    for (;;) { timers.sort((a, b) => a.at - b.at); const t = timers[0]; if (!t || t.at > end) break; timers.shift(); clock = t.at; t.f(); }
    clock = end;
  };
  /** One Preview pressed on a page loaded with `pageData`, its recheck answered by `recheck`; the frame answers ready with `boot`. */
  function run(boot: string, recheck?: () => unknown, pageData: Record<string, string> | null = data(OLD), answerNow = true) {
    if (pageData) P.init(pageData, recheck ? { recheck } : {});
    const frames: Frame[] = [];
    const doc = { createElement(): Frame { const f: Frame = { attrs: {}, src: "", style: {}, className: "", classList: { add() {} }, parentNode: null, contentWindow: { posted: [], postMessage(m) { f.contentWindow.posted.push(JSON.parse(JSON.stringify(m))); } }, setAttribute(k, v) { f.attrs[k] = v; } }; frames.push(f); return f; } };
    const holder = { ownerDocument: doc, children: [] as Frame[], appendChild(f: Frame) { holder.children.push(f); f.parentNode = holder; }, removeChild(f: Frame) { holder.children = holder.children.filter(x => x !== f); f.parentNode = null; } };
    const states: Array<[string, string]> = [];
    expect(P.start("k", holder, "<p>hi</p>", { state: (n: string, r: string) => states.push([n, r]) })).toBe(true);
    const frame = frames[0]!;
    const ready = (b = boot) => P.onMessage({ source: frame.contentWindow, origin: "null", data: { v: 1, type: "ready", ch: null, boot: b } });
    if (answerNow) ready();
    return { frame, states, ready, renders: () => frame.contentWindow.posted.filter((m: any) => m.type === "render").length };
  }
  return { P, run, advance };
}
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

describe("preview.js: a frame whose boot id is not this page's (M-4059)", () => {
  it("the Hub restarted since the page loaded: the server now names the frame's id at the same addresses, so the HTML is sent once", async () => {
    const { P, run } = load();
    let asked = 0;
    const s = run(NEW, () => { asked++; return Promise.resolve(data(NEW)); });
    expect([s.renders(), s.states.at(-1)![0]]).toEqual([0, "starting"]);
    await flush();
    expect([asked, s.renders(), s.states.at(-1)![0], P.running("k")]).toEqual([1, 1, "running", true]);
    // The same page now holds the new id: its next Preview needs no recheck.
    const again = run(NEW, undefined, null);
    expect([asked, again.renders(), P.running("k")]).toEqual([1, 1, true]);
  });

  it.each([
    ["the server names yet another id (something else is on the port)", () => Promise.resolve(data(OTHER))],
    ["the server still names the page's id", () => Promise.resolve(data(OLD))],
    ["the preview address moved", () => Promise.resolve(data(NEW, { previewOrigin: "https://hub.example.test:19446" }))],
    ["the dashboard address moved", () => Promise.resolve(data(NEW, { dashboardOrigin: "https://other.example.test:8443" }))],
    ["the answer is not a boot id", () => Promise.resolve(data(NEW.slice(1)))],
    ["the server cannot be read", () => Promise.resolve(null)],
    ["the request fails", () => Promise.reject(new Error("offline"))],
    ["the recheck throws", () => { throw new Error("no"); }],
    ["the recheck gives no promise", () => data(NEW)],
  ])("%s: stopped as before, nothing sent", async (_why, recheck) => {
    const { P, run } = load();
    const s = run(NEW, recheck);
    await flush();
    expect([s.renders(), P.running("k"), s.states.at(-1)]).toEqual([0, false, ["unavailable", expect.stringMatching(/something else answered/)]]);
  });

  it("no recheck (the Fleet's chat): stopped at once, as before", () => {
    const { P, run } = load();
    const s = run(NEW);
    expect([s.renders(), P.running("k"), s.states.at(-1)![1]]).toEqual([0, false, expect.stringMatching(/something else answered/)]);
  });

  it("a recheck that never answers ends after the ready wait; a late answer then sends nothing", async () => {
    const { P, run, advance } = load();
    let answer: (v: unknown) => void = () => {};
    const s = run(NEW, () => new Promise((r) => { answer = r; }));
    advance(P.LIMITS.readyMs - 1);
    expect(P.running("k")).toBe(true);
    advance(1);
    expect([P.running("k"), s.states.at(-1)![1]]).toEqual([false, expect.stringMatching(/something else answered/)]);
    answer(data(NEW)); await flush();
    expect(s.renders()).toBe(0);
  });

  it("asked once per Preview: a second ready while it is asked is ignored, and the recheck's own wait replaces the first", async () => {
    const { P, run, advance } = load();
    let asked = 0, answer: (v: unknown) => void = () => {};
    const s = run(NEW, () => { asked++; return new Promise((r) => { answer = r; }); }, data(OLD), false);
    advance(P.LIMITS.readyMs - 10);   // the frame answers late
    s.ready(); s.ready(); s.ready(OLD);
    advance(20);   // past the first wait: the recheck's own is still running
    expect([asked, P.running("k"), s.renders()]).toEqual([1, true, 0]);
    answer(data(NEW)); await flush();
    expect([s.renders(), P.running("k")]).toEqual([1, true]);
  });

  it("a preview stopped while it is asked stays stopped", async () => {
    const { P, run } = load();
    let answer: (v: unknown) => void = () => {};
    const s = run(NEW, () => new Promise((r) => { answer = r; }));
    P.stop("k");
    answer(data(NEW)); await flush();
    expect([s.renders(), P.running("k")]).toEqual([0, false]);
  });

  it("preview.js itself still reaches no network (the page's recheck does)", () => {
    expect(PREVIEW).not.toMatch(/\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource/);
  });
});

describe("the Hub page's recheck: its own shell, asked again (M-4059)", () => {
  let HUB_SHELL_PATH = "", currentHubShellData: (f?: unknown, p?: unknown) => Promise<unknown> = async () => null;
  beforeAll(async () => { ({ HUB_SHELL_PATH, currentHubShellData } = await import("/ui/js/hub-preview.js")); });
  /** The Hub's real shell for a preview view, as served. */
  function shell(bootId: string) {
    let body = "";
    serveHubWorkspaceShell({ setHeader() {}, writeHead() {}, end(x?: string) { body = String(x ?? ""); }, headersSent: false } as never,
      { name: "Team Hub", preview: { dashboardOrigin: DASH, previewOrigin: PV, bootId } });
    return body;
  }
  /** A DOMParser stand-in: the <body> tag's data-* attributes as a dataset (the mini DOM has no parser). */
  class Parser {
    parseFromString(html: string) {
      const tag = /<body\b([^>]*)>/.exec(html)?.[1] ?? "";
      const dataset: Record<string, string> = {};
      for (const m of tag.matchAll(/\sdata-([a-z-]+)="([^"]*)"/g)) dataset[m[1]!.replace(/-([a-z])/g, (_x, c: string) => c.toUpperCase())] = m[2]!;
      return { body: { dataset } };
    }
  }
  it("reads the preview data from the shell the Hub serves now: same origin, no-store, no redirect", async () => {
    const calls: Array<[string, RequestInit]> = [];
    const fetchImpl = async (url: string, init: RequestInit) => { calls.push([url, init]); return { ok: true, text: async () => shell(NEW) }; };
    expect(await currentHubShellData(fetchImpl as never, Parser as never)).toEqual(data(NEW));
    expect(calls).toEqual([[HUB_SHELL_PATH, { credentials: "same-origin", cache: "no-store", redirect: "error" }]]);
    expect(HUB_SHELL_PATH).toBe("/ui/hub");
  });
  it("a shell that cannot be read gives null (the preview then stops as before)", async () => {
    expect(await currentHubShellData((async () => ({ ok: false, text: async () => "" })) as never, Parser as never)).toBeNull();
    expect(await currentHubShellData(null as never, Parser as never)).toBeNull();
    expect(await currentHubShellData((async () => ({ ok: true, text: async () => shell(NEW) })) as never, null as never)).toBeNull();
  });
});
