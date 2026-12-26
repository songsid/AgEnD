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
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SchedulerDb } from "../src/scheduler/db.js";
import type { Actor } from "../src/scheduler/task-board.js";
import { boardToolAction } from "../src/task-board-tool.js";
import { TaskBoardWaker } from "../src/task-board-waker.js";
import { SubTopicController, type SubTopicHost } from "../src/sub-topic-controller.js";
import { subTopicKeyOf } from "../src/sub-topic.js";
import { taskBoardOffIn } from "../src/dashboard-permissions.js";
import type { InstanceConfig } from "../src/types.js";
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

  it("M-5640 (#5978): holds and clears stale sub-topic assignment when a sub-topic is gone or its name is reused", () => {
    const db = openDb();
    let liveKey: string | null = "k-gen1";
    let liveTitle = "Old sub1";
    db.board.setSubTopicResolver((name) => name === "dev-a-sub1" && liveKey
      ? { parent: "dev-a", title: liveTitle, state: "open", key: liveKey, branch: `sub/dev-a/${liveKey}`, folder: "worktree" }
      : null);

    const { cards } = db.board.createCards(PERSON, {
      cards: [
        { title: "Old card on gen1", assignee: "dev-a" },
        { title: "New card on gen2", assignee: "dev-a" },
      ],
    });
    const [mOld, mNew] = cards as [typeof cards[0], typeof cards[0]];
    db.board.bindSubTopic(PERSON, mOld.code, "dev-a-sub1", { parent: "dev-a", branch: "sub/dev-a/k-gen1", key: "k-gen1" });
    const subActor: Actor = { kind: "instance", name: "dev-a-sub1" };
    db.board.moveCard(subActor, mOld.code, "claimed");
    expect(db.board.inProgress("dev-a-sub1").map((c) => c.code)).toEqual([mOld.code]);

    // Reuse the exact same sub-topic name with a new immutable key.
    liveKey = "k-gen2";
    liveTitle = "New sub1";
    db.board.bindSubTopic(PERSON, mNew.code, "dev-a-sub1", { parent: "dev-a", branch: "sub/dev-a/k-gen2", key: "k-gen2" });

    // Reused sub-topic must NOT see mOld as its own in myWork / workOf / task mine / listCards({ assignee }) / inProgress.
    const work = db.board.myWork("dev-a-sub1");
    expect([...work.doing, ...work.ready, ...work.blocked, ...work.review].map((c) => c.code)).toEqual([mNew.code]);
    const batchWork = db.board.workOf(["dev-a-sub1"]).get("dev-a-sub1")!;
    expect([...batchWork.doing, ...batchWork.ready, ...batchWork.blocked, ...batchWork.review].map((c) => c.code)).toEqual([mNew.code]);
    const mineText = boardToolAction(db, "dev-a-sub1", { action: "mine" })!;
    expect(mineText).toContain(mNew.code);
    expect(mineText).not.toContain(mOld.code);

    const listed = db.board.listCards({ assignee: "dev-a-sub1" });
    expect(listed.cards.map((c) => c.code)).toEqual([mNew.code]);
    expect(listed.total).toBe(1);

    // Old claimed card must not consume the reused sub-topic's card limit: gen2 can claim mNew.
    expect(db.board.inProgress("dev-a-sub1")).toEqual([]);
    expect(() => db.board.moveCard(subActor, mNew.code, "claimed")).not.toThrow();

    // Reused sub-topic must NOT be allowed to edit, block, move, or reassign mOld.
    expect(() => db.board.updateCard(subActor, mOld.code, { state: "hijacked" })).toThrow(/cannot|belongs/i);
    expect(() => db.board.moveCard(subActor, mOld.code, "blocked", { reason: "hijack" })).toThrow(/belongs|cannot/i);
    expect(() => db.board.moveCard(subActor, mOld.code, "review", { result: "hijack" })).toThrow(/belongs|cannot/i);

    // Live CardView holds the gone assignment so UI swimlanes don't group mOld under the reused sub-topic.
    const oldView = db.board.view(db.board.getCard(mOld.code));
    expect(oldView.subTopic).toMatchObject({ name: "dev-a-sub1", state: "gone", key: "k-gen1" });
    expect(oldView.assignee).toBeNull();

    // wakeHolds refuses waking the reused sub-topic for the gone card.
    expect(db.board.wakeHolds({
      instance: "dev-a-sub1",
      uuid: mOld.uuid,
      code: mOld.code,
      title: mOld.title,
      parent: null,
      reasons: ["ready", "start", "comment"],
      by: { comment: "operator" },
      texts: { comment: "hi" },
    })).toBeNull();

    // When mNew is finished, liveAssignees no longer lists dev-a-sub1 just because of gone mOld.
    db.board.moveCard(PERSON, mNew.code, "done", { result: "finished gen2" });
    expect(db.board.liveAssignees()).not.toContain("dev-a-sub1");
    // Finished mNew retains historical assignee in its view even if gen2 is later removed.
    liveKey = null;
    expect(db.board.view(db.board.getCard(mNew.code)).assignee).toBe("dev-a-sub1");
    liveKey = "k-gen2";

    // Explicit deletion cleanup clears persisted assignee on mOld (k-gen1) without touching mNew (k-gen2).
    const cleared = db.board.releaseSubTopic("dev-a-sub1", "k-gen1");
    expect(cleared).toBe(1);
    expect(db.board.getCard(mOld.code).assignee).toBeNull();
    expect(db.board.getCard(mNew.code).assignee).toBe("dev-a-sub1");
  });
});

describe("Web API card sub-topic lifecycle, guardrails, and public-link hiding", () => {
  async function rig(opts: {
    closeError?: string;
    startError?: Record<string, unknown>;
    reopenError?: Record<string, unknown>;
    hiddenParent?: boolean;
    hiddenChild?: boolean;
    defaults?: Record<string, unknown>;
    parentDashboard?: Record<string, unknown>;
    onStart?: (input: any) => Promise<void> | void;
    onReopen?: (child: string) => Promise<void> | void;
  } = {}) {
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
      "dev-a": {
        working_directory: "/w/dev-a",
        ...(opts.hiddenParent ? { cross_instance_visibility: "hidden" } : {}),
        ...(opts.parentDashboard ? { dashboard: opts.parentDashboard } : {}),
      },
      "win-dev": { working_directory: "C:\\w", runtime: "windows" },
      "dev-a-existing": {
        working_directory: "/w/dev-a-existing",
        parent: "dev-a",
        ...(opts.hiddenChild ? { cross_instance_visibility: "hidden" } : {}),
        sub_topic: { title: "Existing sub", started_by: "operator", started_at: "2026-12-24T00:00:00.000Z", key: "k-existing", state: "open", folder: "worktree", branch: "sub/dev-a/existing" },
      },
    };
    const fleetConfig: any = { ...(opts.defaults ? { defaults: opts.defaults } : {}), instances };
    db.board.setBoardOff((name) => taskBoardOffIn(fleetConfig, name));
    let nextN = 1;
    let keySeq = 1;
    const ctl = {
      start: async (input: any) => {
        calls.push(["start", input]);
        if (opts.onStart) await opts.onStart(input);
        if (opts.startError) return opts.startError;
        const child = `${input.parent}-sub${nextN++}`;
        instances[child] = {
          working_directory: `/w/${child}`,
          parent: input.parent,
          ...(opts.hiddenChild ? { cross_instance_visibility: "hidden" } : {}),
          sub_topic: {
            title: String(input.title),
            started_by: input.startedBy,
            started_at: `2026-12-24T01:00:0${keySeq}.000Z`,
            key: `k-gen-${keySeq++}`,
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
        if (opts.onReopen) await opts.onReopen(child);
        if (opts.reopenError) return opts.reopenError;
        if (instances[child]?.sub_topic) instances[child].sub_topic.state = "open";
        return { ok: true };
      },
    };

    const ctx: any = {
      webToken: token,
      webSessions: sessions,
      scheduler: { db },
      fleetConfig,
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
      sessions,
      adminSessionId: admin.sessionId,
      instances,
      fleetConfig,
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
    expect((r.calls[0]![1] as any).startFrom).toBe("main");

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

    // Completing M-1 while M-2 is still open with explicit closeSubTopic: true MUST NOT close the shared sub-topic.
    r.db.board.moveCard(PERSON, m1.code, "claimed");
    r.db.board.moveCard(PERSON, m1.code, "review", { result: "Ready" });
    const done1 = await r.admin(`/ui/tasks/cards/${m1.code}/move`, { to: "done", closeSubTopic: true });
    expect(done1.status).toBe(200);
    const body1 = await done1.json();
    expect(body1.card.status).toBe("done");
    expect(body1.subTopicAction).toEqual({ child, outcome: "kept_shared", otherCards: [m2.code] });
    expect(body1.notes.some((n: any) => n.key === "sub_topic_kept_shared")).toBe(true);
    expect(r.calls.filter((c) => c[0] === "close")).toHaveLength(0);

    // Omitting closeSubTopic on done or cancel MUST NOT archive the sub-topic by default!
    const childKey = subTopicKeyOf(r.instances[child].sub_topic);
    r.db.board.bindSubTopic(PERSON, m2.code, child, { assign: false, key: childKey });
    r.db.board.moveCard(PERSON, m2.code, "claimed");
    r.db.board.moveCard(PERSON, m2.code, "review", { result: "Done B" });
    const omittedClose = await r.admin(`/ui/tasks/cards/${m2.code}/move`, { to: "done" });
    expect(omittedClose.status).toBe(200);
    const omittedBody = await omittedClose.json();
    expect(omittedBody.subTopicAction).toBeUndefined();
    expect(r.calls.filter((c) => c[0] === "close")).toHaveLength(0);

    // Explicit closeSubTopic: false also does not archive.
    r.db.board.moveCard(PERSON, m2.code, "claimed");
    r.db.board.moveCard(PERSON, m2.code, "review", { result: "Done B1" });
    const optOut = await r.admin(`/ui/tasks/cards/${m2.code}/move`, { to: "done", closeSubTopic: false });
    expect(optOut.status).toBe(200);
    expect(r.calls.filter((c) => c[0] === "close")).toHaveLength(0);

    // Reopen M-2 and complete with explicit closeSubTopic: true (no other open cards remain) -> closes sub-topic!
    r.db.board.moveCard(PERSON, m2.code, "claimed");
    r.db.board.moveCard(PERSON, m2.code, "review", { result: "Done B2" });
    const autoClose = await r.admin(`/ui/tasks/cards/${m2.code}/move`, { to: "done", closeSubTopic: true });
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
    const doneRes = await r.admin(`/ui/tasks/cards/${m1.code}/move`, { to: "done", closeSubTopic: true });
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

    // Complete mVis with explicit closeSubTopic: true -> triggers kept_shared listing BOTH mHid and mVis2.
    r.db.board.moveCard(PERSON, mVis.code, "claimed");
    r.db.board.moveCard(PERSON, mVis.code, "review", { result: "Done" });
    const doneRes = await r.admin(`/ui/tasks/cards/${mVis.code}/move`, { to: "done", closeSubTopic: true });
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

  it("pins card sub-topic links by immutable key so reusing <parent>-sub<n> marks old cards gone and never shares, closes, reopens, or wakes them", async () => {
    const r = await rig();
    const { cards } = r.db.board.createCards(PERSON, {
      cards: [
        { title: "Old card on first sub1", assignee: "dev-a" },
        { title: "New card on reused sub1", assignee: "dev-a" },
      ],
    });
    const mOld = cards[0]!;
    const mNew = cards[1]!;

    // Start dev-a-sub1 (gen 1) on mOld.
    const s1 = await (await r.admin(`/ui/tasks/cards/${mOld.code}/sub-topic`, { parent: "dev-a" })).json();
    expect(s1.child).toBe("dev-a-sub1");
    const oldKey = s1.card.subTopic.key as string;
    expect(oldKey).toBeTruthy();

    // Simulate deleting dev-a-sub1 and reusing the exact same name `dev-a-sub1` with a new key for mNew!
    delete r.instances["dev-a-sub1"];
    r.instances["dev-a-sub1"] = {
      working_directory: "/w/dev-a-sub1-reused",
      parent: "dev-a",
      sub_topic: {
        title: "Brand new sub1",
        started_by: "operator",
        started_at: "2026-12-25T10:00:00.000Z",
        key: "k-reused-gen2",
        state: "open",
        folder: "worktree",
        branch: "sub/dev-a/brand-new",
      },
    };
    r.db.board.bindSubTopic(PERSON, mNew.code, "dev-a-sub1", { assign: true, parent: "dev-a", branch: "sub/dev-a/brand-new", key: "k-reused-gen2" });

    // 1. Old card MUST show state: "gone", hold its stale assignee, and NEVER show the new sub-topic's title/branch or count mNew in otherOpenCards.
    const oldDetail = await (await r.admin(`/ui/tasks/cards/${mOld.code}`)).json();
    expect(oldDetail.card.subTopic).toMatchObject({ name: "dev-a-sub1", parent: null, state: "gone" });
    expect(oldDetail.card.assignee).toBeNull();
    expect(oldDetail.card.subTopic.branch).toBeUndefined();
    expect(oldDetail.card.subTopic.otherOpenCards).toBeUndefined();

    // 2. New card MUST NOT count old mOld as sharing dev-a-sub1 (even though mOld is still open and assigned to dev-a-sub1!).
    const newDetail = await (await r.admin(`/ui/tasks/cards/${mNew.code}`)).json();
    expect(newDetail.card.subTopic).toMatchObject({ name: "dev-a-sub1", title: "Brand new sub1", state: "open", key: "k-reused-gen2" });
    expect(newDetail.card.subTopic.otherOpenCards).toBeUndefined();

    // 3. Old card close & reopen endpoints MUST refuse with 409 sub_topic_gone and NEVER touch the reused sub-topic.
    const oldClose = await r.admin(`/ui/tasks/cards/${mOld.code}/sub-topic/close`, {});
    expect(oldClose.status).toBe(409);
    expect((await oldClose.json()).code).toBe("sub_topic_gone");
    const oldReopen = await r.admin(`/ui/tasks/cards/${mOld.code}/sub-topic/reopen`, {});
    expect(oldReopen.status).toBe(409);
    expect((await oldReopen.json()).code).toBe("sub_topic_gone");
    expect(r.calls.filter((c) => c[0] === "close" || c[0] === "reopen")).toHaveLength(0);

    // 4. Old card /move done with closeSubTopic: true MUST NOT close the reused sub-topic.
    r.db.board.moveCard(PERSON, mOld.code, "claimed");
    r.db.board.moveCard(PERSON, mOld.code, "review", { result: "Done old" });
    const oldDone = await r.admin(`/ui/tasks/cards/${mOld.code}/move`, { to: "done", closeSubTopic: true });
    expect(oldDone.status).toBe(200);
    expect((await oldDone.json()).subTopicAction).toEqual({ child: "dev-a-sub1", outcome: "unavailable" });
    expect(r.calls.filter((c) => c[0] === "close")).toHaveLength(0);

    // 5. Reopen mOld to open so it's live again, then verify completing mNew DOES close the reused sub-topic (mOld doesn't block it!).
    r.db.board.moveCard(PERSON, mOld.code, "open");
    r.db.board.moveCard(PERSON, mNew.code, "claimed");
    r.db.board.moveCard(PERSON, mNew.code, "review", { result: "Done new" });
    const newDone = await r.admin(`/ui/tasks/cards/${mNew.code}/move`, { to: "done", closeSubTopic: true });
    expect(newDone.status).toBe(200);
    expect((await newDone.json()).subTopicAction).toEqual({ child: "dev-a-sub1", outcome: "closing" });
    expect(r.calls.filter((c) => c[0] === "close")).toHaveLength(1);

    // 6. TaskBoardWaker MUST skip waking reused dev-a-sub1 (gen 2) for old card mOld (gen 1 key).
    const delivered: string[] = [];
    const settled: Array<{ skip?: string }> = [];
    const timers: Array<() => void> = [];
    const waker = new TaskBoardWaker({
      deliver: (inst) => { delivered.push(inst); return true; },
      isInstance: () => true,
      subTopicKey: (name) => subTopicKeyOf(r.instances[name]?.sub_topic),
      holds: (w) => w,
      card: (uuid) => r.db.board.findCard(uuid),
      settled: (ev) => { settled.push({ skip: ev.skip }); },
      log: () => {},
      gatherMs: 0,
      timers: { set: (fn) => { timers.push(fn); return timers.length; }, clear: () => {} },
    });
    waker.note([{ instance: "dev-a-sub1", uuid: mOld.uuid, code: mOld.code, title: mOld.title, parent: null, reasons: ["comment"], by: { comment: "operator" }, texts: { comment: "ping" } }]);
    while (timers.length) timers.shift()!();
    expect(delivered).toHaveLength(0);
    expect(settled).toEqual([{ skip: "sub_topic_closed" }]);
  });

  it("refuses starting a card sub-topic with 403 BEFORE ctl.start() when defaults.dashboard.task_board is false or parent board is off", async () => {
    // defaults.dashboard.task_board: false, even though parent overrides task_board: true -> child would inherit false!
    const rDefaultsOff = await rig({
      defaults: { dashboard: { task_board: false } },
      parentDashboard: { task_board: true },
    });
    const m1 = rDefaultsOff.db.board.createCards(PERSON, { cards: [{ title: "Default board off" }] }).cards[0]!;
    const res1 = await rDefaultsOff.admin(`/ui/tasks/cards/${m1.code}/sub-topic`, { parent: "dev-a" });
    expect(res1.status).toBe(403);
    expect((await res1.json()).key).toBe("assignee_board_off");
    expect(rDefaultsOff.calls.filter((c) => c[0] === "start")).toHaveLength(0);

    // Parent explicitly has task_board: false.
    const rParentOff = await rig({ parentDashboard: { task_board: false } });
    const m2 = rParentOff.db.board.createCards(PERSON, { cards: [{ title: "Parent board off" }] }).cards[0]!;
    const res2 = await rParentOff.admin(`/ui/tasks/cards/${m2.code}/sub-topic`, { parent: "dev-a" });
    expect(res2.status).toBe(403);
    expect((await res2.json()).key).toBe("assignee_board_off");
    expect(rParentOff.calls.filter((c) => c[0] === "start")).toHaveLength(0);
  });

  it("serializes concurrent start clicks per card and tears down the child if the card is cancelled mid-start", async () => {
    // 1. Concurrent clicks on the same card: only ONE ctl.start() runs; second gets 409 sub_topic_already_bound.
    let releaseStart!: () => void;
    const startGate = new Promise<void>((res) => { releaseStart = res; });
    const r = await rig({ onStart: () => startGate });
    const m1 = r.db.board.createCards(PERSON, { cards: [{ title: "Race card" }] }).cards[0]!;

    const p1 = r.admin(`/ui/tasks/cards/${m1.code}/sub-topic`, { parent: "dev-a" });
    const p2 = r.admin(`/ui/tasks/cards/${m1.code}/sub-topic`, { parent: "dev-a" });
    await new Promise((res) => setTimeout(res, 25));
    expect(r.calls.filter((c) => c[0] === "start")).toHaveLength(1);
    releaseStart();
    const [res1, res2] = await Promise.all([p1, p2]);
    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
    const bodies = await Promise.all([res1.json(), res2.json()]);
    expect(bodies.some((b) => b.ok === true && b.child === "dev-a-sub1")).toBe(true);
    expect(bodies.some((b) => b.code === "sub_topic_already_bound")).toBe(true);
    expect(r.calls.filter((c) => c[0] === "start")).toHaveLength(1);

    // 2. Card cancelled while ctl.start() is awaiting -> aborts bind, tears down orphan via ctl.close(), returns 409.
    let releaseCancelGate!: () => void;
    const cancelGate = new Promise<void>((res) => { releaseCancelGate = res; });
    const r2 = await rig({ onStart: () => cancelGate });
    const m2 = r2.db.board.createCards(PERSON, { cards: [{ title: "Cancel mid-start" }] }).cards[0]!;
    const pStart = r2.admin(`/ui/tasks/cards/${m2.code}/sub-topic`, { parent: "dev-a" });
    await new Promise((res) => setTimeout(res, 25));
    r2.db.board.moveCard(PERSON, m2.code, "cancelled", { reason: "No longer needed" });
    releaseCancelGate();
    const cancelMidRes = await pStart;
    expect(cancelMidRes.status).toBe(409);
    expect((await cancelMidRes.json()).code).toBe("sub_topic_card_cancelled");
    expect(r2.db.board.getCard(m2.code).subTopic).toBeNull();
    expect(r2.calls.filter((c) => c[0] === "close")).toEqual([["close", "dev-a-sub1"]]);
  });

  it("re-checks admin admission and card state after await ctl.reopen() in /move before calling board.moveCard()", async () => {
    // Case A: Admin session is revoked while ctl.reopen() is awaiting -> 403, card NOT moved!
    let releaseAuth!: () => void;
    const authGate = new Promise<void>((res) => { releaseAuth = res; });
    const r1 = await rig({ onReopen: () => authGate });
    const m1 = r1.db.board.createCards(PERSON, { cards: [{ title: "Revoke mid-reopen" }] }).cards[0]!;
    const s1 = await (await r1.admin(`/ui/tasks/cards/${m1.code}/sub-topic`, { parent: "dev-a" })).json();
    r1.db.board.moveCard(PERSON, m1.code, "claimed");
    r1.db.board.moveCard(PERSON, m1.code, "review", { result: "Ready" });
    r1.instances[s1.child].sub_topic.state = "archived";

    const pMove1 = r1.admin(`/ui/tasks/cards/${m1.code}/move`, { to: "claimed", reason: "Fix", reopenSubTopic: true });
    await new Promise((res) => setTimeout(res, 25));
    r1.sessions.revokeById(r1.adminSessionId);
    releaseAuth();
    const res1 = await pMove1;
    expect(res1.status === 401 || res1.status === 403).toBe(true);
    expect(r1.db.board.getCard(m1.code).status).toBe("review");

    // Case B: Card is reassigned away while ctl.reopen() is awaiting -> 409 conflict, card NOT moved!
    let releaseState!: () => void;
    const stateGate = new Promise<void>((res) => { releaseState = res; });
    const r2 = await rig({ onReopen: () => stateGate });
    const m2 = r2.db.board.createCards(PERSON, { cards: [{ title: "Reassign mid-reopen" }] }).cards[0]!;
    const s2 = await (await r2.admin(`/ui/tasks/cards/${m2.code}/sub-topic`, { parent: "dev-a" })).json();
    r2.db.board.moveCard(PERSON, m2.code, "claimed");
    r2.db.board.moveCard(PERSON, m2.code, "review", { result: "Ready" });
    r2.instances[s2.child].sub_topic.state = "archived";

    const pMove2 = r2.admin(`/ui/tasks/cards/${m2.code}/move`, { to: "claimed", reason: "Fix", reopenSubTopic: true });
    await new Promise((res) => setTimeout(res, 25));
    r2.db.board.updateCard(PERSON, m2.code, { assignee: "dev-a" });
    releaseState();
    const res2 = await pMove2;
    expect(res2.status).toBe(409);
    expect(r2.db.board.getCard(m2.code).status).toBe("review");
  });

  it("public read-only view excludes hidden cards from otherOpenCards and keeps deleted hidden sub-topics redacted", async () => {
    const r = await rig({ hiddenParent: true });
    r.instances["dev-vis"] = { backend: "claude-code", working_directory: "/w/dev-vis" };
    r.instances["dev-vis-sub1"] = {
      backend: "claude-code",
      working_directory: "/w/dev-vis-sub1",
      parent: "dev-vis",
      sub_topic: { title: "Visible sub", started_by: "op", started_at: "2026-12-24T00:00:00.000Z", key: "k-vis", state: "open", folder: "worktree", branch: "sub/dev-vis/vis" },
    };
    r.instances["dev-vis-sub2"] = {
      backend: "claude-code",
      working_directory: "/w/dev-vis-sub2",
      parent: "dev-vis",
      cross_instance_visibility: "hidden",
      sub_topic: { title: "Secret child under visible parent", started_by: "op", started_at: "2026-12-24T00:00:00.000Z", key: "k-sec", state: "open", folder: "worktree", branch: "sub/dev-vis/secret" },
    };

    const { cards } = r.db.board.createCards(PERSON, {
      cards: [
        { title: "Public card on visible sub", assignee: "dev-vis" },
        { title: "Hidden card sharing visible sub", assignee: "dev-a" }, // hidden assignee
        { title: "Public card whose hidden sub gets deleted", assignee: "dev-vis" },
      ],
    });
    const [mVis, mHid, mDel] = cards as [any, any, any];

    // 1. Share dev-vis-sub1 across visible card mVis and hidden card mHid.
    r.db.board.bindSubTopic(PERSON, mVis.code, "dev-vis-sub1", { assign: true, parent: "dev-vis", branch: "sub/dev-vis/vis", key: "k-vis" });
    r.db.board.bindSubTopic(PERSON, mHid.code, "dev-vis-sub1", { assign: false, key: "k-vis" });

    // Admin sees otherOpenCards === 1; public link MUST NOT count hidden card mHid!
    const adminBoard = await (await r.admin("/ui/tasks/board")).json();
    expect(adminBoard.cards.find((c: any) => c.id === mVis.code)?.subTopic?.otherOpenCards).toBe(1);
    const pubBoard1 = await (await r.publicRead("/ui/tasks/board")).json();
    expect(pubBoard1.cards.find((c: any) => c.id === mVis.code)?.subTopic?.otherOpenCards).toBeUndefined();
    const pubDetail1 = await (await r.publicRead(`/ui/tasks/cards/${mVis.code}`)).json();
    expect(pubDetail1.card.subTopic?.otherOpenCards).toBeUndefined();

    // 2. Bind mDel to hidden child dev-vis-sub2 (under visible parent!), then DELETE dev-vis-sub2 from fleetConfig.instances!
    r.db.board.bindSubTopic(PERSON, mDel.code, "dev-vis-sub2", { assign: false, parent: "dev-vis", branch: "sub/dev-vis/secret", key: "k-sec" });
    delete r.instances["dev-vis-sub2"];

    const pubBoard2 = await (await r.publicRead("/ui/tasks/board")).json();
    const pubDelCard = pubBoard2.cards.find((c: any) => c.id === mDel.code);
    expect(pubDelCard).toBeTruthy();
    expect(pubDelCard.subTopic).toBeUndefined();
    expect(JSON.stringify(pubDelCard)).not.toContain("dev-vis-sub2");

    const pubDelDetail = await (await r.publicRead(`/ui/tasks/cards/${mDel.code}`)).json();
    expect(pubDelDetail.card.subTopic).toBeUndefined();
    const serialized = JSON.stringify(pubDelDetail);
    expect(serialized).not.toContain("dev-vis-sub2");
    expect(serialized).not.toContain("sub/dev-vis/secret");
  });
});

describe("SubTopicController startFrom: 'main' (#4459 §8)", () => {
  const gitSync = (cwd: string, args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" } }).trim();

  function makeRepo(dir: string, defaultBranch = "main") {
    mkdirSync(dir, { recursive: true });
    gitSync(dir, ["init", "-b", defaultBranch]);
    writeFileSync(join(dir, "base.txt"), "base\n");
    gitSync(dir, ["add", "base.txt"]);
    gitSync(dir, ["commit", "-m", "initial commit"]);
    return gitSync(dir, ["rev-parse", "HEAD"]);
  }

  function makeController(agendHome: string, parentDir: string) {
    const instances: Record<string, InstanceConfig> = {
      dev: { working_directory: parentDir, backend: "claude-code", model: "opus", tool_set: "worker" } as InstanceConfig,
    };
    const created: Array<{ args: any; sub: any }> = [];
    const host: SubTopicHost = {
      instances: () => instances,
      save: () => {},
      dataDir: agendHome,
      agendHome,
      instanceDir: (n) => join(agendHome, "instances", n),
      now: () => Date.parse("2026-12-25T12:00:00.000Z"),
      create: async (args, sub) => {
        created.push({ args, sub });
        const workDir = String(args.worktree_path ?? args.directory);
        if (args.branch && args.directory) {
          const wtArgs = ["worktree", "add", workDir, "-b", args.branch];
          if (args.start_point) wtArgs.push(args.start_point);
          gitSync(args.directory, wtArgs);
        }
        instances[sub.name] = { working_directory: workDir, ...sub.inherited, parent: sub.parent, sub_topic: structuredClone(sub.record) } as InstanceConfig;
        return { name: sub.name };
      },
      tell: async () => true,
      chatLine: () => {},
      history: () => [],
      carryState: () => "delivered",
      replyAfter: () => null,
      pause: async () => {},
      paused: () => true,
      wake: async () => {},
      lastActive: () => 0,
      remove: async () => {},
      git: async (cwd, args) => gitSync(cwd, args),
      event: () => {},
      needsYouChanged: () => {},
      logger: { info() {}, warn() {} },
    };
    return { ctl: new SubTopicController(host), instances, created };
  }

  it("starts card sub-topic worktree from main rather than parent's unmerged feature branch HEAD (managed workspace)", async () => {
    const home = mkdtempSync(join(tmpdir(), "agend-main-wt-"));
    dirs.push(home);
    const parentDir = join(home, "workspaces", "dev");
    const mainSha = makeRepo(parentDir, "main");
    // Parent moves to a feature branch with an unmerged commit.
    gitSync(parentDir, ["checkout", "-b", "feat/parent-wip"]);
    writeFileSync(join(parentDir, "wip.txt"), "unmerged\n");
    gitSync(parentDir, ["add", "wip.txt"]);
    gitSync(parentDir, ["commit", "-m", "parent wip commit"]);
    const parentHeadSha = gitSync(parentDir, ["rev-parse", "HEAD"]);
    expect(parentHeadSha).not.toBe(mainSha);

    const { ctl, instances, created } = makeController(home, parentDir);

    // Card start (`startFrom: "main"`): worktree HEAD MUST equal mainSha!
    const cardSub = await ctl.start({ parent: "dev", title: "Card task", startedBy: "op", startFrom: "main" });
    expect("child" in cardSub).toBe(true);
    const child1 = (cardSub as { child: string }).child;
    expect(created[0]!.args.start_point).toBe(mainSha);
    expect(gitSync(instances[child1]!.working_directory, ["rev-parse", "HEAD"])).toBe(mainSha);
    expect(instances[child1]!.sub_topic?.key).toBeTruthy();

    // Regular non-card sub-topic (default `startFrom: "head"`): preserves existing parent HEAD behavior.
    const chatSub = await ctl.start({ parent: "dev", title: "Chat task", startedBy: "op" });
    expect("child" in chatSub).toBe(true);
    const child2 = (chatSub as { child: string }).child;
    expect(created[1]!.args.start_point).toBe(parentHeadSha);
    expect(gitSync(instances[child2]!.working_directory, ["rev-parse", "HEAD"])).toBe(parentHeadSha);
  });

  it("resolves origin/main when local main is absent, refuses when no main branch exists, and still allows unborn repos", async () => {
    const home = mkdtempSync(join(tmpdir(), "agend-main-edge-"));
    dirs.push(home);

    // 1. Only origin/main exists (local branch is feat/wip, no local refs/heads/main).
    const bare = join(home, "remote.git");
    mkdirSync(bare, { recursive: true });
    gitSync(bare, ["init", "--bare", "-b", "main"]);
    const seed = join(home, "seed");
    const mainSha = makeRepo(seed, "main");
    gitSync(seed, ["remote", "add", "origin", bare]);
    gitSync(seed, ["push", "-u", "origin", "main"]);

    const parentDir = join(home, "workspaces", "dev");
    gitSync(home, ["clone", bare, parentDir]);
    gitSync(parentDir, ["checkout", "-b", "feat/only"]);
    gitSync(parentDir, ["branch", "-D", "main"]);
    writeFileSync(join(parentDir, "f.txt"), "feature\n");
    gitSync(parentDir, ["add", "f.txt"]);
    gitSync(parentDir, ["commit", "-m", "feature commit"]);
    expect(gitSync(parentDir, ["rev-parse", "HEAD"])).not.toBe(mainSha);

    const { ctl: ctl1, instances: inst1 } = makeController(home, parentDir);
    const r1 = await ctl1.start({ parent: "dev", title: "From origin main", startedBy: "op", startFrom: "main" });
    expect("child" in r1).toBe(true);
    expect(gitSync(inst1[(r1 as { child: string }).child]!.working_directory, ["rev-parse", "HEAD"])).toBe(mainSha);

    // 2. Repo with commits ONLY on feat/no-main (no main, no origin/main) -> refuses with sub_topic_main_missing (never falls back to HEAD!).
    const home2 = mkdtempSync(join(tmpdir(), "agend-nomain-"));
    dirs.push(home2);
    const noMainDir = join(home2, "workspaces", "dev");
    makeRepo(noMainDir, "feat/no-main");
    const { ctl: ctl2 } = makeController(home2, noMainDir);
    const r2 = await ctl2.start({ parent: "dev", title: "Missing main", startedBy: "op", startFrom: "main" });
    expect("error" in r2).toBe(true);
    expect((r2 as any).code).toBe("sub_topic_main_missing");

    // 3. Genuinely unborn repo (zero commits) -> still takes empty-folder path cleanly.
    const home3 = mkdtempSync(join(tmpdir(), "agend-unborn-"));
    dirs.push(home3);
    const unbornDir = join(home3, "workspaces", "dev");
    mkdirSync(unbornDir, { recursive: true });
    gitSync(unbornDir, ["init", "-b", "main"]);
    const { ctl: ctl3, instances: inst3 } = makeController(home3, unbornDir);
    const r3 = await ctl3.start({ parent: "dev", title: "Unborn repo", startedBy: "op", startFrom: "main" });
    expect("child" in r3).toBe(true);
    expect(inst3[(r3 as { child: string }).child]!.sub_topic?.folder).toBe("folder");
  });
});
