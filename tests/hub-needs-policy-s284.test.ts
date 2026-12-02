/**
 * M-4097 P3 (S-284): Needs you lists a shared agent's held first Hub questions, and — when the owner should choose there —
 * P2's generic choices, saved through POST /ui/needs/hub-policy by a verified administrator only, by choice id and level.
 */
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { WebSessionStore, tokenEpoch, csrfTokenFor } from "../src/web-session.js";
import { handleWebRequest } from "../src/web-api.js";
import { deriveNeedsYou } from "../src/needs-you.js";
import { isPublicWebRoute } from "../src/public-web-gateway.js";

const token = "c".repeat(48), local = "http://127.0.0.1:19280";
function request(path: string, method = "GET", headers: Record<string, string> = {}) {
  const req = Object.assign(new EventEmitter(), { method, url: path, headers: { host: "127.0.0.1:19280", ...headers } as Record<string, string>, destroy: vi.fn(), socket: { destroy: vi.fn() } });
  let status = 0, body = "";
  const res = Object.assign(new EventEmitter(), { destroyed: false, headersSent: false, writableEnded: false,
    setHeader() {}, writeHead: (code: number) => { status = code; }, end: (text = "") => { body = text; }, write: () => true, destroy: vi.fn() });
  return { req, res, status: () => status, json: () => JSON.parse(body), feed: (value: unknown) => { req.emit("data", Buffer.from(JSON.stringify(value))); req.emit("end"); } };
}
const flush = async () => { for (let n = 0; n < 30; n++) await Promise.resolve(); };
const ctx = (store: WebSessionStore) => ({
  webToken: token, webSessions: store, logger: { info() {}, debug() {}, error() {}, warn() {} }, sseClients: new Set(),
  getUiStatus: () => ({ instances: [] }), listWebPrompts: () => [], needsYouItems: () => [],
}) as any;
const signedIn = () => {
  const store = new WebSessionStore(), session = store.create({ tier: "admin", surface: "local", label: "t", tokenEpoch: tokenEpoch(token) });
  return { store, headers: { cookie: `agend_session=${session.sessionId}`, origin: local, "x-agend-csrf": csrfTokenFor(session.sessionId) } };
};
const admin = { platform: "discord", adapterId: "dc", userId: "42", label: "Owner" };

describe("M-4097 P3 the Needs-you item", () => {
  const derive = (fallback?: { id: string; choices: Array<{ level: 1 | 2 | 3; title: string; text: string }> }) => deriveNeedsYou({
    instances: [], prompts: [], deliveries: [], ownerOf: () => "dc",
    hubPolicyHolds: [{ agent: "desk", holdId: "h1", since: 5, expiresAt: 99, count: 2, ...(fallback ? { fallback } : {}) }],
  } as never).find(i => i.reason === "hub_policy_setup");

  it("one item per hold, under the agent; no question, no asker", () => {
    expect(derive()).toEqual({ id: "hub-policy:desk:h1", type: "hub", instance: "desk", owner: "dc", reason: "hub_policy_setup", detail: "", since: 5,
      hubPolicy: { holdId: "h1", count: 2, expiresAt: 99 } });
  });
  it("P2's choices with the full text each press saves, bound to its id", () => {
    const choices = [{ level: 2 as const, title: "Status only", text: "Status only\nExample: …" }, { level: 3 as const, title: "Ask me first", text: "Ask me first\n…" }];
    expect(derive({ id: "fb1", choices })?.hubPolicy).toEqual({ holdId: "h1", count: 2, expiresAt: 99, choiceId: "fb1", choices });
  });
});

describe("M-4097 P3 POST /ui/needs/hub-policy", () => {
  it("a verified administrator's choice is handed over by id and level, with the actor re-read inside the save", async () => {
    const { store, headers } = signedIn();
    const r = request("/ui/needs/hub-policy", "POST", headers);
    const save = vi.fn(async (_a: string, _i: string, _l: number, actor: () => unknown) => (actor() ? { status: 200, code: "saved" } : { status: 403, code: "verification-required" }));
    const c = { ...ctx(store), contactActor: () => admin, saveHubPolicyChoice: save };
    handleWebRequest(r.req as never, r.res as never, new URL(r.req.url, local), c as never);
    r.feed({ agent: "desk", id: "fb1", level: 2, text: "ignored: the page never sends policy text" }); await flush();
    expect(r.status()).toBe(200);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]!.slice(0, 3)).toEqual(["desk", "fb1", 2]);
    expect(save.mock.calls[0]![3]()).toEqual(admin);
  });

  it("no verified administrator: refused before anything is saved", async () => {
    const { store, headers } = signedIn();
    const r = request("/ui/needs/hub-policy", "POST", headers);
    const c = { ...ctx(store), contactActor: () => null, saveHubPolicyChoice: vi.fn() };
    handleWebRequest(r.req as never, r.res as never, new URL(r.req.url, local), c as never);
    r.feed({ agent: "desk", id: "fb1", level: 2 }); await flush();
    expect(r.status()).toBe(403); expect(r.json().code).toBe("verification-required");
    expect(c.saveHubPolicyChoice).not.toHaveBeenCalled();
  });

  it.each([{ agent: "desk", id: "fb1", level: 4 }, { agent: "desk", id: 7, level: 1 }, { id: "fb1", level: 1 }])("a malformed choice %j is refused", async (bad) => {
    const { store, headers } = signedIn();
    const r = request("/ui/needs/hub-policy", "POST", headers);
    const c = { ...ctx(store), contactActor: () => admin, saveHubPolicyChoice: vi.fn() };
    handleWebRequest(r.req as never, r.res as never, new URL(r.req.url, local), c as never);
    r.feed(bad); await flush();
    expect(r.status()).toBe(400); expect(c.saveHubPolicyChoice).not.toHaveBeenCalled();
  });

  it("missing CSRF cannot save, even for a verified administrator", async () => {
    const { store, headers } = signedIn();
    const { ["x-agend-csrf"]: _csrf, ...noCsrf } = headers;
    const r = request("/ui/needs/hub-policy", "POST", noCsrf);
    const c = { ...ctx(store), contactActor: () => admin, saveHubPolicyChoice: vi.fn() };
    handleWebRequest(r.req as never, r.res as never, new URL(r.req.url, local), c as never);
    r.feed({ agent: "desk", id: "fb1", level: 2 }); await flush();
    expect(r.status()).toBe(401); expect(c.saveHubPolicyChoice).not.toHaveBeenCalled();
  });

  it("works over the public link (the route checks the administrator itself)", () => {
    expect(isPublicWebRoute("POST", "/ui/needs/hub-policy")).toBe(true);
  });
});
