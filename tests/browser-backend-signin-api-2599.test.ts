/** Real private HTTP/session gate; all login/native handlers are inert. */
import { createServer, request, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { handleWebRequest, type WebApiContext } from "../src/web-api.js";
import { BrowserBackendSignIns } from "../src/browser-backend-signins.js";
import { LoginWindowLock } from "../src/login-window-lock.js";
import { writePendingBackendSignIns, readPendingBackendSignIns } from "../src/backend-signin-pending.js";
import { WebSessionStore, csrfTokenFor, tokenEpoch } from "../src/web-session.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
const rigs: { server: Server; service: BrowserBackendSignIns; dir: string }[] = [];
afterEach(async () => { for (const h of rigs.splice(0)) { await h.service.close(); h.server.closeAllConnections(); await new Promise<void>(r => h.server.close(() => r())); rmSync(h.dir, { recursive: true, force: true }); } vi.restoreAllMocks(); });
function deferred<T = void>() { let resolve!: (value: T | PromiseLike<T>) => void; const promise = new Promise<T>(r => { resolve = r; }); return { resolve, promise }; }
async function rig() {
  const dir = mkdtempSync(join(tmpdir(), "agend-browser-login-")), token = "scratch-fleet-token", sessions = new WebSessionStore({}), lock = new LoginWindowLock();
  writePendingBackendSignIns(dir, { version: 1, selected: ["codex", "antigravity"], pending: ["codex", "antigravity"] });
  const state = { gateway: false, auth: "invalid" as "invalid" | "valid", pane: "https://auth.openai.com/codex/device\nTEST-CODE", alive: true };
  const transport = { start: vi.fn(async () => {}), capture: vi.fn(async () => state.pane), status: vi.fn(async () => ({ alive: state.alive })), write: vi.fn(async () => {}), close: vi.fn(async () => {}) };
  const installed = vi.fn(async () => ["codex", "kiro-cli", "claude-code", "antigravity"]);
  // M-3278: the owner check mirrors FleetManager.isLocalAdminSession — an admin session on any listener, the public link's too.
  const service = new BrowserBackendSignIns({ dataDir: dir, lock, current: owner => {
    const r = owner as { handle: string }; return sessions.findByHandle(r.handle) === owner && (owner as any).tier === "admin" && sessions.isCurrent(owner as any, tokenEpoch(token));
  }, installed, checkAuth: async () => state.auth, transport: () => transport });
  const context = { webToken: token, webSessions: sessions } as WebApiContext;
  const getter = vi.fn(() => service); Object.defineProperty(context, "browserBackendSignIns", { get: getter });
  const server = createServer((req, res) => {
    if (state.gateway) bindGatewayRequest(req, { surface: "gateway", exposureId: "e".repeat(32), expectedOrigin: origin, isCurrent: () => true });
    if (!handleWebRequest(req, res, new URL(req.url!, origin), context)) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r)); const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  rigs.push({ server, service, dir });
  const session = (tier: "admin" | "read" | "guest" = "admin", surface: "local" | "gateway" = "local") => {
    const made = sessions.create({ tier, surface, label: "scratch browser", tokenEpoch: tokenEpoch(token), ...(surface === "gateway" ? { exposureId: "e".repeat(32) } : {}), ...(tier === "guest" ? { owner: { adapterId: "web", userId: "guest" } } : {}) });
    return { ...made, headers: { cookie: `agend_session=${made.sessionId}`, origin, "x-agend-csrf": csrfTokenFor(made.sessionId), "content-type": "application/json" } as Record<string, string> };
  };
  const call = (headers: Record<string, string>, body?: unknown) => new Promise<{ status: number; body: any; raw: string; headers: any }>((resolve, reject) => {
    const req = request(origin + "/ui/browser-backend-signins", { method: body ? "POST" : "GET", headers }, res => {
      let raw = ""; res.on("data", c => { raw += c; }); res.on("end", () => { try { resolve({ status: res.statusCode!, body: JSON.parse(raw), raw, headers: res.headers }); } catch (e) { reject(e); } });
    }); req.on("error", reject); req.setTimeout(5_000, () => req.destroy(Error("private HTTP deadline"))); req.end(body ? JSON.stringify(body) : undefined);
  });
  const admin = session();
  return { dir, token, sessions, lock, state, transport, installed, service, getter, session, admin, call };
}
it("only a current human admin can reach the service; header/read/guest are refused first (M-3278: the public link's admin may)", async () => {
  const h = await rig();
  for (const headers of [{}, { "x-agend-token": h.token }, h.session("read").headers, h.session("guest").headers, h.session("admin", "gateway").headers]) {
    expect([401, 403]).toContain((await h.call(headers)).status);
  }
  h.state.gateway = true;
  const gwRead = h.session("read", "gateway"); gwRead.headers.cookie = `__Host-agend_session=${gwRead.sessionId}`;
  expect((await h.call(gwRead.headers)).status).toBe(403);
  expect((await h.call(gwRead.headers, { operation: "start", backend: "codex" })).status).toBe(403);
  expect(h.getter).not.toHaveBeenCalled(); expect(h.transport.start).not.toHaveBeenCalled();
  // M-3278 (decision 7933bf90): the public link's own admin session reads the controls as a local admin does.
  const gateway = h.session("admin", "gateway"); gateway.headers.cookie = `__Host-agend_session=${gateway.sessionId}`;
  expect((await h.call(gateway.headers)).status).toBe(200);
  expect(h.getter).toHaveBeenCalled();
});
it("pending IDs for a backend without an agent survive into the authenticated dashboard", async () => {
  const h = await rig(), seen = h.admin.record.lastSeen; vi.spyOn(Date, "now").mockReturnValue(seen + 1000);
  const response = await h.call(h.admin.headers); expect(h.admin.record.lastSeen).toBe(seen);
  expect(response.status).toBe(200); expect(response.body.selected).toEqual(["codex", "antigravity"]); expect(response.body.pending).toEqual(["codex", "antigravity"]);
  expect(response.body.states.antigravity).toBe("console_only"); expect(response.headers["cache-control"]).toContain("no-store"); expect(h.transport.start).not.toHaveBeenCalled();
});
it("AGEND-113: the route takes a start for Antigravity (the service decides: the first-run checklist's own service still says console-only), and never anything outside the four", async () => {
  const h = await rig();
  const agy = await h.call(h.admin.headers, { operation: "start", backend: "antigravity" });
  expect(agy.status).toBe(409); expect(agy.body).toEqual({ error: "signin_console_only" }); expect(h.transport.start).not.toHaveBeenCalled();
  for (const backend of ["grok", "agy", "opencode", "codex; sh"]) expect((await h.call(h.admin.headers, { operation: "start", backend })).status, backend).toBe(400);
});
it("a second admin gets no hints and cannot answer the first admin's prompt", async () => {
  const h = await rig(); const started = await h.call(h.admin.headers, { operation: "start", backend: "codex" });
  expect(started.body.login.code).toBe("TEST-CODE"); const other = h.session(); const view = await h.call(other.headers);
  expect(view.body.login.mine).toBe(false); expect(view.raw).not.toMatch(/TEST-CODE|auth.openai/);
  const input = await h.call(other.headers, { operation: "input", id: started.body.login.id, revision: started.body.login.revision, action: { kind: "code", value: "nope" } });
  expect(input.status).toBe(409); expect(h.transport.write).not.toHaveBeenCalled();
});
it("CSRF, foreign origin and arbitrary input shapes cannot start the writer", async () => {
  const h = await rig();
  expect((await h.call({ ...h.admin.headers, "x-agend-csrf": "wrong" }, { operation: "start", backend: "codex" })).status).toBe(401);
  expect((await h.call({ ...h.admin.headers, origin: "https://foreign.invalid" }, { operation: "start", backend: "codex" })).status).toBe(401);
  expect((await h.call(h.admin.headers, { operation: "start", backend: "codex", command: "sh" })).status).toBe(400);
  expect(h.transport.start).not.toHaveBeenCalled();
});
it("revocation while installation is checked prevents a late child and a late hint", async () => {
  const h = await rig(), installed = deferred<string[]>(); h.installed.mockReturnValue(installed.promise);
  const response = h.call(h.admin.headers, { operation: "start", backend: "codex" }); await vi.waitFor(() => expect(h.installed).toHaveBeenCalled());
  h.sessions.revokeByHandle(h.admin.record.handle); installed.resolve(["codex"]);
  const result = await response; expect(result.status).toBe(409); expect(result.raw).not.toMatch(/TEST-CODE|auth.openai/); expect(h.transport.start).not.toHaveBeenCalled();
});
it("shares the legacy/install writer lock, and double-clicks still join one structured attempt", async () => {
  const h = await rig(), legacy = h.lock.tryClaim("install", "codex");
  const busy = await h.call(h.admin.headers, { operation: "start", backend: "codex" }); expect(busy.body.login.reason).toBe("busy"); expect(h.transport.start).not.toHaveBeenCalled();
  h.lock.release(legacy); const a = await h.call(h.admin.headers, { operation: "start", backend: "codex" }); const b = await h.call(h.admin.headers, { operation: "start", backend: "codex" });
  expect(a.body.login.id).toBe(b.body.login.id); expect(h.transport.start).toHaveBeenCalledOnce();
});
it("a verified auth check removes the pending hint; a screen/exit alone does not", async () => {
  const h = await rig(); h.state.alive = false;
  const failed = await h.call(h.admin.headers, { operation: "start", backend: "codex" }); expect(failed.body.login.reason).toBe("auth_unconfirmed"); expect(readPendingBackendSignIns(h.dir).pending).toContain("codex");
  h.state.auth = "valid"; const done = await h.call(h.admin.headers, { operation: "start", backend: "codex" }); expect(done.body.login.phase).toBe("done"); expect(readPendingBackendSignIns(h.dir).pending).toEqual(["antigravity"]);
});
it("AGEND-215: cancel {operation, backend} ends the run only when it is on that backend; an unknown backend or an extra field is refused", async () => {
  const h = await rig();
  expect((await h.call(h.admin.headers, { operation: "start", backend: "codex" })).status).toBe(200);
  expect(h.service.activeBackend).toBe("codex");
  const other = await h.call(h.admin.headers, { operation: "cancel", backend: "kiro-cli" });
  expect(other.status).toBe(200); expect(h.service.activeBackend, "another backend's cancel leaves codex running").toBe("codex"); expect(h.transport.close).not.toHaveBeenCalled();
  expect((await h.call(h.admin.headers, { operation: "cancel", backend: "../x" })).status).toBe(400);
  expect((await h.call(h.admin.headers, { operation: "cancel", backend: "codex", extra: 1 })).status).toBe(400);
  expect(h.service.activeBackend).toBe("codex");
  expect((await h.call(h.admin.headers, { operation: "cancel", backend: "codex" })).status).toBe(200);
  expect(h.service.activeBackend).toBeNull(); expect(h.transport.close).toHaveBeenCalledOnce();
});
it("M-4274: dismiss takes a checklist CLI out of the saved file; it needs an admin session and a CLI on the checklist", async () => {
  const h = await rig();
  expect((await h.call(h.session("read").headers, { operation: "dismiss", backend: "antigravity" })).status).toBe(403);
  for (const backend of ["grok", "codex; sh"]) expect((await h.call(h.admin.headers, { operation: "dismiss", backend })).status, backend).toBe(400);
  const off = await h.call(h.admin.headers, { operation: "dismiss", backend: "kiro-cli" });
  expect(off.status).toBe(409); expect(off.body).toEqual({ error: "invalid_signin_checklist" });
  const done = await h.call(h.admin.headers, { operation: "dismiss", backend: "antigravity" });
  expect(done.status).toBe(200); expect(done.body.selected).toEqual(["codex"]); expect(done.body.pending).toEqual(["codex"]);
  expect(readPendingBackendSignIns(h.dir)).toEqual({ version: 1, selected: ["codex"], pending: ["codex"] });
  expect(h.transport.start).not.toHaveBeenCalled();
});
it("M-4274: add puts CLIs on top of what is selected now; an empty or unknown list is refused", async () => {
  const h = await rig();
  expect((await h.call(h.admin.headers, { operation: "dismiss", backend: "antigravity" })).status).toBe(200);
  for (const backends of [[], ["grok"], "codex"]) expect((await h.call(h.admin.headers, { operation: "add", backends })).status, JSON.stringify(backends)).toBe(400);
  const added = await h.call(h.admin.headers, { operation: "add", backends: ["kiro-cli"] });
  expect(added.status).toBe(200); expect(added.body.selected).toEqual(["codex", "kiro-cli"]);
  expect(readPendingBackendSignIns(h.dir).selected).toEqual(["codex", "kiro-cli"]); expect(h.transport.start).not.toHaveBeenCalled();
});
it("M-4274: an old page's whole-list select changes nothing (not after a restart either): a dismissed CLI stays out until a deliberate add", async () => {
  const h = await rig();
  expect((await h.call(h.admin.headers, { operation: "dismiss", backend: "antigravity" })).status).toBe(200);
  // A new service on the same folder: what a restart serves to a page that is still open.
  const fresh = new BrowserBackendSignIns({ dataDir: h.dir, lock: h.lock, current: () => true, installed: h.installed, checkAuth: async () => "invalid", transport: () => h.transport });
  h.getter.mockReturnValue(fresh);
  // Naming a CLI that is not selected: refused, so the old page shows its own error line instead of an empty dialog. It re-posts each
  // second while that dialog is open: the refusal reads no file and runs no scan.
  await h.call(h.admin.headers); const scans = h.installed.mock.calls.length;
  for (let i = 0; i < 3; i++) {
    const stale = await h.call(h.admin.headers, { operation: "select", backends: ["codex", "antigravity", "kiro-cli"] });
    expect(stale.status).toBe(409); expect(stale.body).toEqual({ error: "invalid_signin_checklist" });
  }
  expect(h.installed.mock.calls.length).toBe(scans);
  for (const backends of [["codex"], []]) {
    const same = await h.call(h.admin.headers, { operation: "select", backends });
    expect(same.status).toBe(200); expect(same.body.selected).toEqual(["codex"]);
  }
  expect(readPendingBackendSignIns(h.dir).selected).toEqual(["codex"]);
  expect((await h.call(h.admin.headers, { operation: "add", backends: ["antigravity"] })).body.selected).toEqual(["codex", "antigravity"]);
  await fresh.close();
});
