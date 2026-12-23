/**
 * #1408 §3–§5, the runtime contracts of the app shell:
 * - module admission: the entry and everything it imports statically come from /assets/ with no session, and none of
 *   it names /ui/; the panels that need a session stay behind the gate and are reached only by dynamic imports;
 * - the sign-in page carries an old /ui#instance=<name> link through both of its return paths;
 * - leases: work from a navigation that was left can never land (A→B→A), and a lease releases what it holds;
 * - the stream's modes: local = one EventSource (polling only while it is down), public link = no EventSource and
 *   polling at once, and it opens only once its listeners are attached.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { request, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { FleetManager } from "../src/fleet-manager.js";

const tempDirs: string[] = [];
afterEach(() => { for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true }); vi.useRealTimers(); });

function get(port: number, path: string, headers: Record<string, string> = {}): Promise<{ status: number; type: string; body: string }> {
  return new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, method: "GET", path, headers }, res => {
      let text = ""; res.on("data", (c: Buffer) => { text += c.toString(); });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, type: String(res.headers["content-type"] ?? ""), body: text }));
    });
    r.on("error", reject); r.end();
  });
}
async function listener() {
  const dir = mkdtempSync(join(tmpdir(), "agend-modules-1408-"));
  tempDirs.push(dir);
  const fm = new FleetManager(dir);
  // This admission contract exercises the explicitly enabled CW private module too.
  (fm as any).fleetConfig = { instances: {}, web: { experimental: { canvas_worker: true } } };
  const quiet = () => {};
  fm.logger = { info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet, fatal: quiet, child: () => fm.logger } as unknown as typeof fm.logger;
  vi.spyOn(fm, "notifyFleetError").mockImplementation(() => true);
  (fm as unknown as { initializeWebAuthTokens(): void }).initializeWebAuthTokens();
  (fm as unknown as { startHealthServer(port: number): void }).startHealthServer(0);
  await vi.waitFor(() => expect(fm.getDashboardAccess().ready).toBe(true));
  const server = (fm as unknown as { healthServer: Server }).healthServer;
  return { port: (server.address() as { port: number }).port, stop: () => new Promise<void>(r => server.close(() => r())) };
}

/** The static import specifiers of an ES module (import … from "x", import "x", export … from "x"); not import(). */
function staticImports(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/(?:^|[;\n}])\s*(?:import|export)\s*(?:[\w*{}\s,$]+?\s*from\s*)?["']([^"']+)["']/g)) out.push(m[1]!);
  for (const m of src.matchAll(/(?:import|export)\{[^}]*\}from"([^"]+)"/g)) out.push(m[1]!);   // minified vendor files
  for (const m of src.matchAll(/import\s*\w+\s*from"([^"]+)"/g)) out.push(m[1]!);
  return [...new Set(out)];
}

describe("module admission (#1408 §4)", () => {
  it("serves the Office dialogue stylesheet before session admission", async () => {
    const h = await listener();
    try {
      const response = await get(h.port, "/assets/office-dialogue.css");
      expect(response.status).toBe(200);
      expect(response.type).toContain("text/css");
      expect(response.body).toContain(".oo.has-dialogue .oo-stage");
    } finally { await h.stop(); }
  });

  it("with no session: the entry's whole static closure loads from /assets as JavaScript, and none of it is under /ui/", async () => {
    const h = await listener();
    try {
      const seen = new Map<string, { status: number; type: string }>();
      const queue = ["/assets/app.js"];
      while (queue.length) {
        const path = queue.shift()!;
        if (seen.has(path)) continue;
        const r = await get(h.port, path);
        seen.set(path, { status: r.status, type: r.type });
        if (r.status !== 200) continue;
        for (const spec of staticImports(r.body)) queue.push(new URL(spec, `http://x${path}`).pathname);
      }
      expect(seen.size, [...seen.keys()].join(", ")).toBeGreaterThanOrEqual(15);
      for (const [path, r] of seen) {
        expect(path, path).toMatch(/^\/assets\/[a-z0-9._-]+\.js$/);
        expect(r.status, path).toBe(200);
        expect(r.type, path).toContain("javascript");
      }
      // The vendored files are part of it.
      for (const v of ["/assets/preact.module.js", "/assets/preact-hooks.module.js", "/assets/htm.module.js"]) expect(seen.has(v), v).toBe(true);
      // What needs a session stays behind the gate.
      for (const p of ["/ui/js/agent-proposals.js", "/ui/js/panel-chat.js", "/ui/js/panel-fleet.js", "/ui/js/panel-settings.js", "/ui/js/panel-windows-agent.js", "/ui/js/settings-apply.js", "/ui/js/settings-confirm.js", "/ui/js/chat-store.js", "/ui/js/chat-thread.js", "/ui/js/chat-popout.js", "/ui/js/chat-popout-header.js", "/ui/js/chat-popout-transport.js", "/ui/events", "/ui/poll", "/ui/instances", "/api/settings/schema", "/api/settings/pending"]) {
        expect((await get(h.port, p)).status, p).toBe(401);
      }
    } finally { await h.stop(); }
  }, 30_000);

  it("Settings and Needs you load their whole static closure through real public assets and shipped private modules", async () => {
    const h = await listener();
    try {
      const seen = new Set<string>(), queue = ["/ui/js/panel-settings.js", "/ui/js/panel-needs.js"];
      while (queue.length) {
        const path = queue.shift()!; if (seen.has(path)) continue; seen.add(path);
        let source: string;
        if (path.startsWith("/assets/")) {
          const response = await get(h.port, path);
          expect(response.status, path).toBe(200); expect(response.type, path).toContain("javascript"); source = response.body;
        } else {
          expect(path, path).toMatch(/^\/ui\/js\/[a-z0-9._-]+\.js$/);
          source = readFileSync(join(process.cwd(), "src/ui", path.slice("/ui/js/".length)), "utf8");
        }
        for (const spec of staticImports(source)) queue.push(new URL(spec, `http://fixture${path}`).pathname);
      }
      expect(seen.has("/ui/js/request-context-control.js")).toBe(true);
      expect(seen.has("/ui/js/settings-confirm.js")).toBe(true);
    } finally { await h.stop(); }
  }, 30_000);

  it("keeps optional Hub controls outside the connection card's static import graph", () => {
    const queue = ["/ui/js/settings-hub-connection.js", "/ui/js/settings-hub-membership.js"];
    const seen = new Set<string>();
    const optional = new Set(["/ui/js/settings-hub-company-join.js", "/ui/js/settings-hub.js"]);
    while (queue.length) {
      const path = queue.shift()!;
      if (seen.has(path)) continue;
      seen.add(path);
      expect(optional.has(path), `a failed fetch of ${path} would prevent the card from mounting`).toBe(false);
      const local = path.startsWith("/assets/") ? path.replace("/assets/", "shared/") : path.slice("/ui/js/".length);
      const source = readFileSync(join(process.cwd(), "src/ui", local), "utf8");
      for (const spec of staticImports(source)) {
        const url = new URL(spec, `http://fixture${path}`);
        if (url.origin === "http://fixture") queue.push(url.pathname);
      }
    }
  });

  it("the public modules reach private ones only by dynamic import(), and never statically", () => {
    const shared = join(process.cwd(), "src", "ui", "shared");
    for (const name of ["app.js", "app-shell.js", "app-needs.js", "app-nav.js", "app-stream.js", "app-store.js", "app-ctx.js", "app-route.js", "app-i18n.js", "app-session.js", "ui-dialog.js", "ui-menu.js", "ui-states.js", "ui-icons.js", "ui-toast.js", "app-html.js"]) {
      const src = readFileSync(join(shared, name), "utf8");
      for (const spec of staticImports(src)) expect(spec, `${name} → ${spec}`).toMatch(/^\.\/[a-z0-9._-]+\.js$/);
    }
    const app = readFileSync(join(shared, "app.js"), "utf8");
    // Dynamic panels (retryUrl only adds ?retry=<n>) and optional page services stay behind /ui/js/; View is public.
    const dynamic = [...app.matchAll(/import\(([^)]*)\)/g)].map(m => m[1]!.trim());
    // #2233: the sign-in line, on every admin page (the module is behind the session gate).
    // alpha.2 (M-2300): a web-only fleet's agent requests list, on every admin page (behind the session gate too).
    expect(dynamic.sort()).toEqual(['"/ui/js/agent-proposals.js"', '"/ui/js/backend-signin.js"', '"/ui/js/chat-popout.js"', '"/ui/js/chat-workspace.js"', '"/ui/js/preview-popout.js"', '"/ui/js/task-unread.js"', 'retryUrl("/assets/panel-view.js", a', 'retryUrl("/ui/js/panel-chat.js", a', 'retryUrl("/ui/js/panel-details.js", a', 'retryUrl("/ui/js/panel-fleet.js", a', 'retryUrl("/ui/js/panel-hub.js", a', 'retryUrl("/ui/js/panel-log.js", a', 'retryUrl("/ui/js/panel-needs.js", a',
      'retryUrl("/ui/js/panel-notices.js", a',                     // #2910 D2: a web-only fleet's Notices
      'retryUrl("/ui/js/panel-settings.js", a',
      'retryUrl("/ui/js/panel-windows-agent.js", a',              // legacy native agent links resolve behind the session gate
      // #2347: the restart banner's Restart now runs Settings' runner (behind the session gate), in any panel.
      'retryUrl("/ui/js/settings-apply.js", a']);
    // The private ones only in "full" mode: nothing under /ui/ is reached from the View-only branch.
    const fullBranch = app.slice(app.indexOf('} else if (mode === "full") {'), app.indexOf("} else appStore.set"));
    for (const p of ["/ui/js/agent-proposals.js", "/ui/js/chat-popout.js", "/ui/js/chat-workspace.js", "/ui/js/panel-chat.js", "/ui/js/panel-fleet.js", "/ui/js/panel-settings.js", "/ui/js/panel-windows-agent.js", "/ui/js/panel-needs.js", "/ui/js/panel-notices.js", "/ui/js/panel-details.js", "/ui/js/panel-log.js", "/ui/js/settings-apply.js"]) {
      expect(app.indexOf(p), p).toBeGreaterThan(app.indexOf('} else if (mode === "full") {'));
      expect(fullBranch, p).toContain(p);
    }
    // AgEnD Hub P1 (S3b): a Hub's own workspace boots Hub-only — its branch loads the Hub panel and nothing of the fleet's
    // (no stream, chat, Needs you, notices or preferences); it is "full" mode only, never a guest's page.
    expect(app).toContain('const hubPage = mode === "full" && !guest &&');
    const hubBranch = app.slice(app.indexOf("if (hubPage) {"), app.indexOf('} else if (mode === "full") {'));
    expect(hubBranch).toContain("/ui/js/panel-hub.js");
    expect(hubBranch).not.toMatch(/createStream|panel-chat|chat-popout|panel-needs|bootPrefs|startNeedsNotifier|notices|backend-signin|agent-proposals/);
    expect(fullBranch).not.toContain("/ui/js/panel-hub.js");
  });
});

// ── the sign-in page's two return paths ──

function signinPage(url: string, opts: { probeOk: boolean; loginOk?: boolean }) {
  const href = new URL(url);
  const els: Record<string, any> = {};
  const el = (id: string) => (els[id] ??= { id, hidden: false, textContent: "", value: "", disabled: false, listeners: {} as Record<string, Function>,
    addEventListener(t: string, f: Function) { this.listeners[t] = f; }, focus() {}, select() {}, setAttribute() {} });
  let replaced: string | null = null;
  const session = new Map<string, string>();
  const ctx = vm.createContext({
    document: { getElementById: el, documentElement: {}, querySelectorAll: () => [] },
    navigator: { language: "en" },
    location: { href: href.href, origin: href.origin, pathname: href.pathname, search: href.search, hash: href.hash, replace: (u: string) => { replaced = u; } },
    history: { replaceState() {} },
    sessionStorage: { getItem: (k: string) => session.get(k) ?? null, setItem: (k: string, v: string) => session.set(k, v), removeItem: (k: string) => session.delete(k) },
    fetch: async (u: string) => ({ ok: u === "/auth/session" ? opts.probeOk : !!opts.loginOk, status: 200 }),
    setTimeout: () => 0, clearTimeout() {}, URL, URLSearchParams, Date, Promise, JSON, console,
  });
  vm.runInContext(readFileSync(join(process.cwd(), "src", "ui", "shared", "signin.js"), "utf8"), ctx);
  return {
    settle: () => new Promise(r => setTimeout(r, 10)),
    replaced: () => replaced,
    submit: async () => { els.code.value = "ABCD-EFGH"; await els.form.listeners.submit({ preventDefault() {} }); },
  };
}

describe("an old /ui#instance=<name> link survives signing in (#1408 §3)", () => {
  const CASES: Array<[string, string]> = [
    ["http://127.0.0.1:19280/ui#instance=web-dev", "/ui/chat/web-dev"],
    ["http://127.0.0.1:19280/ui#instance=%E4%B8%AD", "/ui/chat/%E4%B8%AD"],
    ["http://127.0.0.1:19280/ui#instance=..%2Fx", "/ui"],
    ["http://127.0.0.1:19280/ui#instance=a&token=x", "/ui"],
    ["http://127.0.0.1:19280/ui#next=//evil.example", "/ui"],
    ["http://127.0.0.1:19280/ui", "/ui"],
    ["http://127.0.0.1:19280/ui/chat/web-dev", "/ui/chat/web-dev"],
    ["http://127.0.0.1:19280/ui?token=" + "c".repeat(48) + "#instance=web-dev", "/ui/chat/web-dev"],
  ];
  it.each(CASES)("the cookie-probe bounce: %s → %s", async (url, want) => {
    const p = signinPage(url, { probeOk: true });
    await p.settle();
    expect(p.replaced()).toBe(want);
  });
  it.each(CASES)("the code login: %s → %s", async (url, want) => {
    const p = signinPage(url, { probeOk: false, loginOk: true });
    await p.settle();
    expect(p.replaced()).toBeNull();
    await p.submit();
    expect(p.replaced()).toBe(want);
  });
  it("a ?next= still wins, and still only to a page of the app", async () => {
    let p = signinPage("http://127.0.0.1:19280/signin?next=%2Fui%2Ffleet%2Fteams", { probeOk: true });
    await p.settle(); expect(p.replaced()).toBe("/ui/fleet/teams");
    p = signinPage("http://127.0.0.1:19280/signin?next=https%3A%2F%2Fevil.example%2Fui", { probeOk: true });
    await p.settle(); expect(p.replaced()).toBe("/ui");
  });
});

// ── leases ──

describe("leases (#1408 §4)", () => {
  it("A → B → A: an answer for the first A that arrives last lands nowhere", async () => {
    const { createLease } = await import("/assets/app-ctx.js") as { createLease(t?: unknown): any };
    const shown: string[] = [];
    let resolveA1!: (v: string) => void;
    const a1 = createLease();
    const pending = new Promise<string>(r => { resolveA1 = r; });
    (async () => { const v = await pending; if (a1.current()) shown.push(v); })();
    a1.dispose();                                       // → B
    const b = createLease(); shown.push("B"); b.dispose();   // → A again
    const a2 = createLease(); shown.push("A2");
    resolveA1("A1");
    await new Promise(r => setTimeout(r, 0));
    expect(shown).toEqual(["B", "A2"]);
    expect(a2.current()).toBe(true);
    a2.dispose();
  });

  it("a disposed lease releases its timers, intervals, listeners, subscriptions and fetches; nothing runs after", async () => {
    vi.useFakeTimers();
    const { createLease, leaseCount } = await import("/assets/app-ctx.js") as { createLease(t?: unknown): any; leaseCount(): number };
    const base = leaseCount();
    const calls: string[] = [];
    const target = { added: 0, removed: 0, addEventListener() { this.added++; }, removeEventListener() { this.removed++; } };
    let aborted = false;
    const env = { setTimeout, clearTimeout, setInterval, clearInterval,
      fetch: (_u: string, o: { signal: AbortSignal }) => new Promise((_r, rej) => { o.signal.addEventListener("abort", () => { aborted = true; rej(new Error("aborted")); }); }) };
    const l = createLease(env);
    l.timeout(() => calls.push("timeout"), 100);
    l.interval(() => calls.push("interval"), 50);
    l.on(target, "keydown", () => {});
    let off = 0; l.hold(() => { off++; });
    l.fetch("/ui/tasks").catch(() => {});
    expect(l.holding()).toBe(5);
    expect(leaseCount()).toBe(base + 1);
    expect(vi.getTimerCount()).toBe(2);
    l.dispose();
    expect(vi.getTimerCount(), "no timer or interval is left armed").toBe(0);
    vi.advanceTimersByTime(1000);
    expect(calls).toEqual([]);
    expect(target.removed).toBe(1);
    expect(off).toBe(1);
    expect(aborted).toBe(true);
    expect(l.holding()).toBe(0);
    expect(leaseCount()).toBe(base);
    // A lease that has ended takes nothing new.
    expect(l.timeout(() => calls.push("late"), 1)).toBeNull();
    vi.advanceTimersByTime(10);
    expect(calls).toEqual([]);
  });
});

// ── the stream's modes ──

function fakeEnv() {
  const sources: any[] = [];
  const polls: string[] = [];
  class ES { url: string; listeners: Record<string, Function> = {}; onerror: Function | null = null; closed = false;
    constructor(url: string) { this.url = url; sources.push(this); }
    addEventListener(n: string, f: Function) { this.listeners[n] = f; } close() { this.closed = true; } }
  const env = {
    EventSource: ES, setTimeout, clearTimeout, setInterval, clearInterval, console,
    fetch: async (u: string) => { polls.push(u); return { ok: true, json: async () => ({ status: { instances: [] }, messages: [], cursor: "1-1", deliveries: [], prompts: [], needs: [] }) }; },
  };
  return { env, sources, polls };
}

describe("the stream's modes (#1408 §3)", () => {
  it("local: exactly one EventSource on /ui/events, opened only by start(); no polling while it speaks", async () => {
    vi.useFakeTimers();
    const { createStream } = await import("/assets/app-stream.js") as { createStream(o: unknown): any };
    const f = fakeEnv();
    const s = createStream({ mode: "full", env: f.env });
    expect(f.sources).toHaveLength(0);                 // listeners first: nothing sent on connect is missed
    s.start(); s.start();
    expect(f.sources.map(x => x.url)).toEqual(["/ui/events?status=changes"]);
    f.sources[0].listeners.status({ data: JSON.stringify({ instances: [] }) });
    vi.advanceTimersByTime(20_000);
    f.sources[0].listeners.status({ data: JSON.stringify({ instances: [] }) });
    vi.advanceTimersByTime(20_000);
    expect(f.polls).toEqual([]);
    expect(s.connection()).toBe("live");
    s.close();
  });

  it("local: a silent stream falls back to /ui/poll every 5 s, and stops when it speaks again", async () => {
    vi.useFakeTimers();
    const { createStream } = await import("/assets/app-stream.js") as { createStream(o: unknown): any };
    const f = fakeEnv();
    const s = createStream({ mode: "full", env: f.env });
    s.start();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(f.polls).toHaveLength(1);
    expect(s.connection()).toBe("polling");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.polls).toHaveLength(3);
    f.sources[0].listeners.status({ data: JSON.stringify({ instances: [] }) });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.polls).toHaveLength(3);
    expect(f.sources).toHaveLength(1);
    s.close();
  });

  it("local (#1580): a broken stream with the fleet reachable polls every 5 s, and the stream is retried on the backoff — one at a time", async () => {
    vi.useFakeTimers();
    const { createStream } = await import("/assets/app-stream.js") as { createStream(o: unknown): any };
    const f = fakeEnv();
    const s = createStream({ mode: "full", env: { ...f.env, random: () => 1 } });
    s.start();
    const fail = f.sources[0].onerror;
    fail(); fail();                                          // the second is the closed one's (a late event): ignored
    expect(f.sources[0].closed, "closed at once: never the browser's own retry").toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect([f.polls.length, s.connection()], "one probe, answered: the fleet is there").toEqual([1, "polling"]);
    await vi.advanceTimersByTimeAsync(1_000);                // the first reconnect step (1 s)
    expect(f.sources).toHaveLength(2);
    expect(f.sources.filter((x: any) => !x.closed)).toHaveLength(1);
    f.sources[1].listeners.status({ data: JSON.stringify({ instances: [] }) });
    await vi.advanceTimersByTimeAsync(0);
    expect(s.connection()).toBe("live");
    const polls = f.polls.length;                            // its catch-up read, at most
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.polls.length, "live again: no more polling").toBe(polls);
    s.close();
  });

  it("the public link: no EventSource at all, /ui/poll at once and every 5 s, with the stream's cursor", async () => {
    vi.useFakeTimers();
    const { createStream } = await import("/assets/app-stream.js") as { createStream(o: unknown): any };
    const f = fakeEnv();
    const s = createStream({ mode: "full", transport: "poll", env: f.env });
    const statuses: unknown[] = [];
    s.on("status", (d: unknown) => statuses.push(d));
    s.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.sources).toHaveLength(0);
    expect(f.polls).toEqual(["/ui/poll?after="]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(f.polls).toEqual(["/ui/poll?after=", "/ui/poll?after=1-1"]);
    expect(statuses).toHaveLength(2);
    expect(s.usesEventSource()).toBe(false);
    s.close();
  });

  it("View-only (step 2) and any other mode: neither", async () => {
    vi.useFakeTimers();
    const { createStream } = await import("/assets/app-stream.js") as { createStream(o: unknown): any };
    const f = fakeEnv();
    const s = createStream({ mode: "view-only", env: f.env });
    s.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.sources).toHaveLength(0);
    expect(f.polls).toEqual([]);
    expect(s.connection()).toBe("none");
  });

  it("the app opens the stream only after the chat's store is attached", () => {
    const app = readFileSync(join(process.cwd(), "src", "ui", "shared", "app.js"), "utf8");
    // The store it boots is published as the page's prompt owner (#1463 review: a Retry's store included).
    expect(app).toMatch(/const loadChat = retryable\(\(a\) => import\([^)]*\)\)\.then\(\(m\) => \{\n(?:\s*\/\/[^\n]*\n)*\s*appStore\.set\(\{ chatOwner: m\.boot\(\{ stream, boot, firstRead: stream\.started\(\) \? null : firstRead \}\) \}\);\n[\s\S]*?if \(stream\.started\(\)\) stream\.catchUp\(\);\n\s*return m;\n\s*\}\)\);/);
    expect(app).toMatch(/const chatBoot = loadChat\(\);\n\s*chatBoot\.catch\(\(\) => \{\}\)\.finally\(\(\) => stream\.start\(firstRead\?\.done\)\)/);
    expect(app.indexOf("stream.start(")).toBeGreaterThan(app.indexOf("m.boot("));
  });
});

describe("catching up (#1425 review r3)", () => {
  function heldEnv() {
    const sources: any[] = [];
    const reads: Array<{ url: string; open: (body: unknown) => void; fail: (e: Error) => void }> = [];
    class ES { url: string; listeners: Record<string, Function> = {}; onerror: Function | null = null;
      constructor(url: string) { this.url = url; sources.push(this); } addEventListener(n: string, f: Function) { this.listeners[n] = f; } close() {} }
    const env = {
      EventSource: ES, setTimeout, clearTimeout, setInterval, clearInterval, console,
      fetch: (u: string) => new Promise((resolve, reject) => reads.push({ url: u, open: (body) => resolve({ ok: true, json: async () => body }), fail: reject })),
    };
    return { env, sources, reads };
  }
  const snap = (over: Record<string, unknown> = {}) => ({ status: { instances: [] }, messages: [], cursor: "1-5", deliveries: [], prompts: [], needs: [], ...over });

  it("live events held during the read are applied after its snapshot, in order, and the cursor ends at the newest", async () => {
    const { createStream } = await import("/assets/app-stream.js") as { createStream(o: unknown): any };
    const h = heldEnv();
    const s = createStream({ mode: "full", env: h.env });
    const seen: string[] = [];
    for (const n of ["prompts", "prompt", "prompt_resolved", "message"]) s.on(n, (d: any) => seen.push(`${n}:${d.nonce ?? d.id ?? (Array.isArray(d) ? d.map((x: any) => x.nonce).join("+") : "")}`));
    s.start();
    const done = s.catchUp();
    expect(h.reads.map(r => r.url)).toEqual(["/ui/poll?after="]);
    h.sources[0].listeners.prompt_resolved({ data: JSON.stringify({ nonce: "P1" }) });
    h.sources[0].listeners.prompt({ data: JSON.stringify({ nonce: "P3" }) });
    h.sources[0].listeners.message({ data: JSON.stringify({ id: 9 }), lastEventId: "1-9" });
    expect(seen).toEqual([]);                                  // held while the read is in flight
    h.reads[0]!.open(snap({ prompts: [{ nonce: "P1" }] }));
    await expect(done).resolves.toBe(true);
    expect(seen).toEqual(["prompts:P1", "prompt_resolved:P1", "prompt:P3", "message:9"]);
    expect(s.cursor()).toBe("1-9");
    expect(s.hydration()).toBe("ok");
    // Afterwards nothing is held.
    h.sources[0].listeners.prompt({ data: JSON.stringify({ nonce: "P4" }) });
    expect(seen.at(-1)).toBe("prompt:P4");
    s.close();
  });

  it("closed while the read is in flight: nothing is emitted afterwards, and no retry runs", async () => {
    vi.useFakeTimers();
    const { createStream } = await import("/assets/app-stream.js") as { createStream(o: unknown): any };
    const h = heldEnv();
    const s = createStream({ mode: "full", env: h.env });
    const seen: unknown[] = [];
    s.on("prompts", (d: unknown) => seen.push(d)); s.on("prompt", (d: unknown) => seen.push(d));
    s.start();
    const done = s.catchUp();
    h.sources[0].listeners.prompt({ data: JSON.stringify({ nonce: "P3" }) });
    s.close();
    h.reads[0]!.open(snap({ prompts: [{ nonce: "P1" }] }));
    await expect(done).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(seen).toEqual([]);
    expect(h.reads).toHaveLength(1);
  });

  it("a failed read retries 3 times with a growing delay, then waits; a reconnect's full prompts frame, or catchUp(), recovers", async () => {
    vi.useFakeTimers();
    const { createStream } = await import("/assets/app-stream.js") as { createStream(o: unknown): any };
    const h = heldEnv();
    const s = createStream({ mode: "full", env: h.env });
    const states: string[] = [];
    s.on("hydration", (x: string) => states.push(x));
    s.start();
    h.sources[0].listeners.status({ data: "{}" });
    const done = s.catchUp();
    for (const wait of [1000, 2000, 4000]) {
      h.reads.at(-1)!.fail(new Error("offline"));
      await vi.advanceTimersByTimeAsync(wait - 1);
      const before = h.reads.length;
      await vi.advanceTimersByTimeAsync(1);
      expect(h.reads.length, `retry after ${wait} ms`).toBe(before + 1);
    }
    h.reads.at(-1)!.fail(new Error("offline"));
    await expect(done).resolves.toBe(false);
    expect(states).toEqual(["catching", "retrying", "failed"]);
    // Bounded: it waits for the person now. (A live stream keeps talking, so its own silence fallback stays off.)
    for (let i = 0; i < 30; i++) { h.sources[0].listeners.status({ data: "{}" }); await vi.advanceTimersByTimeAsync(10_000); }
    expect(h.reads).toHaveLength(4);
    expect(h.sources).toHaveLength(1);
    // A reconnect's full set of open prompts makes it current again…
    h.sources[0].listeners.prompts({ data: "[]" });
    expect(s.hydration()).toBe("ok");
    // …and an explicit catchUp() reads again.
    const again = s.catchUp();
    h.reads.at(-1)!.open(snap());
    await expect(again).resolves.toBe(true);
    expect(h.reads).toHaveLength(5);
    s.close();
  });

  it("too many live events to hold: the catch-up is not done until a read without that succeeds", async () => {
    const { createStream } = await import("/assets/app-stream.js") as { createStream(o: unknown): any };
    const h = heldEnv();
    const s = createStream({ mode: "full", env: h.env });
    let n = 0;
    const states: string[] = [];
    s.on("delivery", () => { n++; });
    s.on("hydration", (x: string) => states.push(x));
    s.start();
    const done = s.catchUp();
    for (let i = 0; i < 1200; i++) h.sources[0].listeners.delivery({ data: JSON.stringify({ i }) });
    h.reads[0]!.open(snap());
    await vi.waitFor(() => expect(h.reads).toHaveLength(2));   // read again, inside the catch-up
    expect(n).toBe(1000);
    expect(s.hydration()).toBe("catching");                    // not "ok" yet
    h.reads[1]!.open(snap());
    await expect(done).resolves.toBe(true);
    expect(states).toEqual(["catching", "ok"]);
    s.close();
  });

  it("dropped live events, then the recovery read fails: retried and shown, never taken for done; the next read restores what was dropped", async () => {
    vi.useFakeTimers();
    const { createStream } = await import("/assets/app-stream.js") as { createStream(o: unknown): any };
    const h = heldEnv();
    const s = createStream({ mode: "full", env: h.env });
    const prompts: string[] = [];
    const states: string[] = [];
    s.on("prompt", (d: any) => prompts.push(`prompt:${d.nonce}`));
    s.on("prompts", (d: any) => prompts.push(`prompts:${d.map((x: any) => x.nonce).join("+")}`));
    s.on("hydration", (x: string) => states.push(x));
    s.start();
    const done = s.catchUp();                                  // read A, held
    // Any live events but status: a burst of statuses is one (M-2260, each a whole snapshot — the newest is kept).
    for (let i = 0; i < 1000; i++) h.sources[0].listeners.delivery({ data: JSON.stringify({ i }) });
    h.sources[0].listeners.prompt({ data: JSON.stringify({ nonce: "P3" }) });   // event 1,001: dropped
    h.reads[0]!.open(snap({ prompts: [] }));                  // A's snapshot predates P3
    await vi.waitFor(() => expect(h.reads).toHaveLength(2));   // recovery read B
    expect(s.hydration()).toBe("catching");
    h.reads[1]!.fail(new Error("offline"));                    // B fails
    await vi.waitFor(() => expect(s.hydration()).toBe("retrying"));
    // The stream stays healthy meanwhile: heartbeats do not make it "done".
    for (let i = 0; i < 3; i++) { h.sources[0].listeners.status({ data: "{}" }); await vi.advanceTimersByTimeAsync(300); }
    expect(s.hydration()).toBe("retrying");
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.reads).toHaveLength(3);
    h.reads[2]!.open(snap({ prompts: [{ nonce: "P3" }] }));
    await expect(done).resolves.toBe(true);
    expect(prompts.at(-1)).toBe("prompts:P3");
    expect(prompts).not.toContain("prompt:P3");               // the dropped event never arrived on its own
    expect(states).toEqual(["catching", "retrying", "ok"]);
    expect(h.sources).toHaveLength(1);
    s.close();
  });

  it("a stream that floods every read: the catch-up gives up as failed after 3 more reads (bounded), with Retry", async () => {
    const { createStream } = await import("/assets/app-stream.js") as { createStream(o: unknown): any };
    const h = heldEnv();
    const s = createStream({ mode: "full", env: h.env });
    s.start();
    const done = s.catchUp();
    for (let r = 0; r < 4; r++) {
      await vi.waitFor(() => expect(h.reads).toHaveLength(r + 1));
      for (let i = 0; i < 1001; i++) h.sources[0].listeners.delivery({ data: JSON.stringify({ i }) });
      h.reads[r]!.open(snap());
    }
    await expect(done).resolves.toBe(false);
    expect(s.hydration()).toBe("failed");
    expect(h.reads).toHaveLength(4);
    s.close();
  });

  it("dropped live events during a fallback read with no catch-up running start one (so its failures are retried and shown)", async () => {
    vi.useFakeTimers();
    const { createStream } = await import("/assets/app-stream.js") as { createStream(o: unknown): any };
    const h = heldEnv();
    const s = createStream({ mode: "full", env: h.env });
    s.start();
    await vi.advanceTimersByTimeAsync(15_000);                 // a silent stream: fallback read A, held
    expect(h.reads).toHaveLength(1);
    for (let i = 0; i < 1001; i++) h.sources[0].listeners.delivery({ data: JSON.stringify({ i }) });
    h.reads[0]!.open(snap());
    await vi.waitFor(() => expect(h.reads).toHaveLength(2));
    expect(s.hydration()).toBe("catching");
    h.reads[1]!.open(snap());
    await vi.waitFor(() => expect(s.hydration()).toBe("ok"));
    s.close();
  });

  it("a catch-up joining a poll already on its way: that read serves it, nothing extra is queued, and its snapshot is ordered", async () => {
    vi.useFakeTimers();
    const { createStream } = await import("/assets/app-stream.js") as { createStream(o: unknown): any };
    const h = heldEnv();
    const s = createStream({ mode: "full", env: h.env });
    const seen: string[] = [];
    for (const n of ["prompts", "prompt", "prompt_resolved"]) s.on(n, (d: any) => seen.push(`${n}:${d.nonce ?? (Array.isArray(d) ? d.map((x: any) => x.nonce).join("+") : "")}`));
    s.start();
    await vi.advanceTimersByTimeAsync(15_000);                // the stream says nothing: fallback poll A starts, and hangs
    expect(h.reads).toHaveLength(1);
    const done = s.catchUp();                                 // the chat attaches now (Retry)
    expect(h.reads).toHaveLength(1);
    h.sources[0].listeners.prompt_resolved({ data: JSON.stringify({ nonce: "P1" }) });   // the stream is back meanwhile
    h.sources[0].listeners.prompt({ data: JSON.stringify({ nonce: "P3" }) });
    h.reads[0]!.open(snap({ prompts: [{ nonce: "P1" }] }));
    await expect(done).resolves.toBe(true);
    expect(seen).toEqual(["prompts:P1", "prompt_resolved:P1", "prompt:P3"]);
    await vi.advanceTimersByTimeAsync(20_000);                // (the stream spoke: its own 30 s silence fallback is not due)
    expect(h.reads).toHaveLength(1);                          // no extra snapshot was queued by the join
    s.close();
  });

  it("any poll is ordered: live events during a queued or fallback read are replayed after its (older) snapshot", async () => {
    vi.useFakeTimers();
    const { createStream } = await import("/assets/app-stream.js") as { createStream(o: unknown): any };
    const h = heldEnv();
    const s = createStream({ mode: "full", env: h.env });
    const seen: string[] = [];
    for (const n of ["prompts", "prompt", "prompt_resolved", "message"]) s.on(n, (d: any) => seen.push(`${n}:${d.nonce ?? d.id ?? (Array.isArray(d) ? d.map((x: any) => x.nonce).join("+") : "")}`));
    s.start();
    s._pollOnce(); s._pollOnce();                             // A, and B queued behind it
    expect(h.reads).toHaveLength(1);
    h.reads[0]!.open(snap({ prompts: [{ nonce: "P1" }], cursor: "1-5" }));
    await vi.waitFor(() => expect(h.reads).toHaveLength(2));  // B on its way, with A's cursor
    h.sources[0].listeners.prompt_resolved({ data: JSON.stringify({ nonce: "P1" }) });
    h.sources[0].listeners.prompt({ data: JSON.stringify({ nonce: "P3" }) });
    h.sources[0].listeners.message({ data: JSON.stringify({ id: 6 }), lastEventId: "1-6" });
    h.reads[1]!.open(snap({ prompts: [{ nonce: "P1" }], cursor: "1-5" }));   // B's snapshot is older than those events
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual(["prompts:P1", "prompts:P1", "prompt_resolved:P1", "prompt:P3", "message:6"]);
    expect(s.cursor()).toBe("1-6");                          // not rewound to the snapshot's
    s.close();
  });

  it("polls never overlap: one asked for while another runs follows it", async () => {
    const { createStream } = await import("/assets/app-stream.js") as { createStream(o: unknown): any };
    const h = heldEnv();
    const s = createStream({ mode: "full", transport: "poll", env: h.env });
    s.start();                                                // the public link polls at once
    expect(h.reads).toHaveLength(1);
    const c = s.catchUp();                                    // joins the read on its way: queues nothing
    const next = s._pollOnce();                               // a poll asked for meanwhile is queued, not run alongside
    expect(h.reads).toHaveLength(1);
    h.reads[0]!.open(snap({ cursor: "1-7" }));
    await expect(c).resolves.toBe(true);
    await vi.waitFor(() => expect(h.reads).toHaveLength(2));  // then the one asked for meanwhile
    void next;
    expect(h.reads[1]!.url).toBe("/ui/poll?after=1-7");
    h.reads[1]!.open(snap());
    s.close();
  });

  it("a poll that never answers counts as failed after 10 s; the next one runs, and the late answer is ignored", async () => {
    vi.useFakeTimers();
    const { createStream } = await import("/assets/app-stream.js") as { createStream(o: unknown): any };
    const h = heldEnv();
    const s = createStream({ mode: "full", transport: "poll", env: h.env });
    const statuses: unknown[] = [];
    s.on("status", (d: unknown) => statuses.push(d));
    s.start();
    expect(h.reads).toHaveLength(1);                          // this one hangs
    await vi.advanceTimersByTimeAsync(9_999);
    expect(h.reads).toHaveLength(1);                          // the 5 s tick waited behind it
    await vi.advanceTimersByTimeAsync(1);
    expect(h.reads).toHaveLength(2);                          // given up on: the tick asked for meanwhile runs
    h.reads[1]!.open(snap({ status: { instances: [], fresh: true } }));
    await vi.advanceTimersByTimeAsync(0);
    h.reads[0]!.open(snap({ status: { instances: [], stale: true } }));
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses).toEqual([{ instances: [], fresh: true }]);
    s.close();
  });
});
