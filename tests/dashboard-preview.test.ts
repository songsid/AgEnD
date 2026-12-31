import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dashboardPreview, previewList, previewRunning } from "../src/dashboard-preview.js";
import { handleSettingsRequest } from "../src/settings-api.js";
import { WEB_SESSION_COOKIE, isPassiveWebRead } from "../src/web-auth.js";
import { tokenEpoch, WebSessionStore } from "../src/web-session.js";
import { isPublicWebRoute } from "../src/public-web-gateway.js";
import type { WebApiContext } from "../src/web-api.js";
// @ts-expect-error Standalone development helper.
import { serve } from "../scripts/manual/dashboard-preview/preview.mjs";

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });
const loopback = async (server: Server) => {
  cleanup.push(() => { server.close(); server.closeAllConnections(); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error();
  return address.port;
};
async function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), "preview-test-"));
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const file = join(dataDir, "dashboard-preview.json");
  const generation = "a".repeat(64);
  const { server, digest } = serve(Buffer.from(JSON.stringify({ js: "branch-code", css: "" })), 0, generation);
  const port = await loopback(server);
  const pin = { generation, digest, port, commit: "b".repeat(40), ref: "sidebar" };
  const save = () => writeFileSync(file, JSON.stringify(pin));
  save();
  const webToken = "preview-test";
  const webSessions = new WebSessionStore();
  const issue = (tier: "admin" | "guest", userId: string) => webSessions.create({
    tier, label: "Sample", tokenEpoch: tokenEpoch(webToken), surface: "local", owner: { adapterId: "sample", userId },
  });
  const admin = issue("admin", "one"), guest = issue("guest", "two");
  const web = { dashboard_preview: true };
  const ctx = { webToken, webSessions, dataDir, fleetConfig: { web } } as unknown as WebApiContext;
  const dashboard = await loopback(createServer((req, res) => {
    void dashboardPreview(req, res, new URL(req.url!, "http://localhost"), ctx, () => ({
      instances: [{ name: "Sample", status: "running", model: "private", working_directory: "private" }],
    }));
  }));
  const read = (path: string, session = admin.sessionId, method = "GET") => fetch("http://127.0.0.1:" + dashboard + path, {
    method, headers: session ? { cookie: WEB_SESSION_COOKIE + "=" + session } : { "X-Agend-Token": webToken },
  });
  return { file, port, pin, save, web, read, issue, admin, guest, webSessions };
}

describe("dashboard preview", () => {
  it("projects explicit safe fields even for malformed status", () => {
    expect(previewList({ instances: [null, { name: "A", tags: [{ token: "private" }, "team"], status: "private", model: "private" }] }))
      .toEqual([{ name: "A", tags: ["team"], teams: [], status: "unknown", general: false, display_name: "" }]);
  });
  it("S-1553: says whether a preview program runs: none registered, one that answers, one left over from a crash", async () => {
    const none = mkdtempSync(join(tmpdir(), "preview-none-")); cleanup.push(() => rmSync(none, { recursive: true, force: true }));
    expect(await previewRunning(none)).toBe(false);
    const f = await fixture(), dir = join(f.file, "..");
    expect(await previewRunning(dir)).toBe(true);
    const said = (dataDir: string) => new Promise(resolve => {   // …and Settings is told with the rest of its schema: at once when none is registered
      handleSettingsRequest({ method: "GET", url: "/api/settings/schema", headers: {} } as any, { setHeader() {}, writeHead() {}, end: (text: string) => resolve(JSON.parse(text).dashboard_preview_running) } as any,
        new URL("http://127.0.0.1/api/settings/schema"), { fleetConfig: {}, dataDir } as any);
    });
    expect([await said(none), await said(dir)]).toEqual([false, true]);
    f.pin.generation = "c".repeat(64); f.save();               // registered, but what answers there isn't it
    expect(await previewRunning(dir)).toBe(false);
    expect(await said(dir)).toBe(false);
  });
  it("allows only exact GET routes on the link and polling never extends a session", () => {
    expect(isPassiveWebRead("GET", "/preview/status")).toBe(true);
    for (const path of ["/preview", "/preview/status", "/preview/bundle"]) {
      expect(isPublicWebRoute("GET", path)).toBe(true);
      expect(isPublicWebRoute("POST", path)).toBe(false);
      expect(isPublicWebRoute("GET", path + "/extra")).toBe(false);
    }
  });
  it("requires both opt-in and a current admin on every route, even on loopback", async () => {
    const f = await fixture();
    for (const path of ["/preview", "/preview/bundle", "/preview/status"]) {
      expect((await f.read(path, f.guest.sessionId)).status).toBe(404);
      expect((await f.read(path, "")).status).toBe(404);
      expect((await f.read(path, undefined, "POST")).status).toBe(404);
      f.web.dashboard_preview = false;
      expect((await f.read(path)).status).toBe(404);
      f.web.dashboard_preview = true;
    }
    expect((await fetch("http://127.0.0.1:" + f.port + "/bundle")).status).toBe(404);
    const page = await f.read("/preview");
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    const html = await page.text();
    expect(html).toContain('setAttribute("sandbox","allow-scripts")');
    expect(html).not.toMatch(/branch-code|allow-same-origin|__NONCE__/);
    const data = await f.read("/preview/status");
    expect(data.headers.get("cache-control")).toContain("no-store");
    expect(await data.text()).not.toContain("private");
    f.webSessions.revokeAll();
    expect((await f.read("/preview/status")).status).toBe(404);
  });
  it("binds preferences to viewer and ref, and fails closed on tampering or stop", async () => {
    const f = await fixture();
    const first = await (await f.read("/preview/bundle")).json();
    expect(first.bundle.js).toBe("branch-code");
    const key = async (session?: string) => (await (await f.read("/preview/status", session)).json()).viewerKey;
    expect(await key(f.issue("admin", "two").sessionId)).not.toBe(first.viewerKey);
    expect(await key(f.issue("admin", "one").sessionId)).toBe(first.viewerKey);
    f.pin.ref = "another"; f.save();
    expect(await key()).not.toBe(first.viewerKey);
    f.pin.digest = "d".repeat(64); f.save();
    expect((await f.read("/preview/bundle")).status).toBe(404);
    unlinkSync(f.file);
    expect((await f.read("/preview")).status).toBe(404);
  });
});
