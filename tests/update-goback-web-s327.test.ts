/**
 * S-327: Go back from the web — GET /ui/update's offer, GET /ui/update/go-back (what it sets aside), POST
 * /ui/update/go-back (an admin's session, a key, the literal) on a real FleetManager's listener; the launch is
 * `agend update --go-back <id>` (spawn stubbed, its argv and environment kept) with the fleet's receipt named.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const spawned = vi.hoisted(() => [] as Array<{ cmd: string; args: string[]; env?: Record<string, string | undefined>; child: any }>);
// M-3770: the launch's pre-flight (#4480 §4) is proven on a real install; here the machine is one that may update itself
// (`preflight.checks` set: what the probes find instead; `preflight.calls`: what each run was asked).
// `network`: the P7/P10 rows a full (not localOnly) run adds; `hold`: a run waits for it before answering.
const preflight = vi.hoisted(() => ({ checks: null as null | Array<Record<string, unknown>>, network: null as null | Array<Record<string, unknown>>,
  hold: null as null | Promise<void>, calls: [] as unknown[] }));
vi.mock("../src/update-readiness.js", async importOriginal => {
  const real = await importOriginal<typeof import("../src/update-readiness.js")>();
  return { ...real, runUpdatePreflight: vi.fn(async (opts: { target?: string | null; localOnly?: boolean } = {}) => {
    preflight.calls.push(opts);
    if (preflight.hold) await preflight.hold;
    const local = preflight.checks ?? [{ id: "P1", ok: true }, { id: "P2", ok: true }, { id: "P3", ok: true }, { id: "P4", ok: true }, { id: "P8", ok: true }, { id: "P9", ok: true }];
    const network = !opts.localOnly && preflight.network ? preflight.network : [];
    return real.summarize([...local, ...network] as never, Date.now(), { target: network.some(c => c.id === "P10") ? opts.target ?? null : null, install: "/home/u/.npm-global/bin/agend" });
  }) };
});
vi.mock("node:child_process", async importOriginal => {
  const real = await importOriginal<typeof import("node:child_process")>();
  return { ...real, spawn: ((cmd: string, args: string[], o?: { env?: Record<string, string | undefined> }) => {
    const child = Object.assign(new EventEmitter(), { unref: () => {}, pid: 0 }); spawned.push({ cmd, args, env: o?.env, child }); return child;
  }) as never };
});
const AGEND = "/home/u/.npm-global/bin/agend";
const installed = vi.hoisted(() => ({ ok: true as boolean, gate: null as Promise<void> | null }));
vi.mock("../src/update-dispatch.js", async importOriginal => {
  const real = await importOriginal<typeof import("../src/update-dispatch.js")>();
  return { ...real, resolveInstalledAgend: vi.fn(async () => { if (installed.gate) await installed.gate; return installed.ok ? { ok: true, agend: AGEND, version: "2.3.5-beta.2" } : { ok: false, reason: "npm could not say where AgEnD is installed" }; }) };
});
vi.mock("../src/update-launch.js", async importOriginal => {
  const real = await importOriginal<typeof import("../src/update-launch.js")>();
  return { ...real, resolveUpdateLaunch: (agend: string, _deps: unknown, npmDir?: string, pin?: string, goBack?: string) => real.resolveUpdateLaunch(agend, {
    ...real.defaultUpdateLaunchDeps, platform: "linux", uid: () => 1000, nonce: () => "b".repeat(32), version: async () => "systemd 255 (255.4-1)", cgroup: async () => "0::/\n",
  }, npmDir, pin, goBack) };
});

// S-327: the retained update's offer and what Go back would set aside (the real ones read a committed attempt on disk).
const ID = "20261127T180000Z-a1b2c3d4", COMMITTED = Date.parse("2026-11-27T18:00:00Z");
const goBack = vi.hoisted(() => ({ eligible: true, reads: 0, verify: [] as boolean[], changes: { ok: true, changed: ["fleet.yaml", "instances"] } as { ok: true; changed: string[] } | { ok: false; reason: string } }));
vi.mock("../src/update-goback.js", async importOriginal => {
  const real = await importOriginal<typeof import("../src/update-goback.js")>();
  return { ...real,
    readGoBackOffer: (_h: string, _n?: number, _io?: unknown, o: { verify?: boolean } = {}) => (goBack.reads++, goBack.verify.push(o.verify ?? true), goBack.eligible)
      ? { eligible: [{ attemptId: ID, from: "2.3.5-beta.1", version: "2.3.5-beta.2", committedAt: COMMITTED, expiresAt: Date.now() + 86_400_000 }], latestDeadline: Date.now() + 86_400_000, unavailable: [] }
      : { eligible: [], latestDeadline: null, unavailable: [{ attemptId: ID, reason: "the update's Go back window has ended" }] },
    goBackChanges: () => goBack.changes };
});

const { FleetManager } = await import("../src/fleet-manager.js");
const { csrfTokenFor, tokenEpoch } = await import("../src/web-session.js");
const { isPublicWebRoute } = await import("../src/public-web-gateway.js");
const { DELAYED_GO_BACK_SCRIPT } = await import("../src/update-dispatch.js");
const { readUpdateProgress } = await import("../src/update-marker.js");
const { WEB_UPDATE_ADAPTER, webUpdateTarget } = await import("../src/web-update.js");
const { UPDATE_LAUNCH_RECEIPT_ENV, GO_BACK_SET_ASIDE_ENV } = await import("../src/update-selection-preflight.js");
const { beginUpdateProgress } = await import("../src/update-marker.js");

const dirs: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); spawned.length = 0; preflight.checks = null; preflight.network = null; preflight.hold = null; preflight.calls.length = 0; installed.ok = true; installed.gate = null; goBack.eligible = true; goBack.reads = 0; goBack.verify = []; goBack.changes = { ok: true, changed: ["fleet.yaml", "instances"] }; vi.useRealTimers(); vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function raw(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, method, path, headers }, res => {
      const chunks: Buffer[] = []; res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => { const text = Buffer.concat(chunks).toString("utf8"); let b: any = text; try { b = JSON.parse(text); } catch { /* text */ } resolve({ status: res.statusCode ?? 0, body: b }); });
    });
    r.on("error", reject); if (body !== undefined) r.write(body); r.end();
  });
}

async function fleet() {
  vi.stubEnv("AGEND_UPDATE_TX", "1");
  const dir = mkdtempSync(join(tmpdir(), "agend-web-goback-")); dirs.push(dir);
  const fm = new FleetManager(dir) as any;
  const quiet = () => {};
  fm.logger = { info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet, fatal: quiet, child: () => fm.logger };
  fm.fleetConfig = { instances: { alpha: { working_directory: "/tmp" } }, defaults: {} };
  vi.spyOn(fm, "runningAgendVersion").mockReturnValue("2.3.5-beta.2");
  // M-4664: this host's own setup (its service file) never decides these answers: a Fleet that updates by trial.
  vi.spyOn(fm, "previousUpdatePathNow").mockReturnValue(null);
  fm.refreshUpdateOffer = async () => {};   // M-3964: Update now looks again first; never the real npm here
  fm.initializeWebAuthTokens(); fm.startHealthServer(0);
  await vi.waitFor(() => expect(fm.getDashboardAccess().ready).toBe(true));
  const port = ((fm.healthServer as Server).address() as { port: number }).port, origin = `http://127.0.0.1:${port}`;
  const session = (tier: "admin" | "read" | "guest" = "admin") => {
    const { sessionId } = fm.webSessions.create({ tier, surface: "local", label: "t", tokenEpoch: tokenEpoch(fm.webToken),
      owner: { adapterId: "discord", userId: tier === "guest" ? "7" : "1" } });
    const cookie = `agend_session=${sessionId}`;
    return { id: sessionId, read: { cookie }, write: (key?: string) => ({ cookie, origin, "x-agend-csrf": csrfTokenFor(sessionId), "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) }) };
  };
  const offer = async (target: string, fromChannel = true) => {
    fm.lookUpUpdateTarget = vi.fn(async () => ({ target, fromChannel }));
    await fm.checkForUpdates();
  };
  const stop = async () => { try { fm.updateCard?.close(); } catch { /* already closed */ } fm.stormWindow.shutdown(); fm.spawnGate.shutdown(); await new Promise<void>(r => (fm.healthServer as Server).close(() => r())); };
  return { fm, dir, port, session, offer, stop };
}
const SHOWN = ["fleet.yaml", "instances"];
const GO = (attemptId = ID, setAside: unknown = SHOWN) => JSON.stringify({ confirm: "go-back-agend", attemptId, setAside });
const settle = () => new Promise(r => setTimeout(r, 30));

describe("S-327: Go back on the dashboard's routes", () => {
  it("on the public link's route list; anonymous 401; a read session gets no offer and can neither look nor start", async () => {
    for (const [m, p] of [["GET", "/ui/update/go-back"], ["POST", "/ui/update/go-back"]] as const) expect(isPublicWebRoute(m, p), `${m} ${p}`).toBe(true);
    const f = await fleet();
    try {
      expect((await raw(f.port, "GET", `/ui/update/go-back?attempt=${ID}`)).status).toBe(401);
      const read = f.session("read");
      expect((await raw(f.port, "GET", "/ui/update", read.read)).body.goBack).toBeUndefined();
      expect((await raw(f.port, "GET", `/ui/update/go-back?attempt=${ID}`, read.read)).status).toBe(403);
      expect((await raw(f.port, "POST", "/ui/update/go-back", read.write("k-gb-read-1"), GO())).status).toBe(403);
      expect(spawned).toEqual([]);
    } finally { await f.stop(); }
  });

  it("an admin's GET /ui/update carries the one step back from the records only, read once per 10 minutes (Prism #4896 P2-3); with none, why", async () => {
    const f = await fleet();
    try {
      const admin = f.session("admin");
      for (let i = 0; i < 5; i++) expect((await raw(f.port, "GET", "/ui/update", admin.read)).body.goBack).toEqual({ eligible: { attemptId: ID, from: "2.3.5-beta.1", version: "2.3.5-beta.2", committedAt: COMMITTED, expiresAt: expect.any(Number) }, unavailable: null });
      expect(goBack.reads).toBe(1);
      expect(goBack.verify).toEqual([false]);                                        // records only: nothing hashed on the poll
      // Past its deadline by the clock: not offered, without another read.
      f.fm.goBackOfferCache.view.eligible.expiresAt = Date.now() - 1;
      expect((await raw(f.port, "GET", "/ui/update", admin.read)).body.goBack.eligible).toBeNull();
      expect(goBack.reads).toBe(1);
      // The confirmation's read verifies in full, and it replaces the records-only one.
      goBack.eligible = false;
      expect((await raw(f.port, "GET", `/ui/update/go-back?attempt=${ID}`, admin.read)).status).toBe(409);
      expect(goBack.verify).toEqual([false, true]);
      expect((await raw(f.port, "GET", "/ui/update", admin.read)).body.goBack).toEqual({ eligible: null, unavailable: "the update's Go back window has ended" });
    } finally { await f.stop(); }
  });

  it("M-4664: why Go back isn't offered rides only a view with no step back, from either read; an offered one keeps its shape", async () => {
    const f = await fleet();
    try {
      const admin = f.session("admin");
      f.fm.previousUpdatePathNow.mockReturnValue("mac");
      // An offered step back (the records): the reason never joins it, and never makes anything eligible.
      expect((await raw(f.port, "GET", "/ui/update", admin.read)).body.goBack).toEqual({ eligible: expect.objectContaining({ attemptId: ID }), unavailable: null });
      // The confirmation's verified read finds none: the view it leaves carries the reason, as the records-only read does.
      goBack.eligible = false;
      expect((await raw(f.port, "GET", `/ui/update/go-back?attempt=${ID}`, admin.read)).status).toBe(409);
      expect((await raw(f.port, "GET", "/ui/update", admin.read)).body.goBack).toEqual({ eligible: null, unavailable: "the update's Go back window has ended", previousPath: "mac" });
    } finally { await f.stop(); }
  });

  it("the offer is not read while an update runs (Prism #4896 P2-3)", async () => {
    const f = await fleet();
    try {
      f.fm.webUpdateOwned = { startedAt: Date.now() };
      await raw(f.port, "GET", "/ui/update", f.session("admin").read); await settle();
      expect(goBack.reads).toBe(0);
    } finally { await f.stop(); }
  });

  it("GET /ui/update/go-back: what Go back sets aside, for the offered update only; a bad id 400; unreadable 409", async () => {
    const f = await fleet();
    try {
      const admin = f.session("admin");
      expect(await raw(f.port, "GET", `/ui/update/go-back?attempt=${ID}`, admin.read)).toEqual({ status: 200, body: { attemptId: ID, from: "2.3.5-beta.1", committedAt: COMMITTED, changed: ["fleet.yaml", "instances"] } });
      expect((await raw(f.port, "GET", "/ui/update/go-back?attempt=../x", admin.read)).status).toBe(400);
      expect(await raw(f.port, "GET", "/ui/update/go-back?attempt=20261128T180000Z-a1b2c3d4", admin.read)).toEqual({ status: 409, body: { error: "go_back_unavailable" } });
      goBack.changes = { ok: false, reason: "the snapshot's manifest can't be read" };
      expect(await raw(f.port, "GET", `/ui/update/go-back?attempt=${ID}`, admin.read)).toEqual({ status: 409, body: { error: "go_back_unreadable" } });
      expect(spawned).toEqual([]);
    } finally { await f.stop(); }
  });

  it("POST: a key, the literal and an update's id, or nothing; then the go-back launch with the fleet's receipt, once per key", async () => {
    const f = await fleet();
    try {
      const admin = f.session("admin");
      expect((await raw(f.port, "POST", "/ui/update/go-back", admin.write(), GO())).status).toBe(400);                            // no key
      expect((await raw(f.port, "POST", "/ui/update/go-back", admin.write("k-gb-0001"), JSON.stringify({ confirm: "update-agend", attemptId: ID }))).status).toBe(400);
      expect((await raw(f.port, "POST", "/ui/update/go-back", admin.write("k-gb-0001"), JSON.stringify({ confirm: "go-back-agend", attemptId: "x" }))).status).toBe(400);
      expect((await raw(f.port, "POST", "/ui/update/go-back", admin.write("k-gb-0001"), JSON.stringify({ confirm: "go-back-agend", attemptId: ID }))).status).toBe(400);   // no setAside
      // Prism r3: the cap is in UTF-8 bytes — 120 names of 200 CJK characters are 72 KB of JSON in bytes, 24 K code units.
      expect((await raw(f.port, "POST", "/ui/update/go-back", admin.write("k-gb-0001"), GO(ID, Array.from({ length: 120 }, (_, i) => `${i}` + "界".repeat(200))))).status).toBe(400);
      for (const bad of ["fleet.yaml", [1], ["a/b"], [""]]) expect((await raw(f.port, "POST", "/ui/update/go-back", admin.write("k-gb-0001"), GO(ID, bad))).status, JSON.stringify(bad)).toBe(400);
      expect(spawned).toEqual([]);
      expect(await raw(f.port, "POST", "/ui/update/go-back", admin.write("k-gb-0001"), GO())).toEqual({ status: 202, body: { started: true } });
      await vi.waitFor(() => expect(spawned).toHaveLength(1));
      expect(spawned[0]).toMatchObject({ args: expect.arrayContaining([DELAYED_GO_BACK_SCRIPT, AGEND, ID]) });
      const marker = readUpdateProgress(f.dir)!;
      expect(marker.progress).toMatchObject({ operation: "update", stage: "preparing", version: "2.3.5-beta.1", goBack: true, target: { adapterId: WEB_UPDATE_ADAPTER } });
      // Every admin tab's line says it is a Go back (the leader's Q2).
      expect((await raw(f.port, "GET", "/ui/update", f.session("admin").read)).body.progress).toMatchObject({ stage: "preparing", version: "2.3.5-beta.1", web: true, kind: "go-back" });
      expect(spawned[0]!.env?.[UPDATE_LAUNCH_RECEIPT_ENV]).toBe(String(marker.startedAt));
      expect(JSON.parse(spawned[0]!.env?.[GO_BACK_SET_ASIDE_ENV] ?? "null")).toEqual(SHOWN);
      // The same request again: the same answer, nothing launched twice. Another: refused while it runs.
      expect((await raw(f.port, "POST", "/ui/update/go-back", admin.write("k-gb-0001"), GO())).status).toBe(202);
      expect(await raw(f.port, "POST", "/ui/update/go-back", admin.write("k-gb-0002"), GO())).toEqual({ status: 409, body: { error: "update_running" } });
      expect(await raw(f.port, "POST", "/ui/update/start", admin.write("k-gb-0003"), JSON.stringify({ confirm: "update-agend" }))).toMatchObject({ status: 409 });
      expect(spawned).toHaveLength(1);
    } finally { await f.stop(); }
  });

  it("Prism #4896 P2-1: more set aside than the confirmation showed, or unreadable now: 409, no record, nothing launched", async () => {
    const f = await fleet();
    try {
      const admin = f.session("admin");
      goBack.changes = { ok: true, changed: ["fleet.yaml", "instances", "new-thing"] };      // added after the preview
      expect(await raw(f.port, "POST", "/ui/update/go-back", admin.write("k-gb-chg-1"), GO())).toEqual({ status: 409, body: { error: "go_back_changed" } });
      goBack.changes = { ok: false, reason: "the snapshot's manifest can't be read" };
      expect(await raw(f.port, "POST", "/ui/update/go-back", admin.write("k-gb-chg-2"), GO())).toEqual({ status: 409, body: { error: "go_back_unreadable" } });
      await settle();
      expect(readUpdateProgress(f.dir)).toBeNull();
      expect(spawned).toEqual([]);
      // Less than shown (an item changed back), or a database's sidecar for the database: within what was confirmed.
      goBack.changes = { ok: true, changed: ["instances", "fleet.yaml-wal"].slice(0, 1) };
      expect((await raw(f.port, "POST", "/ui/update/go-back", admin.write("k-gb-chg-3"), GO())).status).toBe(202);
      await vi.waitFor(() => expect(spawned).toHaveLength(1));
    } finally { await f.stop(); }
  });

  it("Prism #4896 P2-2: the receipt replaced before the spawn: nothing launched, the successor's record untouched", async () => {
    const f = await fleet();
    let open!: () => void;
    installed.gate = new Promise<void>(r => { open = r; });
    try {
      expect((await raw(f.port, "POST", "/ui/update/go-back", f.session("admin").write("k-gb-succ-1"), GO())).status).toBe(202);
      const mine = readUpdateProgress(f.dir)!;
      expect(beginUpdateProgress(f.dir, webUpdateTarget(mine.startedAt + 5), mine.startedAt + 5)).toBe(true);   // a successor
      const successor = readFileSync(join(f.dir, "update-in-progress.json"), "utf8");
      open(); await settle(); await settle();
      expect(spawned).toEqual([]);
      expect(readFileSync(join(f.dir, "update-in-progress.json"), "utf8")).toBe(successor);
    } finally { open?.(); await f.stop(); }
  });

  it("Prism #4896 P2-2: the old child's late failure never lands on a successor's record; on its own, it does", async () => {
    const f = await fleet();
    try {
      expect((await raw(f.port, "POST", "/ui/update/go-back", f.session("admin").write("k-gb-late-1"), GO())).status).toBe(202);
      await vi.waitFor(() => expect(spawned).toHaveLength(1));
      const mine = readUpdateProgress(f.dir)!;
      expect(beginUpdateProgress(f.dir, webUpdateTarget(mine.startedAt + 5), mine.startedAt + 5)).toBe(true);
      const successor = readFileSync(join(f.dir, "update-in-progress.json"), "utf8");
      spawned[0]!.child.emit("exit", 1, null); await settle();
      expect(readFileSync(join(f.dir, "update-in-progress.json"), "utf8")).toBe(successor);
    } finally { await f.stop(); }
    spawned.length = 0;
    const g = await fleet();
    try {
      expect((await raw(g.port, "POST", "/ui/update/go-back", g.session("admin").write("k-gb-late-2"), GO())).status).toBe(202);
      await vi.waitFor(() => expect(spawned).toHaveLength(1));
      spawned[0]!.child.emit("exit", 1, null); await settle();
      expect(readUpdateProgress(g.dir)!.progress).toMatchObject({ stage: "failed", goBack: true });
    } finally { await g.stop(); }
  });

  it("POST for an update no longer offered: 409, no record, nothing launched", async () => {
    const f = await fleet();
    try {
      goBack.eligible = false;
      expect(await raw(f.port, "POST", "/ui/update/go-back", f.session("admin").write("k-gb-gone-1"), GO())).toEqual({ status: 409, body: { error: "go_back_unavailable" } });
      await settle();
      expect(readUpdateProgress(f.dir)).toBeNull();
      expect(spawned).toEqual([]);
    } finally { await f.stop(); }
  });
});

const { attemptDir } = await import("../src/update-journal.js");
const { GO_BACK_RESULT_FILE, keepGoBackResult } = await import("../src/update-goback-outcome.js");
const { updateMarkerIdentity, clearUpdateMarker } = await import("../src/update-marker.js");
const { existsSync, mkdirSync } = await import("node:fs");
describe("S-329: after the restart, how the web Go back ended", () => {
  const art = (version: string) => ({ name: "@songsid/agend", version, integrity: null });
  const WEB = "20261202T100005Z-1a2b3c4d";
  /** A go-back attempt's journal record, ended with `stage` (or still open). */
  const attempt = (dir: string, id: string, startedAt: number, stage: "committed" | "rolled-back" | "installing") => {
    const at = new Date(startedAt + 5_000).toISOString();
    mkdirSync(attemptDir(dir, id), { recursive: true });
    writeFileSync(join(attemptDir(dir, id), "attempt.json"), JSON.stringify({ schema: 1, id, kind: "go-back", createdAt: at, goBackOf: ID,
      updater: { pid: 4242, start: { processStart: "1" } }, from: art("2.3.5-beta.2"), to: art("2.3.5-beta.1"), stage,
      history: [{ stage: "opened", at }, { stage, at }], ...(stage === "installing" ? {} : { outcome: { kind: stage, at } }) }));
  };
  /** What the updater does for a web Go back (update-phase2.ts runGoBackUpdate), and the boot that settles the receipt. */
  const updater = (dir: string, startedAt: number) => {
    beginUpdateProgress(dir, webUpdateTarget(startedAt), startedAt, { version: "2.3.5-beta.1" });
    expect(keepGoBackResult(dir, { startedAt, goBackOf: ID, attemptId: WEB, version: "2.3.5-beta.1" })).toBe(true);
  };
  const boot = (f: { fm: any; dir: string }) => f.fm.clearSettledUpdateMarker(updateMarkerIdentity(f.dir));

  it("went back: the record outlives the boot that clears the receipt; an admin reads both versions, everyone reads went back", async () => {
    const f = await fleet();
    try {
      const startedAt = Date.now() - 60_000;
      updater(f.dir, startedAt);
      attempt(f.dir, WEB, startedAt, "committed");
      boot(f);
      expect(readUpdateProgress(f.dir)).toBeNull();
      expect(existsSync(join(f.dir, GO_BACK_RESULT_FILE))).toBe(true);
      expect((await raw(f.port, "GET", "/ui/update", f.session("admin").read)).body.goBackResult).toEqual({ startedAt, outcome: "went-back", version: "2.3.5-beta.1", installed: "2.3.5-beta.2" });
      expect((await raw(f.port, "GET", "/ui/update", f.session("read").read)).body.goBackResult).toEqual({ startedAt, outcome: "went-back", version: "2.3.5-beta.1" });
    } finally { await f.stop(); }
  });

  it("Prism #4897 P2-1: a later terminal Go back of the same update is never this receipt's; an open attempt is read again on the next poll", async () => {
    const f = await fleet();
    try {
      const startedAt = Date.now() - 60_000;
      updater(f.dir, startedAt);
      attempt(f.dir, WEB, startedAt, "installing");
      expect((await raw(f.port, "GET", "/ui/update", f.session("admin").read)).body.goBackResult).toBeNull();      // still open: no line yet
      attempt(f.dir, WEB, startedAt, "rolled-back");
      attempt(f.dir, "20261202T101500Z-0000aaaa", startedAt + 600_000, "committed");                             // a terminal retry went back
      clearUpdateMarker(f.dir);
      expect((await raw(f.port, "GET", "/ui/update", f.session("admin").read)).body.goBackResult).toMatchObject({ startedAt, outcome: "rolled-back" });
      expect((await raw(f.port, "GET", "/ui/update", f.session("read").read)).body.goBackResult).toBeUndefined();
    } finally { await f.stop(); }
  });

  it("Prism #4897 r3: an attempt directory whose record isn't published yet is read again on the next poll, never cached as unknown", async () => {
    const f = await fleet();
    try {
      const startedAt = Date.now() - 60_000;
      updater(f.dir, startedAt);
      clearUpdateMarker(f.dir);
      mkdirSync(attemptDir(f.dir, WEB), { recursive: true });                                                    // opened, attempt.json not yet there
      expect((await raw(f.port, "GET", "/ui/update", f.session("admin").read)).body.goBackResult).toMatchObject({ outcome: "unknown" });
      attempt(f.dir, WEB, startedAt, "rolled-back");
      expect((await raw(f.port, "GET", "/ui/update", f.session("admin").read)).body.goBackResult).toMatchObject({ startedAt, outcome: "rolled-back" });
    } finally { await f.stop(); }
  });

  it("a new start forgets the last one", async () => {
    const f = await fleet();
    try {
      const startedAt = Date.now() - 60_000;
      updater(f.dir, startedAt);
      attempt(f.dir, WEB, startedAt, "rolled-back");
      boot(f);
      expect((await raw(f.port, "GET", "/ui/update", f.session("admin").read)).body.goBackResult).toMatchObject({ outcome: "rolled-back" });
      beginUpdateProgress(f.dir, webUpdateTarget(startedAt + 1), startedAt + 1);
      expect(existsSync(join(f.dir, GO_BACK_RESULT_FILE))).toBe(false);
      clearUpdateMarker(f.dir);
      expect((await raw(f.port, "GET", "/ui/update", f.session("admin").read)).body.goBackResult).toBeNull();
    } finally { await f.stop(); }
  });
});

it.each([undefined, "0", "true"])("M-4696 hides retained trials and refuses stale Go back requests with switch %s", async value => {
  const f = await fleet();
  try {
    const admin = f.session("admin");
    expect((await raw(f.port, "GET", "/ui/update", admin.read)).body.goBack.eligible.attemptId).toBe(ID);
    vi.stubEnv("AGEND_UPDATE_TX", value);
    expect((await raw(f.port, "GET", "/ui/update", admin.read)).body.goBack).toEqual({ eligible: null, unavailable: null, previousPath: "default" });
    expect((await raw(f.port, "GET", `/ui/update/go-back?attempt=${ID}`, admin.read)).status).toBe(409);
    expect((await raw(f.port, "POST", "/ui/update/go-back", admin.write("k-gb-off-1"), GO())).status).toBe(409);
    expect(goBack.reads).toBe(1);
    expect(spawned).toHaveLength(0);
  } finally { await f.stop(); }
});
