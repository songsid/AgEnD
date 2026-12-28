/** M-5487: /ui/setup-check over real request handling: who may ask, which agent is meant, and that "Later" is announced at once. */
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { handleWebRequest } from "../src/web-api.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { WebSessionStore, csrfTokenFor, tokenEpoch } from "../src/web-session.js";

const TOKEN = "e".repeat(48), PUB = "https://sample.trycloudflare.com", LOCAL = "http://127.0.0.1:19280", exposureId = "a".repeat(32);
function setup() {
  let away = false, dismissed = false; const order: string[] = [], open = { state: "open" as const, agent: "helper" };
  const check = {
    view: vi.fn(() => open),
    start: vi.fn((_agent?: string) => ({ state: "waiting" as const, agent: "helper" })),
    later: vi.fn(() => { away = true; order.push("later"); }),
    dismiss: vi.fn(() => { dismissed = true; order.push("dismiss"); }),
    toolView: vi.fn(() => ({ ready: true, installed: true, backend: "claude-code", label: "Claude Code", canInstall: true, canSignIn: true })),
    agentIsGeneral: vi.fn((agent: string | null) => agent === "general"),
    get putAway() { return away; },
    get dismissed() { return dismissed; },
  };
  const markStatusDirty = vi.fn(() => { order.push("announced"); }), sessions = new WebSessionStore();
  const call = (method: "GET" | "POST", path: string, who: { tier?: "admin" | "read" | "guest"; link?: boolean } = {}) => {
    const s = sessions.create({ tier: who.tier ?? "admin", surface: who.link ? "gateway" : "local", exposureId: who.link ? exposureId : undefined, label: "t", tokenEpoch: tokenEpoch(TOKEN),
      ...(who.tier === "guest" ? { owner: { adapterId: "demo-bot", userId: "demo-guest" } } : {}) } as never);
    const origin = who.link ? PUB : LOCAL, headers = { host: new URL(origin).host, cookie: `${who.link ? "__Host-" : ""}agend_session=${s.sessionId}`, origin, "sec-fetch-site": "same-origin", "x-agend-csrf": csrfTokenFor(s.sessionId) };
    return new Promise<{ status: number; body: any }>(resolve => {
      const req = Object.assign(new EventEmitter(), { method, url: path, headers, destroy: vi.fn(), resume: vi.fn() });
      if (who.link) bindGatewayRequest(req as never, { surface: "gateway", exposureId, expectedOrigin: PUB, isCurrent: () => true });
      let status = 0; const res = Object.assign(new EventEmitter(), { headersSent: false, destroyed: false, setHeader() {}, writeHead: (c: number) => { status = c; }, end: (t = "") => resolve({ status, body: t ? JSON.parse(String(t)) : null }) });
      handleWebRequest(req as never, res as never, new URL(path, origin), { webToken: TOKEN, webSessions: sessions, fleetConfig: { defaults: {}, instances: {} }, logger: { debug() {}, info() {}, warn() {}, error() {} },
        getUiStatus: () => ({ instances: [] }), markStatusDirty, setupCheck: () => check } as never);
    });
  };
  return { check, call, order, markStatusDirty };
}

describe("/ui/setup-check", () => {
  it("answers this computer's admin in the page's language, including tool readiness and General flag", async () => {
    const x = setup(); const r = await x.call("GET", "/ui/setup-check?lang=zh-TW"); expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ state: "open", agent: "helper", later: false, dismissed: false, isGeneral: false, tool: { ready: true, installed: true, backend: "claude-code", label: "Claude Code" } });
    expect(r.body.line).toContain("現在請 helper");
    expect((await x.call("GET", "/ui/setup-check")).body.line).toContain("Ask helper for a short answer"); expect(x.check.start).not.toHaveBeenCalled();
  });
  it("asks for the agent the page named", async () => {
    const x = setup(); expect((await x.call("POST", "/ui/setup-check?lang=en&agent=helper")).body.state).toBe("waiting"); expect(x.check.start).toHaveBeenCalledExactlyOnceWith("helper");
  });
  it("Later is kept first and announced right after: a page reloaded at once doesn't show the card again", async () => {
    const x = setup(); expect((await x.call("POST", "/ui/setup-check/later?lang=en")).body).toMatchObject({ later: true }); expect(x.order).toEqual(["later", "announced"]); expect(x.check.start).not.toHaveBeenCalled();
    await x.call("GET", "/ui/setup-check"); expect(x.markStatusDirty).toHaveBeenCalledOnce();
  });
  it("Dismiss is kept first and announced right after: the post-answer starter panel stays gone", async () => {
    const x = setup(); expect((await x.call("POST", "/ui/setup-check/dismiss?lang=en")).body).toMatchObject({ dismissed: true }); expect(x.order).toEqual(["dismiss", "announced"]); expect(x.check.start).not.toHaveBeenCalled();
    await x.call("GET", "/ui/setup-check"); expect(x.markStatusDirty).toHaveBeenCalledOnce();
  });
  it.each<[string, { tier?: "admin" | "read" | "guest"; link?: boolean }]>([["a read-only session", { tier: "read" }], ["a guest", { tier: "guest" }], ["an admin over the public link", { link: true }]])("refuses %s, for every request", async (_n, who) => {
    const x = setup();
    for (const [method, path] of [["GET", "/ui/setup-check"], ["POST", "/ui/setup-check?agent=helper"], ["POST", "/ui/setup-check/later"], ["POST", "/ui/setup-check/dismiss"]] as const) expect([401, 403, 404]).toContain((await x.call(method, path, who)).status);
    expect(x.check.view).not.toHaveBeenCalled(); expect(x.check.start).not.toHaveBeenCalled(); expect(x.check.later).not.toHaveBeenCalled(); expect(x.check.dismiss).not.toHaveBeenCalled();
  });
});
