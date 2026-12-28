/**
 * M-4350 PR 2: the sub-topic web routes — an admin session's (a guest's or a read-only session's: refused), the person's
 * name as who started it, the controller's refusals as 409; a message to an archived or closing sub-topic refused; the
 * public link lets them through as it lets creating an agent.
 */
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import { WebSessionStore, csrfTokenFor, tokenEpoch } from "../src/web-session.js";
import { handleWebRequest } from "../src/web-api.js";
import { isPublicWebRoute } from "../src/public-web-gateway.js";

const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) { s.closeAllConnections(); await new Promise<void>((r) => s.close(() => r())); }
});

async function rig(revokeAfterDispatch = false) {
  const token = "a".repeat(48), sessions = new WebSessionStore();
  const admin = sessions.create({ tier: "admin", surface: "local", label: "admin", tokenEpoch: tokenEpoch(token) });
  const calls: any[] = [];
  const capped = { error: "dev already has 6 open sub-topics. Archive one first. The one idle longest is T2.", code: "sub_topic_cap_agent", limit: 6,
    idle: { child: "dev-sub2", title: "T2", parent: "dev" } };
  const ctl = {
    start: async (input: any) => { calls.push(["start", input]); return input.title === "full" ? { error: "dev already has 6 open sub-topics." } : input.title === "capped" ? capped : { child: "dev-sub1" }; },
    close: (child: string) => { calls.push(["close", child]); return { ok: true }; },
    answerIdleReminder: (child: string, stretch: string, action: string) => { calls.push(["reminder", child, stretch, action]);
      return stretch === "old" ? { error: "This reminder no longer applies.", code: "sub_topic_reminder_stale" } : { ok: true }; },
    setKeepOpen: (child: string, keep: boolean) => { calls.push(["keep", child, keep]); return child === "dev-sub9" ? { error: "dev-sub9 is archived", code: "sub_topic_not_open" } : { ok: true }; },
    reopen: async (child: string) => { calls.push(["reopen", child]); return child === "dev-sub9" ? capped : { ok: true }; },
    answer: async (id: string, parent: string, action: string, person: string) => { calls.push(["answer", id, parent, action, person]); return {}; },
    resolvePendingDelete: async (child: string, action: string) => { calls.push(["pending", child, action]); return { ok: true }; },
    proposalsOf: (parent: string) => parent === "dev" ? [{ id: "p1", parent, title: "Idea", brief: "", summary: "", at: 1, state: "pending" }] : [],
    pendingDeletions: () => [],
  };
  const ctx: any = {
    webToken: token, webSessions: sessions,
    getInstanceDir: () => "/unused",
    removeInstance: async (name: string, auth: any) => { calls.push(["remove", name, ...(auth.discardChanges ? [auth.expectedWorktree] : [])]); },
    fleetConfig: { instances: { dev: { working_directory: "/w" },
      "dev-sub1": { working_directory: "/w2", parent: "dev", sub_topic: { title: "T", started_by: "a", started_at: "x", state: "archived", folder: "folder" } },
      "dev-sub2": { working_directory: "/w3", parent: "dev", sub_topic: { title: "T", started_by: "a", started_at: "x", state: "closing", folder: "folder" } } } },
    instanceIpcClients: new Map([["dev", {}], ["dev-sub1", {}], ["dev-sub2", {}]]),
    subTopics: () => ctl, emitSseEvent: () => {}, markStatusDirty: () => {}, getUiStatus: () => ({}),
    logger: { error() {}, info() {}, warn() {}, debug() {} },
  };
  const s = createServer((req, res) => {
    handleWebRequest(req, res, new URL(req.url!, `http://${req.headers.host}`), ctx);
    if (revokeAfterDispatch) sessions.revokeById(admin.sessionId);
  });
  servers.push(s); s.listen(0, "127.0.0.1"); await once(s, "listening");
  const base = `http://127.0.0.1:${(s.address() as any).port}`;
  const as = (sessionId: string) => (path: string, body?: unknown) => fetch(base + path, {
    method: body === undefined ? "GET" : "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { "content-type": "application/json", cookie: `agend_session=${sessionId}`, origin: base, "x-agend-csrf": csrfTokenFor(sessionId) } });
  return { calls, sessions, token, call: as(admin.sessionId), as };
}

describe("sub-topic web routes", () => {
  it("#5733: the reminder card's answer carries its stretch; a stale one is a coded 409; without a stretch it's 400", async () => {
    const r = await rig();
    expect((await r.call("/ui/sub-topics/reminder", { child: "dev-sub1", action: "keep", stretch: "2026-12-11T00:00:00.000Z" })).status).toBe(200);
    expect((await r.call("/ui/sub-topics/reminder", { child: "dev-sub1", action: "archive", stretch: "2026-12-11T00:00:00.000Z" })).status).toBe(200);
    const stale = await r.call("/ui/sub-topics/reminder", { child: "dev-sub1", action: "archive", stretch: "old" });
    expect([stale.status, await stale.json()]).toEqual([409, { error: "This reminder no longer applies.", code: "sub_topic_reminder_stale" }]);
    expect((await r.call("/ui/sub-topics/reminder", { child: "dev-sub1", action: "keep" })).status).toBe(400);
    expect((await r.call("/ui/sub-topics/reminder", { child: "dev-sub1", action: "close", stretch: "x" })).status).toBe(400);
    expect(r.calls.map(c => c.slice(0, 4))).toEqual([
      ["reminder", "dev-sub1", "2026-12-11T00:00:00.000Z", "keep"], ["reminder", "dev-sub1", "2026-12-11T00:00:00.000Z", "archive"], ["reminder", "dev-sub1", "old", "archive"]]);
  });
  it("#5733: Keep open on and off; a closed child is a coded 409; a bad body is 400", async () => {
    const r = await rig();
    expect((await r.call("/ui/sub-topics/keep", { child: "dev-sub1", keep: true })).status).toBe(200);
    expect((await r.call("/ui/sub-topics/keep", { child: "dev-sub1", keep: false })).status).toBe(200);
    const refused = await r.call("/ui/sub-topics/keep", { child: "dev-sub9", keep: true });
    expect([refused.status, await refused.json()]).toEqual([409, { error: "dev-sub9 is archived", code: "sub_topic_not_open" }]);
    expect((await r.call("/ui/sub-topics/keep", { child: "dev-sub1" })).status).toBe(400);
    expect((await r.call("/ui/sub-topics/keep", { child: "dev-sub1", keep: "yes" })).status).toBe(400);
    expect(r.calls).toEqual([["keep", "dev-sub1", true], ["keep", "dev-sub1", false], ["keep", "dev-sub9", true]]);
  });
  it("an admin starts, closes, reopens and answers; the person's name is who started it", async () => {
    const r = await rig();
    const started = await r.call("/ui/sub-topics/start", { parent: "dev", discord: false, title: "Fix", brief: "b", branch_message: "boot1-7" });
    expect([started.status, await started.json()]).toEqual([200, { ok: true, child: "dev-sub1" }]);
    expect(r.calls[0][1]).toMatchObject({ parent: "dev", discord: false, title: "Fix", brief: "b", branchMessage: "boot1-7" });
    expect(typeof r.calls[0][1].startedBy).toBe("string");
    expect((await r.call("/ui/sub-topics/close", { child: "dev-sub1" })).status).toBe(200);
    expect((await r.call("/ui/sub-topics/reopen", { child: "dev-sub1" })).status).toBe(200);
    expect((await r.call("/ui/sub-topics/proposal", { parent: "dev", id: "p1", action: "decline" })).status).toBe(200);
    expect((await r.call("/ui/sub-topics/pending", { child: "dev-sub1", id: "c1", action: "keep" })).status).toBe(200);
    expect(r.calls.map(c => c[0])).toEqual(["start", "close", "reopen", "answer", "pending"]);
    const listed = await r.call("/ui/sub-topics?parent=dev");
    expect(await listed.json()).toEqual({ proposals: [{ id: "p1", title: "Idea", state: "pending" }], pending: [] });
  });

  it("the controller's refusal is a 409 with its words; bad bodies are 400, an unknown parent 404", async () => {
    const r = await rig();
    const full = await r.call("/ui/sub-topics/start", { parent: "dev", title: "full" });
    expect([full.status, await full.json()]).toEqual([409, { error: "dev already has 6 open sub-topics." }]);
    // M-4521: a coded refusal keeps its code, limit and idle child, for the page's words and its Open (start and reopen).
    const coded = { error: "dev already has 6 open sub-topics. Archive one first. The one idle longest is T2.", code: "sub_topic_cap_agent", limit: 6,
      idle: { child: "dev-sub2", title: "T2", parent: "dev" } };
    const capped = await r.call("/ui/sub-topics/start", { parent: "dev", title: "capped" });
    expect([capped.status, await capped.json()]).toEqual([409, coded]);
    const reopen = await r.call("/ui/sub-topics/reopen", { child: "dev-sub9" });
    expect([reopen.status, await reopen.json()]).toEqual([409, coded]);
    expect((await r.call("/ui/sub-topics/start", { parent: "nobody", title: "x" })).status).toBe(404);
    expect((await r.call("/ui/sub-topics/close", {})).status).toBe(400);
    expect((await r.call("/ui/sub-topics/pending", { child: "dev-sub1", id: "c1", action: "burn" })).status).toBe(400);
    expect((await r.call("/ui/sub-topics/pending", { child: "dev-sub1", action: "keep" })).status).toBe(400);   // no card id
    expect((await r.call("/ui/sub-topics/proposal", { parent: "dev", id: "p1", action: "maybe" })).status).toBe(400);
  });

  it("a guest or a read-only session is refused, and nothing is called", async () => {
    const r = await rig();
    const guest = r.sessions.create({ tier: "guest", surface: "local", label: "g", tokenEpoch: tokenEpoch(r.token), owner: { adapterId: "telegram", userId: "7" } });
    const read = r.sessions.create({ tier: "read", surface: "local", label: "r", tokenEpoch: tokenEpoch(r.token) });
    for (const who of [guest, read]) {
      for (const action of ["preview_conversion", "convert"]) {
        expect((await r.as(who.sessionId)("/ui/sub-topics/" + action, { child: "dev-sub1" })).status).toBe(403);
      }
      expect((await r.as(who.sessionId)("/ui/sub-topics/start", { parent: "dev", title: "x" })).status, who.record.tier).toBeGreaterThanOrEqual(403);
      expect((await r.as(who.sessionId)("/ui/sub-topics?parent=dev")).status, who.record.tier).toBeGreaterThanOrEqual(403);
      // #5733: Keep open and the reminder's answers are admin-only too.
      expect((await r.as(who.sessionId)("/ui/sub-topics/keep", { child: "dev-sub1", keep: true })).status, who.record.tier).toBeGreaterThanOrEqual(403);
      expect((await r.as(who.sessionId)("/ui/sub-topics/reminder", { child: "dev-sub1", action: "keep", stretch: "2026-12-11T00:00:00.000Z" })).status, who.record.tier).toBeGreaterThanOrEqual(403);
    }
    expect(r.calls).toEqual([]);
  });

  it("a message to an archived or closing sub-topic is refused (409, with its state)", async () => {
    const r = await rig();
    const archived = await r.call("/ui/send", { instance: "dev-sub1", message: "hi" });
    expect([archived.status, (await archived.json()).code]).toEqual([409, "sub_topic_archived"]);
    const closing = await r.call("/ui/send", { instance: "dev-sub2", message: "hi" });
    expect([closing.status, (await closing.json()).code]).toEqual([409, "sub_topic_closing"]);
    // A resend too (Prism #5126 r1, 7): refused as a send is, before any history or delivery.
    const resend = await r.call("/ui/resend", { instance: "dev-sub1", boot: "a1", id: 1, attempt: 1 });
    expect([resend.status, (await resend.json()).code]).toEqual([409, "sub_topic_archived"]);
  });

  it("the public link lets them through as it lets creating an agent (the handlers' own checks apply)", () => {
    expect(isPublicWebRoute("GET", "/ui/sub-topics")).toBe(true);
    for (const a of ["start", "close", "reopen", "proposal", "pending", "keep", "reminder", "preview_conversion", "convert"]) expect(isPublicWebRoute("POST", `/ui/sub-topics/${a}`), a).toBe(isPublicWebRoute("POST", "/ui/instances"));
    expect(isPublicWebRoute("POST", "/ui/sub-topics/other")).toBe(false);
  });
});

it.each(["worktree-changes", "delete"])("M-4458 requires an admin before looking up a target for %s", async action => {
  const r = await rig();
  const who = r.sessions.create({ tier: "guest", surface: "local", label: "g", tokenEpoch: tokenEpoch(r.token), owner: { adapterId: "telegram", userId: "7" } });
  const path = "/ui/instances/absent/" + action;
  const body = action === "delete" ? { confirm: "delete absent" } : undefined;
  const response = await r.as(who.sessionId)(path, body);
  expect([response.status, await response.json()]).toEqual([403, { error: "admin_required" }]);
  expect((await r.call(path, body)).status).toBe(404);
});

it.each(["worktree-changes", "delete"])("M-4458 checks the same admin after dispatch for %s", async action => {
  const path = "/ui/instances/dev/" + action;
  const body = action === "delete" ? { confirm: "delete dev" } : undefined;
  const revoked = await rig(true);
  expect((await revoked.call(path, body)).status).toBe(403);
  expect(revoked.calls).toEqual([]);
  const live = await rig();
  expect((await live.call(path, body)).status).toBe(200);
  expect(live.calls).toEqual(action === "delete" ? [["remove", "dev"]] : []);
});

it("M-4459 chat deletion binds the preview and cannot opt out by omitting it", async () => {
  const r = await rig(), preview = "b".repeat(64);
  for (const value of [preview, undefined]) {
    const res = await r.call("/ui/instances/dev/delete", { confirm: "delete dev", discard_changes: true, worktree_preview: value });
    expect(res.status).toBe(200);
  }
  expect(r.calls).toEqual([["remove", "dev", preview], ["remove", "dev", ""]]);
});
