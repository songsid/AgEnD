/**
 * M-5822: Share-this-page dialog stayed on "正在啟動連結…" ("Starting the link…") after the server had already
 * created the share and delivered its chat notice.
 *
 * Covers every layer of the fix:
 * 1. Public web gateway socket timeout: POST /ui/page-share and POST /ui/office-share survive slow quick-tunnel
 *    startup (past the 15 s default idle timeout) and restore the 15 s idle timeout afterward.
 * 2. Async job + one-time pickup + dedup on /ui/page-share and /ui/page-share/job:
 *    - slow tunnel start returns 202 { pending, jobId } right away, never lists unready shares, emits pagesChanged on ready;
 *    - polling /ui/page-share/job/<id> delivers the one-time URL once, then alreadyShared without the URL;
 *    - dropped TCP response on sync POST does not burn the one-time URL; the same session picks it up without creating a 2nd share;
 *    - another admin session cannot read or claim the first session's job or URL;
 *    - passive read & public-link route rules for /ui/page-share/job.
 * 3. PageShareDialog & app-stream:
 *    - slow async start (202 -> poll + SSE page_shares wake) ends in the link with no "Stopping…" flicker;
 *    - hung POST (never resolves) is recovered by the parallel /ui/page-share/job probe without a second POST;
 *    - lost POST with already-live share switches to "Shared until …" + Stop sharing;
 *    - tunnel refusal or bounded total wait ends in a clear error, never stuck on "Starting the link…".
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { Agent, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installDom, settle } from "./helpers/mini-dom.js";
import { h, page, type AppPage } from "./helpers/app-harness.js";

vi.mock("node:child_process", async importOriginal => {
  const real = await importOriginal<typeof import("node:child_process")>();
  const refuse = (name: string) => () => { throw new Error(`page share test: no child process (${name})`); };
  return { ...real, spawn: refuse("spawn"), spawnSync: refuse("spawnSync"), exec: refuse("exec"), execSync: refuse("execSync"),
    execFile: refuse("execFile"), execFileSync: refuse("execFileSync"), fork: refuse("fork") };
});

const { OfficeShareService } = await import("../src/office-share-service.js");
const { FleetManager } = await import("../src/fleet-manager.js");
const { csrfTokenFor, tokenEpoch } = await import("../src/web-session.js");
const { isPassiveWebRead } = await import("../src/web-auth.js");
const { createPublicWebGateway, isPublicWebRoute, PUBLIC_GATEWAY_IDLE_TIMEOUT_MS, PUBLIC_GATEWAY_SHARE_TIMEOUT_MS } = await import("../src/public-web-gateway.js");
const { TUNNEL_STARTUP_DEADLINE_MS } = await import("../src/tunnel/types.js");

const dirs: string[] = [];
const closers: Array<() => unknown> = [];
let current: AppPage | null = null;

afterEach(async () => {
  vi.restoreAllMocks();
  if (current) { await current.unmount(); current.restore(); current = null; }
  for (const c of closers.splice(0)) await c();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  delete (globalThis as any).AgendAuth;
});

interface Res { status: number; body: string; headers: Record<string, string | string[] | undefined> }
function raw(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, method, path, headers }, res => {
      const chunks: Buffer[] = []; res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), headers: res.headers }));
    });
    r.on("error", reject); if (body !== undefined) r.write(body); r.end();
  });
}

const source = { status: () => ({ instances: [] }), org: () => ({}), offices: () => ({ rev: 1, offices: [] }), acts: () => [], traffic: () => ({ now: "", items: [] }), needs: () => [], hidden: () => false };

async function fleet(opts: { ensure?: () => Promise<{ path: string }>; fail?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "agend-m5822-")); dirs.push(dir);
  const fm = new FleetManager(dir) as any;
  const logs: string[] = [];
  const log = (...a: unknown[]) => { logs.push(JSON.stringify(a)); };
  fm.logger = { info: log, warn: log, error: log, debug: log, trace: log, fatal: log, child: () => fm.logger };
  const channel: Array<[string, string]> = [];
  const sseEvents: string[] = [];
  vi.spyOn(fm, "notifyInstanceTopic").mockImplementation(((name: string, text: string) => { channel.push([name, text]); return true; }) as never);
  vi.spyOn(fm, "notifyFleetError").mockImplementation((() => true) as never);
  vi.spyOn(fm, "emitSseEvent").mockImplementation(((ev: string) => { sseEvents.push(ev); }) as never);
  fm.fleetConfig = { instances: { w: { working_directory: "/tmp" } }, defaults: {} };
  let n = 0;
  let createCalls = 0;
  fm.officeSharesInstance = new OfficeShareService({
    source,
    manager: {
      start: async (_p: unknown, ctx: { onCandidateHost?(h: string): void }) => {
        if (opts.fail) return { ok: false, errorKind: opts.fail, message: "429", leaseHeld: false } as never;
        const host = `s${++n}.trycloudflare.com`; ctx.onCandidateHost?.(host);
        return { ok: true, handle: { pageUrl: `https://${host}/ready`, onUnexpectedExit: () => () => {} } } as never;
      },
      stop: async () => ({ confirmed: true }) as never,
    },
    ensure: opts.ensure ?? (async () => ({ path: "/bin/cloudflared" })), provider: () => ({}) as never,
    config: () => ({ enabled: true }), officeExists: () => true, ownerCurrent: () => true,
    pageConfig: () => ({ enabled: true }),
    pagesChanged: (l: unknown, e: unknown) => fm.pageSharesChanged(l, e),
    log: (event: string, detail?: string) => fm.logger.info({ event, ...(detail ? { detail } : {}) }, "Office share link"),
  } as never);
  const origCreatePage = fm.officeSharesInstance.createPage.bind(fm.officeSharesInstance);
  fm.officeSharesInstance.createPage = (...a: unknown[]) => { createCalls++; return origCreatePage(...a); };
  fm.initializeWebAuthTokens(); fm.startHealthServer(0);
  await vi.waitFor(() => expect(fm.getDashboardAccess().ready).toBe(true));
  const port = ((fm.healthServer as Server).address() as { port: number }).port, origin = `http://127.0.0.1:${port}`;
  const session = (label = "t1") => {
    const { sessionId } = fm.webSessions.create({ tier: "admin", surface: "local", label, tokenEpoch: tokenEpoch(fm.webToken) });
    const cookie = `agend_session=${sessionId}`;
    return { id: sessionId, read: { cookie }, write: { cookie, origin, "x-agend-csrf": csrfTokenFor(sessionId), "content-type": "application/json" } };
  };
  closers.push(async () => { await fm.officeSharesInstance.close(); await new Promise<void>(r => (fm.healthServer as Server).close(() => r())); });
  return { fm, port, session, channel, sseEvents, logs, createCalls: () => createCalls };
}

describe("M-5822 server: async page-share job, pickup, dedup, and session isolation", () => {
  it("slow tunnel start: X-Agend-Async returns 202, hides unready share, deduplicates retry, emits SSE on ready, and delivers the one-time URL once", async () => {
    let release!: () => void;
    const held = new Promise<void>(r => { release = r; });
    const f = await fleet({ ensure: async () => { await held; return { path: "/bin/cloudflared" }; } });
    const m = f.fm.webChatHistory.record({ instance: "w", sender: "w", role: "agent", ts: new Date().toISOString(), text: "```html\n<title>Dash</title><p>ok</p>\n```" });
    const s1 = f.session("admin-1");
    const s2 = f.session("admin-2");
    const payload = JSON.stringify({ instance: "w", boot: m.boot, id: m.id, fence: 0, minutes: 60 });

    const first = await raw(f.port, "POST", "/ui/page-share", { ...s1.write, "x-agend-async": "1" }, payload);
    expect(first.status).toBe(202);
    const j1 = JSON.parse(first.body);
    expect(j1.pending).toBe(true);
    expect(j1.jobId).toMatch(/^[0-9a-f]{32}$/);

    // While tunnel is starting: listPages does not expose unready share; no premature page_shares SSE.
    expect(JSON.parse((await raw(f.port, "GET", "/ui/page-share", s1.read)).body).shares).toEqual([]);
    expect(f.sseEvents.filter(e => e === "page_shares")).toEqual([]);
    expect((await raw(f.port, "GET", `/ui/page-share/job/${j1.jobId}`, s1.read)).status).toBe(202);

    // Retry from the same session attaches to the exact same pending job (never creates a second share).
    const retry = await raw(f.port, "POST", "/ui/page-share", { ...s1.write, "x-agend-async": "1" }, payload);
    expect(retry.status).toBe(202);
    expect(JSON.parse(retry.body).jobId).toBe(j1.jobId);
    expect(f.createCalls()).toBe(1);

    // Another admin session cannot see this session's pending job.
    expect((await raw(f.port, "GET", `/ui/page-share/job/${j1.jobId}`, s2.read)).status).toBe(404);
    expect((await raw(f.port, "GET", `/ui/page-share/job?instance=w&boot=${m.boot}&id=${m.id}&fence=0`, s2.read)).status).toBe(404);

    // Finish the slow tunnel start.
    release();
    await vi.waitFor(() => expect(f.fm.officeShares.listPages()).toHaveLength(1));
    expect(f.sseEvents.filter(e => e === "page_shares")).toHaveLength(1);
    expect(f.channel).toHaveLength(1);

    // Another session still cannot claim session 1's one-time URL (gets alreadyShared without url on block lookup, 404 on jobId).
    expect((await raw(f.port, "GET", `/ui/page-share/job/${j1.jobId}`, s2.read)).status).toBe(404);
    const s2Block = await raw(f.port, "GET", `/ui/page-share/job?instance=w&boot=${m.boot}&id=${m.id}&fence=0`, s2.read);
    expect(s2Block.status).toBe(200);
    expect(JSON.parse(s2Block.body)).toMatchObject({ alreadyShared: true });
    expect(JSON.parse(s2Block.body).url).toBeUndefined();

    // Session 1 claims the one-time URL once; subsequent poll returns alreadyShared without URL.
    const claimed = await raw(f.port, "GET", `/ui/page-share/job/${j1.jobId}`, s1.read);
    expect(claimed.status).toBe(200);
    const cd = JSON.parse(claimed.body);
    expect(cd.url).toMatch(/^https:\/\/s1\.trycloudflare\.com\/p\/[A-Za-z0-9_-]{43}$/);
    const secondPoll = await raw(f.port, "GET", `/ui/page-share/job/${j1.jobId}`, s1.read);
    expect(secondPoll.status).toBe(200);
    expect(JSON.parse(secondPoll.body)).toMatchObject({ alreadyShared: true, share: { id: cd.share.id } });
    expect(JSON.parse(secondPoll.body).url).toBeUndefined();

    // Re-POSTing the already-shared block never creates a second share.
    const again = await raw(f.port, "POST", "/ui/page-share", { ...s1.write, "x-agend-async": "1" }, payload);
    expect(again.status).toBe(200);
    expect(JSON.parse(again.body)).toMatchObject({ alreadyShared: true, share: { id: cd.share.id } });
    expect(f.createCalls()).toBe(1);
    expect(f.fm.officeShares.listPages()).toHaveLength(1);
  });

  it("dropped sync POST connection does not burn the one-time URL: same session picks it up via /ui/page-share/job without creating a second share", async () => {
    let release!: () => void;
    const held = new Promise<void>(r => { release = r; });
    const f = await fleet({ ensure: async () => { await held; return { path: "/bin/cloudflared" }; } });
    const m = f.fm.webChatHistory.record({ instance: "w", sender: "w", role: "agent", ts: new Date().toISOString(), text: "```html\n<title>Lost</title>\n```" });
    const s1 = f.session("admin-1");
    const payload = JSON.stringify({ instance: "w", boot: m.boot, id: m.id, fence: 0 });

    // Start a sync POST, wait until server starts creating, then destroy the client socket mid-wait (lost response).
    let req!: ReturnType<typeof request>;
    const closed = new Promise<void>((resolve) => {
      req = request({ host: "127.0.0.1", port: f.port, method: "POST", path: "/ui/page-share", headers: s1.write });
      req.on("error", () => {});
      req.on("close", () => resolve());
      req.write(payload);
      req.end();
    });
    await vi.waitFor(() => expect(f.createCalls()).toBe(1));
    req.destroy();
    await closed;
    // Allow loopback TCP close to reach the server's ServerResponse before tunnel startup finishes.
    await new Promise(r => setTimeout(r, 80));
    release();
    await vi.waitFor(() => expect(f.fm.officeShares.listPages()).toHaveLength(1));
    await new Promise(r => setTimeout(r, 30));

    // Same session picks up the unclaimed URL via block lookup — still only 1 share and 1 notice!
    const picked = await raw(f.port, "GET", `/ui/page-share/job?instance=w&boot=${m.boot}&id=${m.id}&fence=0`, s1.read);
    expect(picked.status).toBe(200);
    const pd = JSON.parse(picked.body);
    expect(pd.url).toMatch(/^https:\/\/s1\.trycloudflare\.com\/p\/[A-Za-z0-9_-]{43}$/);
    expect(f.createCalls()).toBe(1);
    expect(f.channel).toHaveLength(1);
    expect(f.fm.officeShares.listPages()).toHaveLength(1);
  });

  it("public-link route allowlist and passive read rules cover /ui/page-share/job", () => {
    const id = "a".repeat(32);
    expect(isPublicWebRoute("GET", "/ui/page-share/job")).toBe(true);
    expect(isPublicWebRoute("GET", `/ui/page-share/job/${id}`)).toBe(true);
    expect(isPublicWebRoute("POST", "/ui/page-share/job")).toBe(false);
    expect(isPublicWebRoute("DELETE", `/ui/page-share/job/${id}`)).toBe(false);
    expect(isPublicWebRoute("GET", "/ui/page-share/job/not-a-job")).toBe(false);
    expect(isPassiveWebRead("GET", "/ui/page-share")).toBe(true);
    expect(isPassiveWebRead("GET", "/ui/page-share/job")).toBe(true);
    expect(isPassiveWebRead("GET", `/ui/page-share/job/${id}`)).toBe(true);
    expect(isPassiveWebRead("POST", "/ui/page-share")).toBe(false);
  });
});

describe("M-5822 public-web-gateway: share creation survives past the 15 s idle timeout", () => {
  it("PUBLIC_GATEWAY_SHARE_TIMEOUT_MS exceeds TUNNEL_STARTUP_DEADLINE_MS and slow POST /ui/page-share + /ui/office-share succeed while idle routes still time out", async () => {
    expect(PUBLIC_GATEWAY_IDLE_TIMEOUT_MS).toBe(15_000);
    expect(PUBLIC_GATEWAY_SHARE_TIMEOUT_MS).toBeGreaterThan(TUNNEL_STARTUP_DEADLINE_MS);

    const HOST = "share-timeout.trycloudflare.com";
    const g = createPublicWebGateway({
      exposureId: "e-m5822", isCurrent: () => true, isOpen: () => true,
      limits: { idleTimeoutMs: 120, shareTimeoutMs: 800 },
      dispatch: (_req, res) => {
        setTimeout(() => {
          if (!res.destroyed && !res.writableEnded) { res.writeHead(200, { "Content-Type": "application/json" }); res.end('{"ok":true}'); }
        }, 280);
      },
    });
    const url = await g.listen(); g.setHost(HOST);
    closers.push(() => g.close());
    const port = Number(url.port);

    const send = (method: string, path: string, agent: Agent): Promise<{ status?: number; error?: string }> => new Promise((resolve) => {
      const r = request({ host: "127.0.0.1", port, method, path, headers: { host: HOST }, agent }, (res) => {
        res.resume(); res.on("end", () => resolve({ status: res.statusCode }));
      });
      r.on("error", (e: NodeJS.ErrnoException) => resolve({ error: e.code ?? e.message }));
      r.end();
    });

    const keepAlive = new Agent({ keepAlive: true, maxSockets: 1 });
    closers.push(() => keepAlive.destroy());

    // Slow share routes (> 120 ms idleTimeoutMs, < 800 ms shareTimeoutMs) succeed!
    expect(await send("POST", "/ui/page-share", keepAlive)).toEqual({ status: 200 });
    expect(await send("POST", "/ui/office-share", new Agent({ keepAlive: false }))).toEqual({ status: 200 });

    // On the SAME keep-alive socket after POST /ui/page-share finished, an ordinary stalled GET still times out at 120 ms!
    const stalled = await send("GET", "/assets/app.js", keepAlive);
    expect(stalled.status).toBeUndefined();
    expect(stalled.error).toMatch(/ECONNRESET|socket hang up|EPIPE/);
  }, 15_000);
});

describe("M-5822 UI: PageShareDialog handles slow async starts, hung POSTs, SSE wake, and already-created pickup", () => {
  const FROM = { boot: "b", id: 1, fence: 0 };
  const BLOCK = { instance: "w", from: FROM, title: "Report", sender: "w", ts: "2026-12-29T05:24:00Z" };
  const SHARE = { id: "a1b2c3d4", instance: "w", title: "Report", owner: "person:web:1", from: FROM, bytes: 20, createdAt: Date.now(), expiresAt: Date.now() + 3_600_000 };
  const SHARE_URL = `https://s1.trycloudflare.com/p/${"T".repeat(43)}`;
  const FAST_TIMINGS = { postTimeoutMs: 400, postProbeMs: 40, pollIntervalMs: 60, pollReqTimeoutMs: 200, totalWaitMs: 600 };

  it("app-stream.js subscribes to page_shares SSE events", () => {
    const src = readFileSync(join(process.cwd(), "src/ui/shared/app-stream.js"), "utf8");
    expect(src).toContain('"page_shares"');
  });

  it("slow async start (202 -> poll -> SSE page_shares wake) shows the link with no Stopping flicker", async () => {
    const base = installDom({});
    // @ts-expect-error — a JS module of the app, with no types
    const PS: any = await import("../src/ui/page-share-dialog.js");
    const { appStore } = await import("/assets/app-store.js");
    base.restore();

    const listeners = new Map<string, Set<() => void>>();
    const streamOn = (ev: string, fn: () => void) => {
      let set = listeners.get(ev); if (!set) { set = new Set(); listeners.set(ev, set); }
      set.add(fn); return () => set!.delete(fn);
    };
    const emitSse = (ev: string) => { for (const fn of [...(listeners.get(ev) ?? [])]) fn(); };

    let ready = false;
    let pollCount = 0;
    const reply = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
    const get = vi.fn(async (path: string, init: { method?: string } = {}) => {
      if (init.method === "POST" && path === "/ui/page-share") return reply(202, { pending: true, jobId: "f".repeat(32) });
      if (path === `/ui/page-share/job/${"f".repeat(32)}`) {
        pollCount++;
        return ready ? reply(200, { share: SHARE, url: SHARE_URL }) : reply(202, { pending: true, jobId: "f".repeat(32) });
      }
      if (path === "/ui/page-share") return reply(200, { enabled: true, cdn: false, shares: ready ? [SHARE] : [] });
      return reply(404, { error: "not_found" });
    });

    current = page({});
    (globalThis as any).AgendAuth = { canWrite: async () => true };
    appStore.set({ streamOn });
    await current.mount(h(PS.PageShareDialog, { block: BLOCK, get, timings: { ...FAST_TIMINGS, pollIntervalMs: 5_000, totalWaitMs: 6_000 }, onClose: () => {} }));
    const doc = current.document as any;

    doc.querySelector(".ps-create").click();
    await settle(4);
    expect(doc.querySelector(".ps-create")?.textContent).toBe("Starting the link…");
    expect(pollCount).toBe(1);

    // Tunnel becomes ready and server emits SSE page_shares -> wakes immediately (does NOT wait 5 s pollIntervalMs!).
    ready = true;
    emitSse("page_shares");
    await vi.waitFor(() => expect(doc.querySelector(".ps-url")?.value).toBe(SHARE_URL), { timeout: 1_000 });
    expect(doc.querySelector(".ps-copy")).toBeTruthy();
    expect(doc.querySelector(".ps-stop")?.textContent).toBe("Stop sharing");
    appStore.set({ streamOn: null });
  });

  it("hung POST (never resolves, ignores AbortSignal) is recovered by the parallel /ui/page-share/job probe without a second POST", async () => {
    const base = installDom({});
    // @ts-expect-error — a JS module of the app, with no types
    const PS: any = await import("../src/ui/page-share-dialog.js");
    base.restore();

    let postCount = 0;
    const reply = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
    const get = vi.fn(async (path: string, init: { method?: string } = {}) => {
      if (init.method === "POST" && path === "/ui/page-share") {
        postCount++;
        return new Promise(() => {}); // simulates silently hung TCP/localhost socket
      }
      if (path.startsWith("/ui/page-share/job?")) return reply(200, { share: SHARE, url: SHARE_URL });
      if (path === "/ui/page-share") return reply(200, { enabled: true, cdn: false, shares: [SHARE] });
      return reply(404, { error: "not_found" });
    });

    current = page({});
    (globalThis as any).AgendAuth = { canWrite: async () => true };
    await current.mount(h(PS.PageShareDialog, { block: BLOCK, get, timings: FAST_TIMINGS, onClose: () => {} }));
    const doc = current.document as any;

    doc.querySelector(".ps-create").click();
    await vi.waitFor(() => expect(doc.querySelector(".ps-url")?.value).toBe(SHARE_URL), { timeout: 1_500 });
    expect(postCount).toBe(1);
    expect(doc.querySelector(".ps-err")).toBe(null);
  });

  it("lost POST when share already exists on server switches cleanly to Shared until + Stop sharing (no stuck state, no 2nd POST)", async () => {
    const base = installDom({});
    // @ts-expect-error — a JS module of the app, with no types
    const PS: any = await import("../src/ui/page-share-dialog.js");
    base.restore();

    let postCount = 0;
    const reply = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
    const get = vi.fn(async (path: string, init: { method?: string } = {}) => {
      if (init.method === "POST" && path === "/ui/page-share") { postCount++; throw new TypeError("Failed to fetch"); }
      if (path.startsWith("/ui/page-share/job?")) return reply(200, { share: SHARE, alreadyShared: true });
      if (path === "/ui/page-share") return reply(200, { enabled: true, cdn: false, shares: [SHARE] });
      return reply(404, { error: "not_found" });
    });

    current = page({});
    (globalThis as any).AgendAuth = { canWrite: async () => true };
    await current.mount(h(PS.PageShareDialog, { block: BLOCK, get, timings: FAST_TIMINGS, onClose: () => {} }));
    const doc = current.document as any;

    doc.querySelector(".ps-create").click();
    await vi.waitFor(() => expect(doc.querySelector(".ps-now")?.textContent).toContain("Stop sharing ends the link at once"), { timeout: 1_500 });
    expect(postCount).toBe(1);
    expect(doc.querySelector(".ps-stop")?.textContent).toBe("Stop sharing");
  });

  it("bounded wait: a server that never answers exits Creating… with a clear error instead of hanging forever", async () => {
    const base = installDom({});
    // @ts-expect-error — a JS module of the app, with no types
    const PS: any = await import("../src/ui/page-share-dialog.js");
    base.restore();

    const get = vi.fn(async () => new Promise(() => {}));

    current = page({});
    (globalThis as any).AgendAuth = { canWrite: async () => true };
    const freshBlock = { ...BLOCK, from: { boot: "b", id: 99, fence: 0 } };
    await current.mount(h(PS.PageShareDialog, { block: freshBlock, get, timings: { postTimeoutMs: 120, postProbeMs: 40, pollIntervalMs: 40, pollReqTimeoutMs: 80, totalWaitMs: 180 }, onClose: () => {} }));
    const doc = current.document as any;

    doc.querySelector(".ps-create").click();
    await vi.waitFor(() => expect(doc.querySelector(".ps-err")?.textContent).toBe("The link could not be made."), { timeout: 2_000 });
    expect(doc.querySelector(".ps-create")?.textContent).toBe("Share");
  });
});
