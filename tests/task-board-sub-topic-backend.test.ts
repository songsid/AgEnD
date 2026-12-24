/**
 * Native task board <-> sub-topic backend integration:
 *  - Additive idempotent schema migration (`tasks.sub_topic`), binding + auto-assignment + events
 *  - Agent `task` tool sync (`get`, `list`, `mine` surface `sub_topic` and git `branch`)
 *  - TaskBoardWaker protection against waking archived / closing sub-topics
 *  - Admin-only card sub-topic start / close / reopen routes + permission, Windows, depth-1, cap, and cancelled guards
 *  - Bidirectional lifecycle on `/move` (done/cancelled auto-archive with multi-card sharing protection and non-rollback on close error;
 *    send-back/unblock reopen or archived warning)
 *  - Public read-only link hiding for `cross_instance_visibility: hidden` sub-topics and hidden parents
 */
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SchedulerDb } from "../src/scheduler/db.js";
import type { Actor } from "../src/scheduler/task-board.js";
import { boardToolAction } from "../src/task-board-tool.js";
import { TaskBoardWaker } from "../src/task-board-waker.js";
import { WebSessionStore, csrfTokenFor, tokenEpoch } from "../src/web-session.js";
import { handleWebRequest } from "../src/web-api.js";
import { isPublicWebRoute } from "../src/public-web-gateway.js";
import { bindGatewayRequest } from "../src/web-request-context.js";

const dirs: string[] = [];
const servers: Server[] = [];
const dbs: SchedulerDb[] = [];

afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
  for (const db of dbs.splice(0)) {
    try { db.close(); } catch { /* ignore */ }
  }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function openDb(): SchedulerDb {
  const dir = mkdtempSync(join(tmpdir(), "agend-task-subtopic-"));
  dirs.push(dir);
  const db = new SchedulerDb(join(dir, "scheduler.db"));
  dbs.push(db);
  return db;
}

const PERSON: Actor = { kind: "person", name: "operator", key: "op-1" };

describe("TaskBoard sub_topic schema, binding, agent tool sync, and waker protection", () => {
  it("migrates tasks.sub_topic idempotently, binds + auto-assigns cards, and surfaces sub_topic + branch in task tool", () => {
    const db = openDb();
    // Re-running migrate() must remain idempotent.
    db.board.migrate();
    const { cards } = db.board.createCards(PERSON, {
      cards: [{ title: "Ship sub-topic integration", goal: "Wire native lifecycle", assignee: "dev-a" }],
    });
    const card = cards[0]!;
    expect(card.subTopic).toBeNull();
    expect(db.board.view(card).subTopic).toBeUndefined();

    db.board.setSubTopicResolver((name) => name === "dev-a-sub1"
      ? { parent: "dev-a", title: "M-1 Ship sub-topic integration", state: "open", branch: "sub/dev-a/m-1-ship", folder: "worktree" }
      : null);

    const bound = db.board.bindSubTopic(PERSON, card.code, "dev-a-sub1", {
      parent: "dev-a",
      branch: "sub/dev-a/m-1-ship",
    });
    expect(bound.card.subTopic).toBe("dev-a-sub1");
    expect(bound.card.assignee).toBe("dev-a-sub1");
    expect(bound.card.version).toBe(2);

    const view = db.board.view(bound.card);
    expect(view.subTopic).toEqual({
      name: "dev-a-sub1",
      parent: "dev-a",
      title: "M-1 Ship sub-topic integration",
      state: "open",
      branch: "sub/dev-a/m-1-ship",
      folder: "worktree",
    });

    // Agent tool `get` (compact & detail) and `mine` expose sub_topic and branch.
    const compact = JSON.parse(boardToolAction(db, "dev-a-sub1", { action: "get", id: card.code })!);
    expect(compact.task.sub_topic).toBe("dev-a-sub1");
    expect(compact.task.branch).toBe("sub/dev-a/m-1-ship");

    const detailed = boardToolAction(db, "dev-a-sub1", { action: "get", id: card.code, detail: true })!;
    expect(detailed).toContain("sub-topic: dev-a-sub1 (of dev-a, open, branch sub/dev-a/m-1-ship)");

    const mine = boardToolAction(db, "dev-a-sub1", { action: "mine" })!;
    expect(mine).toContain("[branch: sub/dev-a/m-1-ship]");

    // History records updated subTopic and logged start line.
    const detail = db.board.detail(card.code);
    expect(detail.history.some((e) => e.type === "updated" && (e.data.changes as any)?.subTopic?.to === "dev-a-sub1")).toBe(true);
    expect(detail.logs.some((l) => l.text.includes("dev-a-sub1") && l.text.includes("sub/dev-a/m-1-ship"))).toBe(true);
  });

  it("TaskBoardWaker refuses to wake archived or closing sub-topics and settles wakes cleanly", () => {
    const db = openDb();
    const { cards } = db.board.createCards(PERSON, {
      cards: [{ title: "Fix auth edge case", assignee: "dev-a-sub1" }],
    });
    const card = cards[0]!;
    const delivered: Array<{ instance: string; message: string }> = [];
    const settled: Array<{ instance: string; skip?: string; key?: string }> = [];
    let closedState: "archived" | "closing" | null = "archived";

    const pendingTimers: Array<() => void> = [];
    const flushAll = () => { while (pendingTimers.length) pendingTimers.shift()!(); };
    const waker = new TaskBoardWaker({
      deliver: (instance, message) => { delivered.push({ instance, message }); return true; },
      isInstance: () => true,
      subTopicClosed: (name) => (name === "dev-a-sub1" ? closedState : null),
      holds: (w) => w,
      card: (uuid) => db.board.findCard(uuid),
      settled: (ev) => { settled.push({ instance: ev.instance, skip: ev.skip, key: ev.key }); },
      log: () => {},
      gatherMs: 0,
      timers: { set: (fn) => { pendingTimers.push(fn); return pendingTimers.length; }, clear: () => {} },
    });

    // Archived sub-topic: never delivered, settled as sub_topic_closed.
    waker.note([{ instance: "dev-a-sub1", uuid: card.uuid, code: card.code, title: card.title, parent: null, reasons: ["assigned"], by: { assigned: "operator" }, texts: {} }]);
    flushAll();
    expect(delivered).toHaveLength(0);
    expect(settled).toEqual([{ instance: "dev-a-sub1", skip: "sub_topic_closed", key: undefined }]);

    // Closing sub-topic: also never delivered.
    closedState = "closing";
    settled.length = 0;
    waker.note([{ instance: "dev-a-sub1", uuid: card.uuid, code: card.code, title: card.title, parent: null, reasons: ["comment"], by: { comment: "operator" }, texts: { comment: "hello" } }]);
    flushAll();
    expect(delivered).toHaveLength(0);
    expect(settled).toEqual([{ instance: "dev-a-sub1", skip: "sub_topic_closed", key: undefined }]);

    // Reopened sub-topic: wakes normally.
    closedState = null;
    settled.length = 0;
    waker.note([{ instance: "dev-a-sub1", uuid: card.uuid, code: card.code, title: card.title, parent: null, reasons: ["sent_back"], by: { sent_back: "operator" }, texts: { sent_back: "please retry" } }]);
    flushAll();
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.instance).toBe("dev-a-sub1");
  });
});

describe("Web API card sub-topic lifecycle, guardrails, and public-link hiding", () => {
  async function rig(opts: { closeError?: string; startError?: Record<string, unknown>; reopenError?: Record<string, unknown>; hiddenParent?: boolean; hiddenChild?: boolean } = {}) {
    const db = openDb();
    const token = "t".repeat(48);
    const sessions = new WebSessionStore();
    const exposureId = "0123456789abcdef0123456789abcdef";
    const admin = sessions.create({ tier: "admin", surface: "local", label: "admin", tokenEpoch: tokenEpoch(token) });
    const guest = sessions.create({ tier: "guest", surface: "local", label: "g", tokenEpoch: tokenEpoch(token), owner: { adapterId: "telegram", userId: "1" } });
    const read = sessions.create({ tier: "read", surface: "local", label: "r", tokenEpoch: tokenEpoch(token) });
    const pubRead = sessions.create({ tier: "read", surface: "gateway", exposureId, label: "pub", tokenEpoch: tokenEpoch(token) });
    const calls: Array<[string, ...unknown[]]> = [];

    const instances: Record<string, any> = {
      "dev-a": { working_directory: "/w/dev-a", ...(opts.hiddenParent ? { cross_instance_visibility: "hidden" } : {}) },
      "win-dev": { working_directory: "C:\\w", runtime: "windows" },
      "dev-a-existing": {
        working_directory: "/w/dev-a-existing",
        parent: "dev-a",
        ...(opts.hiddenChild ? { cross_instance_visibility: "hidden" } : {}),
        sub_topic: { title: "Existing sub", started_by: "operator", started_at: "2026-12-24T00:00:00.000Z", state: "open", folder: "worktree", branch: "sub/dev-a/existing" },
      },
    };
    let nextN = 1;
    const ctl = {
      start: async (input: any) => {
        calls.push(["start", input]);
        if (opts.startError) return opts.startError;
        const child = `${input.parent}-sub${nextN++}`;
        instances[child] = {
          working_directory: `/w/${child}`,
          parent: input.parent,
          ...(opts.hiddenChild ? { cross_instance_visibility: "hidden" } : {}),
          sub_topic: {
            title: String(input.title),
            started_by: input.startedBy,
            started_at: "2026-12-24T01:00:00.000Z",
            state: "open",
            folder: "worktree",
            branch: `sub/${input.parent}/${child}`,
          },
        };
        return { child };
      },
      close: (child: string) => {
        calls.push(["close", child]);
        if (opts.closeError) return { error: opts.closeError };
        if (instances[child]?.sub_topic) instances[child].sub_topic.state = "closing";
        return { ok: true };
      },
      reopen: async (child: string) => {
        calls.push(["reopen", child]);
        if (opts.reopenError) return opts.reopenError;
        if (instances[child]?.sub_topic) instances[child].sub_topic.state = "open";
        return { ok: true };
      },
    };

    const ctx: any = {
      webToken: token,
      webSessions: sessions,
      scheduler: { db },
      fleetConfig: { instances },
      subTopics: () => ctl,
      emitSseEvent: () => {},
      markStatusDirty: () => {},
      getUiStatus: () => ({}),
      logger: { error() {}, info() {}, warn() {}, debug() {} },
    };

    const pubOrigin = "https://sample.trycloudflare.com";
    const s = createServer((req, res) => {
      const isPub = req.headers["x-test-public-link"] === "1";
      const url = new URL(req.url!, isPub ? pubOrigin : `http://${req.headers.host}`);
      if (isPub) {
        req.headers.host = new URL(pubOrigin).host;
        req.headers.origin = pubOrigin;
        bindGatewayRequest(req, { surface: "gateway", exposureId, expectedOrigin: pubOrigin, isCurrent: () => true });
      }
      handleWebRequest(req, res, url, ctx);
    });
    servers.push(s);
    s.listen(0, "127.0.0.1");
    await once(s, "listening");
    const base = `http://127.0.0.1:${(s.address() as any).port}`;

    const reqAs = (sessionId: string | null, extraHeaders: Record<string, string> = {}) => (path: string, body?: unknown) =>
      fetch(base + path, {
        method: body === undefined ? "GET" : "POST",
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: {
          "content-type": "application/json",
          origin: base,
          ...(sessionId ? { cookie: `agend_session=${sessionId}`, "x-agend-csrf": csrfTokenFor(sessionId) } : {}),
          ...extraHeaders,
        },
      });

    return {
      db,
      instances,
      calls,
      token,
      admin: reqAs(admin.sessionId),
      guest: reqAs(guest.sessionId),
      read: reqAs(read.sessionId),
      publicRead: reqAs(null, {
        "x-test-public-link": "1",
        cookie: `__Host-agend_session=${pubRead.sessionId}`,
        "x-agend-csrf": csrfTokenFor(pubRead.sessionId),
      }),
      cliToken: reqAs(null, { "x-agend-token": token }),
    };
  }

  it("public-web-gateway allows task card sub-topic routes through so admin sessions work while read-only/guest are refused", () => {
    expect(isPublicWebRoute("POST", "/ui/tasks/cards/M-1/sub-topic")).toBe(true);
    expect(isPublicWebRoute("POST", "/ui/tasks/cards/M-1/sub-topic/close")).toBe(true);
    expect(isPublicWebRoute("POST", "/ui/tasks/cards/M-1/sub-topic/reopen")).toBe(true);
  });

  it("starts a sub-topic from a card, binds & assigns it, and enforces admin/Windows/depth-1/cancelled/already-bound/cap guards", async () => {
    const r = await rig();
    const { cards } = r.db.board.createCards(PERSON, {
      cards: [
        { title: "Build native bridge", goal: "Connect tasks to sub-topics", assignee: "dev-a" },
        { title: "Cancelled work" },
      ],
    });
    const m1 = cards[0]!;
    const m2 = cards[1]!;
    r.db.board.moveCard(PERSON, m2.code, "cancelled", { reason: "not needed" });

    // Guest, read-only, and CLI token writes are refused.
    expect((await r.guest(`/ui/tasks/cards/${m1.code}/sub-topic`, { parent: "dev-a" })).status).toBe(403);
    expect((await r.read(`/ui/tasks/cards/${m1.code}/sub-topic`, { parent: "dev-a" })).status).toBe(403);
    expect((await r.cliToken(`/ui/tasks/cards/${m1.code}/sub-topic`, { parent: "dev-a" })).status).toBe(403);

    // Cancelled card refused.
    const cancelRes = await r.admin(`/ui/tasks/cards/${m2.code}/sub-topic`, { parent: "dev-a" });
    expect(cancelRes.status).toBe(409);
    expect((await cancelRes.json()).code).toBe("sub_topic_card_cancelled");

    // Windows parent refused.
    const winRes = await r.admin(`/ui/tasks/cards/${m1.code}/sub-topic`, { parent: "win-dev" });
    expect(winRes.status).toBe(409);
    expect((await winRes.json()).code).toBe("sub_topic_windows");

    // Depth-1 parent (a sub-topic itself) refused.
    const depthRes = await r.admin(`/ui/tasks/cards/${m1.code}/sub-topic`, { parent: "dev-a-existing" });
    expect(depthRes.status).toBe(409);
    expect((await depthRes.json()).code).toBe("sub_topic_depth");

    // Unknown parent 404.
    expect((await r.admin(`/ui/tasks/cards/${m1.code}/sub-topic`, { parent: "ghost" })).status).toBe(404);

    // Happy path: starts sub-topic, carries #M-1 brief, binds sub_topic, auto-assigns card.
    const okRes = await r.admin(`/ui/tasks/cards/${m1.code}/sub-topic`, { parent: "dev-a", discord: false });
    expect(okRes.status).toBe(200);
    const body = await okRes.json();
    expect(body.ok).toBe(true);
    expect(body.child).toBe("dev-a-sub1");
    expect(body.card.assignee).toBe("dev-a-sub1");
    expect(body.card.subTopic).toMatchObject({
      name: "dev-a-sub1",
      parent: "dev-a",
      state: "open",
      branch: "sub/dev-a/dev-a-sub1",
    });
    expect((r.calls[0]![1] as any).brief).toContain(`#${m1.code} Build native bridge`);
    expect((r.calls[0]![1] as any).discord).toBe(false);

    // Already bound active sub-topic refused.
    const dupRes = await r.admin(`/ui/tasks/cards/${m1.code}/sub-topic`, { parent: "dev-a" });
    expect(dupRes.status).toBe(409);
    expect((await dupRes.json()).code).toBe("sub_topic_already_bound");

    // Card-level close and reopen endpoints.
    const closeRes = await r.admin(`/ui/tasks/cards/${m1.code}/sub-topic/close`, {});
    expect(closeRes.status).toBe(200);
    expect((await closeRes.json()).subTopic.state).toBe("closing");

    r.instances["dev-a-sub1"].sub_topic.state = "archived";
    const reopenRes = await r.admin(`/ui/tasks/cards/${m1.code}/sub-topic/reopen`, {});
    expect(reopenRes.status).toBe(200);
    expect((await reopenRes.json()).subTopic.state).toBe("open");
  });

  it("propagates sub-topic cap refusals with code, limit, and idle child", async () => {
    const cap = {
      error: "dev-a already has 6 open sub-topics.",
      code: "sub_topic_cap_agent",
      limit: 6,
      idle: { child: "dev-a-existing", title: "Existing sub", parent: "dev-a" },
    };
    const r = await rig({ startError: cap });
    const { cards } = r.db.board.createCards(PERSON, { cards: [{ title: "Overflow card" }] });
    const res = await r.admin(`/ui/tasks/cards/${cards[0]!.code}/sub-topic`, { parent: "dev-a" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual(cap);
  });

  it("links card done/cancel to sub-topic close with multi-card sharing protection, opt-out, and non-rollback on failure", async () => {
    const r = await rig();
    const { cards } = r.db.board.createCards(PERSON, {
      cards: [
        { title: "Card A", assignee: "dev-a" },
        { title: "Card B", assignee: "dev-a" },
      ],
    });
    const m1 = cards[0]!;
    const m2 = cards[1]!;

    // Start sub-topic on M-1 and also assign M-2 to the same sub-topic (shared!).
    const started = await (await r.admin(`/ui/tasks/cards/${m1.code}/sub-topic`, { parent: "dev-a" })).json();
    const child = started.child as string;
    r.db.board.updateCard(PERSON, m2.code, { assignee: child });

    // Completing M-1 while M-2 is still open MUST NOT close the shared sub-topic.
    r.db.board.moveCard(PERSON, m1.code, "claimed");
    r.db.board.moveCard(PERSON, m1.code, "review", { result: "Ready" });
    const done1 = await r.admin(`/ui/tasks/cards/${m1.code}/move`, { to: "done" });
    expect(done1.status).toBe(200);
    const body1 = await done1.json();
    expect(body1.card.status).toBe("done");
    expect(body1.subTopicAction).toEqual({ child, outcome: "kept_shared", otherCards: [m2.code] });
    expect(body1.notes.some((n: any) => n.key === "sub_topic_kept_shared")).toBe(true);
    expect(r.calls.filter((c) => c[0] === "close")).toHaveLength(0);

    // Now bind M-2 as well and test closeSubTopic: false opt-out first, then default auto-close on a third card.
    r.db.board.bindSubTopic(PERSON, m2.code, child, { assign: false });
    r.db.board.moveCard(PERSON, m2.code, "claimed");
    r.db.board.moveCard(PERSON, m2.code, "review", { result: "Done B" });
    const optOut = await r.admin(`/ui/tasks/cards/${m2.code}/move`, { to: "done", closeSubTopic: false });
    expect(optOut.status).toBe(200);
    expect(r.calls.filter((c) => c[0] === "close")).toHaveLength(0);

    // Reopen M-2 and complete with default closeSubTopic (no other open cards remain) -> closes sub-topic!
    r.db.board.moveCard(PERSON, m2.code, "claimed");
    r.db.board.moveCard(PERSON, m2.code, "review", { result: "Done B2" });
    const autoClose = await r.admin(`/ui/tasks/cards/${m2.code}/move`, { to: "done" });
    expect(autoClose.status).toBe(200);
    const autoBody = await autoClose.json();
    expect(autoBody.card.status).toBe("done");
    expect(autoBody.subTopicAction).toEqual({ child, outcome: "closing" });
    expect(autoBody.notes.some((n: any) => n.key === "sub_topic_closing")).toBe(true);
    expect(r.calls.filter((c) => c[0] === "close")).toHaveLength(1);
  });

  it("does not roll back card completion when sub-topic close fails, and handles archived sub-topic on send-back", async () => {
    const r = await rig({ closeError: "sub-topic busy" });
    const { cards } = r.db.board.createCards(PERSON, { cards: [{ title: "Resilient completion" }] });
    const m1 = cards[0]!;
    const started = await (await r.admin(`/ui/tasks/cards/${m1.code}/sub-topic`, { parent: "dev-a" })).json();
    const child = started.child as string;

    r.db.board.moveCard(PERSON, m1.code, "claimed");
    r.db.board.moveCard(PERSON, m1.code, "review", { result: "Done" });

    // Close fails, yet card commits as done with warning note.
    const doneRes = await r.admin(`/ui/tasks/cards/${m1.code}/move`, { to: "done" });
    expect(doneRes.status).toBe(200);
    const doneBody = await doneRes.json();
    expect(doneBody.card.status).toBe("done");
    expect(doneBody.subTopicAction).toEqual({ child, outcome: "error", error: "sub-topic busy" });
    expect(doneBody.notes.some((n: any) => n.key === "sub_topic_close_failed")).toBe(true);

    // Put card back in review and archive sub-topic -> send-back without reopen warns; with reopenSubTopic reopens!
    r.db.board.moveCard(PERSON, m1.code, "claimed");
    r.db.board.moveCard(PERSON, m1.code, "review", { result: "Second try" });
    r.instances[child].sub_topic.state = "archived";

    const warnBack = await r.admin(`/ui/tasks/cards/${m1.code}/move`, { to: "claimed", reason: "Need polish" });
    expect(warnBack.status).toBe(200);
    const warnBody = await warnBack.json();
    expect(warnBody.subTopicAction).toEqual({ child, outcome: "archived_not_woken" });
    expect(warnBody.notes.some((n: any) => n.key === "sub_topic_archived_notice")).toBe(true);
    expect(r.instances[child].sub_topic.state).toBe("archived");

    r.db.board.moveCard(PERSON, m1.code, "review", { result: "Third try" });
    const reopenBack = await r.admin(`/ui/tasks/cards/${m1.code}/move`, { to: "claimed", reason: "Reopen & fix", reopenSubTopic: true });
    expect(reopenBack.status).toBe(200);
    const reopenBody = await reopenBack.json();
    expect(reopenBody.subTopicAction).toEqual({ child, outcome: "reopened" });
    expect(r.instances[child].sub_topic.state).toBe("open");
  });

  it("completely hides sub-topic metadata, branch, and logs over a public read-only link when sub-topic or parent is hidden", async () => {
    const r = await rig({ hiddenParent: true });
    const { cards } = r.db.board.createCards(PERSON, { cards: [{ title: "Publicly visible card", assignee: "win-dev" }] });
    const m1 = cards[0]!;
    // Bind card to a sub-topic whose parent is hidden, while keeping assignee visible (`win-dev`).
    r.db.board.bindSubTopic(PERSON, m1.code, "dev-a-existing", { assign: false, parent: "dev-a", branch: "sub/dev-a/existing" });

    // Admin sees full subTopic info.
    const adminDetail = await (await r.admin(`/ui/tasks/cards/${m1.code}`)).json();
    expect(adminDetail.card.subTopic).toMatchObject({ name: "dev-a-existing", parent: "dev-a", branch: "sub/dev-a/existing" });

    // Public read-only link MUST NOT leak sub-topic name, parent, or branch in board or card detail!
    const pubBoard = await (await r.publicRead("/ui/tasks/board")).json();
    const pubCard = pubBoard.cards.find((c: any) => c.id === m1.code);
    expect(pubCard).toBeTruthy();
    expect(pubCard.subTopic).toBeUndefined();
    expect(JSON.stringify(pubCard)).not.toContain("dev-a-existing");
    expect(JSON.stringify(pubCard)).not.toContain("sub/dev-a/existing");

    const pubDetail = await (await r.publicRead(`/ui/tasks/cards/${m1.code}`)).json();
    expect(pubDetail.card.subTopic).toBeUndefined();
    expect(JSON.stringify(pubDetail)).not.toContain("dev-a-existing");
    expect(JSON.stringify(pubDetail)).not.toContain("sub/dev-a/existing");
  });

  it("invalidates GET /ui/tasks/work cache when sub-topic state or folder changes without a board revision change", async () => {
    const r = await rig();
    const { cards } = r.db.board.createCards(PERSON, { cards: [{ title: "Work cache card", assignee: "dev-a" }] });
    const m1 = cards[0]!;
    const started = await (await r.admin(`/ui/tasks/cards/${m1.code}/sub-topic`, { parent: "dev-a" })).json();
    const child = started.child as string;

    const first = await (await r.admin(`/ui/tasks/work?instance=${encodeURIComponent(child)}`)).json();
    expect(first.instances[0].ready[0].subTopic).toMatchObject({ name: child, state: "open", folder: "worktree" });

    // Mutate sub-topic state and folder directly in fleetConfig (no board write -> board.revision() unchanged).
    r.instances[child].sub_topic.state = "archived";
    r.instances[child].sub_topic.folder = "folder";

    const second = await (await r.admin(`/ui/tasks/work?instance=${encodeURIComponent(child)}`)).json();
    expect(second.instances[0].ready[0].subTopic).toMatchObject({ name: child, state: "archived", folder: "folder" });
  });

  it("strips historical hidden sub-topic tokens after rebinding and redacts hidden card codes from kept_shared logs/history over public links", async () => {
    const r = await rig({ hiddenParent: true });
    // Add a visible second parent + visible sub-topic so we can rebind and share across visible & hidden cards.
    r.instances["dev-vis"] = { backend: "claude-code", working_directory: "/tmp/dev-vis" };
    r.instances["dev-vis-sub"] = {
      backend: "claude-code",
      working_directory: "/tmp/dev-vis-sub",
      parent: "dev-vis",
      sub_topic: {
        title: "Visible sub",
        started_by: "person",
        started_at: "2026-01-01T00:00:00Z",
        state: "open",
        folder: "worktree",
        branch: "sub/dev-vis/visible",
      },
    };

    const { cards } = r.db.board.createCards(PERSON, {
      cards: [
        { title: "Visible primary card", assignee: "dev-vis" },
        { title: "Hidden shared sibling", assignee: "dev-a" }, // dev-a is hidden
        { title: "Visible shared sibling", assignee: "dev-vis" },
      ],
    });
    const mVis = cards[0]!;
    const mHid = cards[1]!;
    const mVis2 = cards[2]!;

    // 1. Bind mVis to hidden sub-topic first (leaves historical log & event mentioning dev-a-existing / sub/dev-a/existing),
    // then rebind mVis to visible sub-topic dev-vis-sub!
    r.db.board.bindSubTopic(PERSON, mVis.code, "dev-a-existing", { assign: false, parent: "dev-a", branch: "sub/dev-a/existing" });
    r.db.board.bindSubTopic(PERSON, mVis.code, "dev-vis-sub", { assign: true, parent: "dev-vis", branch: "sub/dev-vis/visible" });

    // 2. Also bind both mHid (hidden assignee/creator? mHid has assignee=dev-a which is hidden!) and mVis2 to dev-vis-sub
    // (keep mHid assignee as dev-a so hidden(mHid) stays true, bind via sub_topic with assign: false!).
    r.db.board.bindSubTopic(PERSON, mHid.code, "dev-vis-sub", { assign: false });
    r.db.board.bindSubTopic(PERSON, mVis2.code, "dev-vis-sub", { assign: false });

    // Complete mVis -> triggers kept_shared listing BOTH mHid and mVis2.
    r.db.board.moveCard(PERSON, mVis.code, "claimed");
    r.db.board.moveCard(PERSON, mVis.code, "review", { result: "Done" });
    const doneRes = await r.admin(`/ui/tasks/cards/${mVis.code}/move`, { to: "done" });
    expect(doneRes.status).toBe(200);
    const doneBody = await doneRes.json();
    expect(doneBody.subTopicAction).toEqual({
      child: "dev-vis-sub",
      outcome: "kept_shared",
      otherCards: expect.arrayContaining([mHid.code, mVis2.code]),
    });

    // Admin detail sees structured otherCards including mHid.code.
    const adminDetail = await (await r.admin(`/ui/tasks/cards/${mVis.code}`)).json();
    const adminSharedEvent = adminDetail.history.find((e: any) => e.type === "logged" && Array.isArray(e.data?.otherCards));
    expect(adminSharedEvent?.data.otherCards).toEqual(expect.arrayContaining([mHid.code, mVis2.code]));

    // Public read-only link MUST NOT leak either the old hidden sub-topic OR the hidden card code mHid.code!
    const pubDetail = await (await r.publicRead(`/ui/tasks/cards/${mVis.code}`)).json();
    expect(pubDetail.card.subTopic).toMatchObject({ name: "dev-vis-sub", parent: "dev-vis" });
    const pubSerialized = JSON.stringify(pubDetail);
    expect(pubSerialized).not.toContain("dev-a-existing");
    expect(pubSerialized).not.toContain("sub/dev-a/existing");
    expect(pubSerialized).not.toContain(mHid.code);
    // Visible sibling card code is still preserved in kept_shared log & structured event.
    const pubSharedLog = pubDetail.logs.find((l: any) => l.text.includes("kept sub-topic dev-vis-sub open"));
    expect(pubSharedLog?.text).toContain(mVis2.code);
    const pubSharedEvent = pubDetail.history.find((e: any) => e.type === "logged" && Array.isArray(e.data?.otherCards));
    expect(pubSharedEvent?.data.otherCards).toEqual([mVis2.code]);
  });

  it("validates move preconditions and active assignee before reopening an archived sub-topic, and logs parent name on manual close", async () => {
    const r = await rig();
    const { cards } = r.db.board.createCards(PERSON, { cards: [{ title: "Precondition guard card", assignee: "dev-a" }] });
    const m1 = cards[0]!;
    const started = await (await r.admin(`/ui/tasks/cards/${m1.code}/sub-topic`, { parent: "dev-a" })).json();
    const child = started.child as string;

    // Manual close logs the actual parent Agent name (consistent with /move).
    const manualClose = await r.admin(`/ui/tasks/cards/${m1.code}/sub-topic/close`, {});
    expect(manualClose.status).toBe(200);
    const afterCloseDetail = await (await r.admin(`/ui/tasks/cards/${m1.code}`)).json();
    expect(afterCloseDetail.logs.some((l: any) => l.text === `archiving sub-topic ${child} and reporting conclusion to dev-a`)).toBe(true);

    // Move card to review and mark sub-topic archived.
    r.db.board.moveCard(PERSON, m1.code, "claimed");
    r.db.board.moveCard(PERSON, m1.code, "review", { result: "Ready" });
    r.instances[child].sub_topic.state = "archived";

    // 1. Missing required reason on review -> claimed MUST reject (400) BEFORE calling ctl.reopen!
    const badSendBack = await r.admin(`/ui/tasks/cards/${m1.code}/move`, { to: "claimed", reopenSubTopic: true });
    expect(badSendBack.status).toBe(400);
    expect(r.calls.filter((c) => c[0] === "reopen")).toHaveLength(0);
    expect(r.instances[child].sub_topic.state).toBe("archived");

    // 2. Invalid same-status move on open -> open (or claimed -> claimed) MUST NOT reopen!
    r.db.board.moveCard(PERSON, m1.code, "claimed", { reason: "Take back" });
    const sameMove = await r.admin(`/ui/tasks/cards/${m1.code}/move`, { to: "claimed", reopenSubTopic: true });
    expect(sameMove.status).toBe(400);
    expect(r.calls.filter((c) => c[0] === "reopen")).toHaveLength(0);
    expect(r.instances[child].sub_topic.state).toBe("archived");

    // 3. Reassign card away from the archived sub-topic -> send-back MUST NOT reopen old sub-topic or emit archived_not_woken!
    r.db.board.moveCard(PERSON, m1.code, "review", { result: "Ready again" });
    r.db.board.updateCard(PERSON, m1.code, { assignee: "dev-a" });
    const reassignedBack = await r.admin(`/ui/tasks/cards/${m1.code}/move`, { to: "claimed", reason: "Reassigned fix", reopenSubTopic: true });
    expect(reassignedBack.status).toBe(200);
    const reassignedBody = await reassignedBack.json();
    expect(reassignedBody.subTopicAction).toBeUndefined();
    expect(r.calls.filter((c) => c[0] === "reopen")).toHaveLength(0);
    expect(r.instances[child].sub_topic.state).toBe("archived");
  });
});
