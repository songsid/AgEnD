/**
 * #3153 P1: GET /ui/workspace on the fleet's own listener (a scratch AGEND_HOME, no daemon) — who may ask and for which
 * agent: the local admin session only (not a guest, not a session made over the public link, not the web token), one
 * agent's own folder, never General's or a coordinator's, never an agent on another machine. An image is served with a
 * sandboxing policy of its own.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("../src/logger.js", async original => {
  const silent: Record<string, unknown> = new Proxy({}, { get: (_t, key) => (key === "child" ? () => silent : key === "level" ? "silent" : () => {}) });
  return { ...await original<typeof import("../src/logger.js")>(), createLogger: () => silent };
});
import { request } from "node:http";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "agend-ws-home-"));
process.env.AGEND_HOME = home;
const { FleetManager } = await import("../src/fleet-manager.js");
const { WEB_SESSION_COOKIE } = await import("../src/web-auth.js");
const { tokenEpoch } = await import("../src/web-session.js");

interface Raw { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }
function raw(port: number, path: string, headers: Record<string, string> = {}): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, method: "GET", path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const b: Buffer[] = []; res.on("data", (c: Buffer) => { b.push(c); }); res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(b) }));
    });
    r.on("error", reject); r.end();
  });
}
let fm: any, port = 0, dir: string, work: string;
const session = (tier: "admin" | "guest", surface: "local" | "gateway" = "local", owner?: { adapterId: string; userId: string }) =>
  fm.webSessions.create({ tier, surface, label: tier, tokenEpoch: tokenEpoch(fm.getDashboardAccess().token!), ...(owner ? { owner } : {}), ...(surface === "gateway" ? { exposureId: "e1" } : {}) }).sessionId as string;
const get = (sid: string | null, q: string) => raw(port, `/ui/workspace?${q}`, sid ? { cookie: `${WEB_SESSION_COOKIE}=${sid}` } : {});
const json = (r: Raw) => JSON.parse(r.body.toString("utf8"));

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "agend-ws-fleet-"));
  work = join(dir, "work"); mkdirSync(work);
  execFileSync("git", ["-C", work, "init", "-q"]);
  writeFileSync(join(work, "a.txt"), "hello\n");
  writeFileSync(join(work, "pic.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  writeFileSync(join(dir, "fleet.yaml"), [
    "health_port: 0", "instances:",
    `  dev:\n    working_directory: ${work}\n    backend: claude-code`,
    `  general:\n    working_directory: ${dir}\n    backend: claude-code\n    general_topic: true`,
    `  lead:\n    working_directory: ${dir}\n    backend: claude-code\n    tool_set: coordinator`,
  ].join("\n") + "\n");
  fm = new FleetManager(dir);
  const q = () => {}; fm.logger = { info: q, warn: q, error: q, debug: q, trace: q, fatal: q, child: () => fm.logger };
  fm.notifyFleetError = () => true; fm.loadConfig(join(dir, "fleet.yaml"));
  fm.lifecycle = { isPaused: () => false, hasWorkLease: () => false, daemons: new Map() };
  fm.getInstanceStatus = () => "running";
  fm.initializeWebAuthTokens(); fm.startHealthServer(0);
  await vi.waitFor(() => expect(fm.getDashboardAccess().ready).toBe(true));
  port = (fm.healthServer.address() as { port: number }).port;
  fm.initializeWebSessions?.();
});
afterAll(async () => {
  await new Promise<void>((r) => fm.healthServer?.close(() => r()));
  rmSync(dir, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true });
});

describe("GET /ui/workspace (#3153 P1)", () => {
  it("the local admin session: Changes, Files and a file of the agent's own folder", async () => {
    const sid = session("admin");
    const ch = await get(sid, "instance=dev&op=changes");
    expect(ch.status).toBe(200);
    expect(json(ch).files.map((f: { path: string }) => f.path).sort()).toEqual(["a.txt", "pic.png"]);
    expect(String(ch.headers["cache-control"])).toContain("no-store");
    const ls = await get(sid, "instance=dev&op=list&path=");
    expect(json(ls).entries.map((e: { name: string }) => e.name)).toEqual([".git", "a.txt", "pic.png"]);
    expect(json(await get(sid, "instance=dev&op=file&path=a.txt"))).toMatchObject({ kind: "text", text: "hello\n" });
    const img = await get(sid, "instance=dev&op=image&path=pic.png");
    expect([img.status, img.headers["content-type"], img.headers["content-security-policy"], img.body.length]).toEqual([200, "image/png", "default-src 'none'; sandbox", 8]);
    expect((await get(sid, "instance=dev&op=file&path=../fleet.yaml")).status).toBe(403);
  });

  it("nobody else: no session, a guest, a session made over the public link", async () => {
    expect((await get(null, "instance=dev&op=changes")).status).toBe(401);            // the fleet's own gate, before the route
    // Refused, whether by the fleet's own gate (401) or by this route's local-admin check (403) — never answered.
    for (const sid of [session("guest", "local", { adapterId: "discord", userId: "111111111111111111" }), session("admin", "gateway")]) {
      const r = await get(sid, "instance=dev&op=changes");
      expect([401, 403]).toContain(r.status);
      expect(r.body.toString("utf8")).not.toContain("a.txt");
    }
  });

  it("the fleet's web token (the CLI's header) is not a session: refused", async () => {
    const r = await raw(port, "/ui/workspace?instance=dev&op=changes", { "x-agend-token": fm.getDashboardAccess().token });
    expect(r.status).toBe(403);
    expect(r.body.toString("utf8")).not.toContain("a.txt");
  });

  it("an agent on Windows or on a paired PC: not offered (its folder is on another machine)", async () => {
    const sid = session("admin");
    const base = fm.fleetConfig.instances.dev;
    fm.fleetConfig.instances.win = { ...base, runtime: "windows" };
    fm.fleetConfig.instances.remote = { ...base, machine_id: "11111111-2222-4333-8444-555555555555" };
    try {
      for (const inst of ["win", "remote"]) {
        const r = await get(sid, `instance=${inst}&op=changes`);
        expect([r.status, json(r).error], inst).toEqual([404, "workspace_not_offered"]);
      }
    } finally { delete fm.fleetConfig.instances.win; delete fm.fleetConfig.instances.remote; }
  });

  it("a session that ends while the folder is being read gets no answer (checked again before it goes out)", async () => {
    // A slow git (a wrapper first on PATH) holds the read open while the session is revoked.
    const bin = join(dir, "slow-bin"); mkdirSync(bin, { recursive: true });
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    writeFileSync(join(bin, "git"), `#!/bin/sh\nsleep 0.6\nexec "${real}" "$@"\n`); chmodSync(join(bin, "git"), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      const created = fm.webSessions.create({ tier: "admin", surface: "local", label: "admin", tokenEpoch: tokenEpoch(fm.getDashboardAccess().token!) });
      const pending = get(created.sessionId as string, "instance=dev&op=changes");
      await new Promise((r) => setTimeout(r, 250));
      fm.webSessions.revokeById(created.sessionId);
      const r = await pending;
      expect(r.status).toBe(403);
      expect(r.body.toString("utf8")).not.toContain("a.txt");
    } finally { process.env.PATH = path; }
  });

  it("not General, not a coordinator, not an unknown agent; a bad op is refused", async () => {
    const sid = session("admin");
    for (const inst of ["general", "lead", "nobody", "__proto__"]) expect((await get(sid, `instance=${inst}&op=changes`)).status, inst).toBe(404);
    expect((await get(sid, "instance=dev&op=write")).status).toBe(400);
  });
});

it("resolves the claimed task on the server and refuses a supplied commit or an unavailable base", async () => {
  const sid = session("admin");
  const { SchedulerDb } = await import("../src/scheduler/db.js");
  const db = new SchedulerDb(join(dir, "review.db"));
  const read = (base: string) => get(sid, "instance=dev&op=changes&base=" + encodeURIComponent(base));
  const git = (...args: string[]) => execFileSync("git", ["-C", work, "-c", "user.name=Test", "-c", "user.email=test@example.test", ...args]).toString().trim();
  const previous = fm.scheduler;
  try {
    fm.scheduler = { db };
    fm.attachTaskBoard(db);
    git("add", "."); git("commit", "-qm", "start");
    const sha = git("rev-parse", "HEAD");
    expect((await read("task")).status).toBe(403);
    expect((await read(sha)).status).toBe(403);
    expect((await read("ref:main~1")).status).toBe(403);
    const person = { kind: "person" as const, name: "Ann" };
    db.board.createProject(person, { name: "Review" });
    const c = db.board.createCards(person, { project: "Review", cards: [{ title: "Review this" }] }).cards[0]!;
    db.board.legacyClaim({ kind: "instance", name: "dev" }, c.uuid, "dev");
    await vi.waitFor(() => expect(db.board.reviewBase(c.uuid, "dev", work)).toBe(sha));
    writeFileSync(join(work, "a.txt"), "finished\n");
    git("commit", "-qam", "done");
    const changes = json(await read("task"));
    expect(changes.comparison).toMatchObject({ task: { code: c.code, sha }, base: "task", sha });
    expect(changes.patch).toContain("+finished");
    expect(json(await read("head")).patch).toBe("");
    fm.fleetConfig.instances.dev.dashboard = { task_board: false };
    expect(json(await read("head")).comparison.task).toBeNull();
    expect((await read("task")).status).toBe(403);
    delete fm.fleetConfig.instances.dev.dashboard;

    // Pause at the result boundary, after the real diff but before the route releases it.
    const workspace = await import("../src/agent-workspace.js");
    const changesOf = workspace.workspaceChanges;
    const hook = vi.spyOn(workspace, "workspaceChanges").mockImplementationOnce(async (...args) => {
      const result = await changesOf(...args);
      expect(result.patch).toContain("+finished");
      db.board.updateCard(person, c.code, { assignee: "lead" });
      return result;
    });
    try {
      const reply = await read("task");
      expect(hook).toHaveBeenCalledOnce();
      expect(reply.status).toBe(403);
      expect(json(reply)).toEqual({ error: "invalid" });
    } finally { hook.mockRestore(); }
    expect((await read("task")).status).toBe(403);
  } finally {
    fm.taskBoardWaker?.stop();
    fm.scheduler = previous;
    db.close();
  }
});

it("skips a paired machine even when its configured path also exists on the Fleet computer", async () => {
  const { SchedulerDb } = await import("../src/scheduler/db.js");
  const db = new SchedulerDb(join(dir, "remote.db"));
  const root = mkdtempSync(join(dir, "local-copy-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.test", ...args]).toString().trim();
  git("init", "-q");
  git("commit", "--allow-empty", "-qm", "local");
  const reader = vi.spyOn(db.board, "setReviewHeadReader");
  const cfg = fm.fleetConfig.instances;
  cfg.remote = { ...cfg.dev, working_directory: root, machine_id: "11111111-2222-4333-8444-555555555555" };
  try {
    fm.attachTaskBoard(db);
    const capture = reader.mock.calls[0]![0];
    expect(await capture("remote")).toBeNull();
    delete cfg.remote.machine_id;
    expect(await capture("remote")).toEqual({ root, sha: git("rev-parse", "HEAD") });
  } finally {
    delete cfg.remote;
    fm.taskBoardWaker?.stop();
    db.close();
  }
});

it("skips the first hidden card on the restricted link recheck when admin admission expires during Git", async () => {
  const { SchedulerDb } = await import("../src/scheduler/db.js");
  const { bindGatewayRequest } = await import("../src/web-request-context.js");
  const workspace = await import("../src/agent-workspace.js");
  const db = new SchedulerDb(join(dir, "restricted.db"));
  const previous = fm.scheduler;
  const sid = session("admin", "gateway");
  const origin = "https://example.test";
  const changesOf = workspace.workspaceChanges;
  const hook = vi.spyOn(workspace, "workspaceChanges").mockImplementationOnce(async (...args) => {
    const result = await changesOf(...args);
    fm.webSessions.revokeById(sid);
    return result;
  });
  try {
    fm.scheduler = { db };
    const b = db.board;
    const person = { kind: "person" as const, name: "Ann" };
    b.createProject(person, { name: "Restricted" });
    const cards = ["Ann", "Bob"].map(name => b.createCards({ ...person, name }, { project: "Restricted", cards: [
      { title: name, assignee: "dev" },
    ] }).cards[0]!);
    for (const card of cards) b.moveCard(person, card.code, "claimed");
    const [first, second] = b.inProgress("dev");
    fm.fleetConfig.instances[first!.createdBy] = { cross_instance_visibility: "hidden" };
    const base = vi.spyOn(b, "reviewBase");
    fm.healthServer.prependOnceListener("request", (req: object) => bindGatewayRequest(req, {
      surface: "gateway", exposureId: "e1", expectedOrigin: origin, isCurrent: () => true,
    }));
    const result = await raw(port, "/ui/workspace?instance=dev&op=changes", {
      host: "example.test", origin, cookie: `__Host-agend_session=${sid}`, "sec-fetch-site": "same-origin",
    });
    // The valid admin sees all cards. Once restricted, the lookup must skip the
    // hidden creator before the final session check withholds the entire answer.
    expect(base.mock.calls.map(([uuid]) => uuid)).toEqual([first!.uuid, second!.uuid]);
    expect(result.status).toBe(403);
    expect(result.body.toString()).not.toContain(first!.code);
  } finally {
    hook.mockRestore();
    delete fm.fleetConfig.instances.Ann;
    delete fm.fleetConfig.instances.Bob;
    fm.scheduler = previous;
    db.close();
  }
});
