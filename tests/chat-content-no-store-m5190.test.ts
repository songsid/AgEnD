/**
 * M-5190: an answer that carries chat text is never kept — by a browser, by a proxy, or at the public link's edge.
 * The listener sets `Cache-Control: no-store` on every answer before it is routed (applyWebSecurityHeaders), so a chat route
 * has it unless the route writes its own. The live stream did: `no-cache`, which lets a copy be stored. These ask for the
 * routes over real HTTP, on the dashboard's own port and through the public link's gateway, and hold the list of the routes
 * that may be stored.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../src/logger.js", async original => {
  const silent: Record<string, unknown> = new Proxy({}, { get: (_t, key) => (key === "child" ? () => silent : key === "level" ? "silent" : () => {}) });
  return { ...await original<typeof import("../src/logger.js")>(), createLogger: () => silent };
});
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { FleetManager } = await import("../src/fleet-manager.js");
const { createPublicWebGateway } = await import("../src/public-web-gateway.js");
const { tokenEpoch } = await import("../src/web-session.js");

const HOST = "dash.example.org", EXPOSURE = "e".repeat(32), KEY = "abc-1";
/** [path, the status an admin gets here]: each can carry what was said in a chat. Search, pins and files need more than this
 *  bare fleet; the list at the end holds them. */
const CHAT: Array<[string, number]> = [
  ["/ui/history?instance=a", 200], ["/ui/history?instance=a&limit=200&status=1", 200],
  [`/ui/history/older?instance=a&before=${KEY}`, 200], [`/ui/history/newer?instance=a&after=${KEY}`, 200], [`/ui/history/around?instance=a&key=${KEY}`, 200],
  ["/ui/poll", 200], ["/ui/events", 200],
  ["/ui/prompts", 200], ["/ui/steps?instance=a", 200], ["/ui/subagents?instance=a", 200], ["/ui/tasks", 200],
];

describe("over real HTTP", () => {
  let dir = "", fm: any, port = 0;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "agend-nostore-")); fm = new FleetManager(dir);
    const quiet = () => {}; fm.logger = { info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet, fatal: quiet, child: () => fm.logger };
    vi.spyOn(fm, "notifyFleetError").mockImplementation(() => true);
    fm.initializeWebAuthTokens(); fm.startHealthServer(0);
    await vi.waitFor(() => expect(fm.getDashboardAccess().ready).toBe(true));
    port = ((fm.healthServer as Server).address() as { port: number }).port;
  });
  afterEach(async () => { fm.healthServer.closeAllConnections(); await new Promise<void>(r => fm.healthServer.close(() => r())); fm.healthServer = null; vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); });
  const session = (link: Record<string, unknown>) => fm.webSessions.create({ tier: "admin", label: "t", tokenEpoch: tokenEpoch(fm.getDashboardAccess().token), ...link }).sessionId;
  /** The status and headers alone: a live stream never ends. */
  const head = (to: number, path: string, headers: Record<string, string>) => new Promise<{ status?: number; cache?: string }>((resolve, reject) => {
    const q = request({ host: "127.0.0.1", port: to, path, headers, agent: false }, res => { resolve({ status: res.statusCode, cache: res.headers["cache-control"] }); res.on("error", () => {}); q.destroy(); });
    q.on("error", reject).end();
  });

  it("on the dashboard's own port", async () => {
    const cookie = `agend_session=${session({ surface: "local" })}`;
    for (const [path, status] of CHAT) expect([path, await head(port, path, { cookie })]).toEqual([path, { status, cache: expect.stringMatching(/\bno-store\b/) }]);
  }, 30_000);

  it("through the public link's gateway", async () => {
    const gateway = createPublicWebGateway({ exposureId: EXPOSURE, hostname: HOST, isCurrent: () => true, isOpen: () => true, dispatch: (q: never, s: never) => fm.dispatchWebHttp(q, s, port) } as never);
    try {
      const at = Number((await gateway.listen()).port); gateway.setHost(HOST);
      const headers = { host: HOST, cookie: `__Host-agend_session=${session({ surface: "gateway", exposureId: EXPOSURE })}`, "sec-fetch-site": "same-origin" };
      for (const [path, status] of CHAT) expect([path, await head(at, path, headers)]).toEqual([path, { status, cache: expect.stringMatching(/\bno-store\b/) }]);
    } finally { gateway.close(); }
  }, 30_000);
});

it("web-api.ts and view-api.ts let only pictures, styles and program files be stored", () => {
  const stored = ["src/web-api.ts", "src/view-api.ts"].flatMap(file => readFileSync(file, "utf8").split("\n").filter(line => line.includes('Cache-Control"'))
    .flatMap(line => line.match(/"[^"]*(?:max-age|no-cache)[^"]*"|IMMUTABLE_\w+/g) ?? []).map(policy => `${file} ${policy.replaceAll('"', "")}`));
  // A new line here is a decision: its answer must carry no message, no file from a chat, and nothing said in one.
  const versioned = "private, max-age=31536000, immutable";
  expect(stored).toEqual([
    `src/web-api.ts ${versioned}`, `src/web-api.ts ${versioned}`,             // an office skin's description and its pictures
    `src/web-api.ts ${versioned}`, `src/web-api.ts ${versioned}`,             // the person's own CSS and its assets
    "src/web-api.ts IMMUTABLE_PRIVATE", `src/web-api.ts ${versioned}`,        // the page's scripts and vendor files
    "src/web-api.ts private, max-age=86400", "src/web-api.ts private, max-age=86400", // theme pictures; avatars and emoji
    "src/view-api.ts no-cache", "src/view-api.ts no-cache",                   // a card's picture; an avatar
  ]);
});
