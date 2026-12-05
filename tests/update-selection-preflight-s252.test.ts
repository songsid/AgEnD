/**
 * S-252 (M-3770 2.5): `agend update`'s selection reads the running fleet's own readiness check. The scratch rig found
 * that run inside `agend update`, P2 compared fleet.lock's pid with the updater's own pid — always unknown-owner, a
 * stop — so Phase 2 could never be selected from any CLI-launched update.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { selectUpdatePhase, type PhaseInputs } from "../src/update-phase.js";
import { summarize, type PreflightCheck, type UpdatePreflight } from "../src/update-readiness.js";
import { checkQuiet, type HostDeps } from "../src/update-readiness-host.js";
import { beginUpdateProgress, isUpdateInProgress, readUpdateProgress, setUpdateProgressStage } from "../src/update-marker.js";
import { webUpdateTarget } from "../src/web-update.js";
import { askFleetPreflight, ownLaunchMarker, selectionClass, selectionPreflight, updatePreflightRequest, type OwnLaunch, type SelectionPreflightDeps } from "../src/update-selection-preflight.js";

const SELF: UpdatePreflight = { class: "self", checkedAt: 1, checks: [{ id: "P2", ok: true }, { id: "P3", ok: true }], pressHere: true, target: "2.5.1", install: "/u/bin/agend" };
const ready: Omit<PhaseInputs, "preflightClass"> = { switchedOn: true, runningTx: 1, targetTx: 1, service: "systemd", requestContext: "off", journal: "none" };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

const cleanup: Array<() => void> = [];
afterEach(() => { for (const c of cleanup.splice(0)) c(); });

/** A stand-in fleet's HTTP port: the route's own rules (updatePreflightRequest), answering `answer` to the right token. */
async function fleetPort(token: string, answer: UpdatePreflight, seen: string[] = []): Promise<number> {
  const server: Server = createServer((req, res) => {
    seen.push(req.url ?? "");
    const via = req.headers["x-agend-token"] === token ? "header-token" : null;
    const asked = updatePreflightRequest(via, false, new URL(req.url ?? "/", "http://localhost"));
    if (!asked.ok) { res.writeHead(asked.status); res.end(JSON.stringify({ error: asked.error })); return; }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ preflight: { ...answer, target: asked.target } }));
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  cleanup.push(() => server.close());
  return (server.address() as { port: number }).port;
}

/** Another live process standing for the fleet that holds fleet.lock (never this test's own pid). */
function otherFleetProcess(): ChildProcess {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { stdio: "ignore" });
  cleanup.push(() => child.kill("SIGKILL"));
  return child;
}

describe("S-252: a CLI-launched update reads the fleet's readiness check", () => {
  it("a ready fleet (fleet.lock held by another live process) answers self over its port, and selection picks Phase 2", async () => {
    const fleet = otherFleetProcess();
    expect(fleet.pid).not.toBe(process.pid);
    const seen: string[] = [];
    const port = await fleetPort("tok-123", SELF, seen);
    let local = 0;
    const deps: SelectionPreflightDeps = {
      readLock: () => ({ pid: fleet.pid!, role: "fleet" }), alive,
      askFleet: t => askFleetPreflight(port, "tok-123", t),
      runLocal: async () => { local++; throw new Error("the updater must not judge P2/P3 for a running fleet"); },
    };
    const r = await selectionPreflight("2.5.1", deps);
    expect([r.source, local, seen]).toEqual(["fleet", 0, ["/update/preflight?target=2.5.1"]]);   // the token never in the URL
    expect(selectUpdatePhase({ ...ready, preflightClass: selectionClass(r) })).toEqual({ phase: 2, why: "both versions speak the update transaction" });
  });

  it("no fleet on this home (no record, or its holder gone): this process asks itself with noFleet", async () => {
    const gone = otherFleetProcess(); gone.kill("SIGKILL"); await new Promise(r => gone.once("exit", r));
    for (const rec of [null, { pid: gone.pid!, role: "fleet" }]) {
      const asked: unknown[] = [];
      const r = await selectionPreflight("2.5.1", { readLock: () => rec, alive, askFleet: async () => { throw new Error("no fleet to ask"); },
        runLocal: async o => { asked.push(o); return SELF; } });
      expect([r.source, asked]).toEqual(["no-fleet", [{ target: "2.5.1", noFleet: true }]]);
    }
  });

  it("no answer is a stop (today's updater runs, saying why): fleet.lock held by an update, a fleet that doesn't answer", async () => {
    const fleet = otherFleetProcess();
    const held = await selectionPreflight("2.5.1", { readLock: () => ({ pid: fleet.pid!, role: "update" }), alive, askFleet: async () => SELF, runLocal: async () => SELF });
    expect([held, selectionClass(held)]).toEqual([{ source: "none", reason: `fleet.lock is held by update (pid ${fleet.pid})` }, "stop"]);
    const silent = await selectionPreflight("2.5.1", { readLock: () => ({ pid: fleet.pid!, role: "fleet" }), alive, askFleet: async () => null, runLocal: async () => SELF });
    expect(selectionClass(silent)).toBe("stop");
    expect(selectUpdatePhase({ ...ready, preflightClass: selectionClass(silent) })).toMatchObject({ phase: 1 });
  });

  it("askFleetPreflight: a wrong token, a refused port, a bad body or a non-exact target is no answer", async () => {
    const port = await fleetPort("tok-123", SELF);
    expect(await askFleetPreflight(port, "wrong", "2.5.1")).toBeNull();
    expect(await askFleetPreflight(port, "tok-123", "latest")).toBeNull();
    expect(await askFleetPreflight(port, "", "2.5.1")).toBeNull();
    const closed = await fleetPort("t", SELF); cleanup.splice(0).forEach(c => c());            // both servers closed
    expect(await askFleetPreflight(closed, "t", "2.5.1")).toBeNull();
    const bad = (async () => new Response(JSON.stringify({ preflight: { class: "self" } }), { status: 200 })) as unknown as typeof fetch;
    expect(await askFleetPreflight(1, "t", "2.5.1", bad)).toBeNull();
  });

  it("the route takes the host's header token only — never a browser session, never the public link — and an exact version", () => {
    const u = (q: string) => new URL(`http://localhost/update/preflight${q}`);
    expect(updatePreflightRequest("session", false, u("?target=2.5.1"))).toMatchObject({ ok: false, status: 403 });
    expect(updatePreflightRequest("header-token", true, u("?target=2.5.1"))).toMatchObject({ ok: false, status: 403 });
    expect(updatePreflightRequest(null, false, u("?target=2.5.1"))).toMatchObject({ ok: false, status: 403 });
    expect(updatePreflightRequest("header-token", false, u("?target=beta"))).toMatchObject({ ok: false, status: 400 });
    expect(updatePreflightRequest("header-token", false, u("?target=2.5.1-beta.3"))).toEqual({ ok: true, target: "2.5.1-beta.3" });
  });

  it("agend update's selection reads selectionPreflight, never its own runUpdatePreflight for a running fleet; the fleet serves the route", () => {
    const cli = readFileSync(join(process.cwd(), "src", "cli.ts"), "utf8");
    const at = cli.indexOf("const choice = phase.selectUpdatePhase(");
    const block = cli.slice(cli.lastIndexOf("M-3770 2.5: the update transaction (Phase 2)", at), at + 400);
    expect(block).toContain("sel.selectionPreflight(targetVersion,");
    expect(block).toContain("preflightClass: readiness ?");
    expect(block).not.toMatch(/preflightClass:[^\n]*runUpdatePreflight/);
    const fm = readFileSync(join(process.cwd(), "src", "fleet-manager.ts"), "utf8");
    expect(fm).toContain('requestPath === "/update/preflight"');
    expect(fm).toMatch(/updatePreflightRequest\(gateVia, !!gatewayRequestContext\(req\)/);
  });
});

// Prism #4854: a web press or a claimed idle update writes its own "preparing" marker before it spawns the updater. The
// fleet's full check (P8) read that marker as another update, so those launches still got Phase 1. The fleet hands its
// updater a one-time key; shown back while the fleet still owns the claim, that one marker is not another update.
describe("S-252 (Prism #4854): a fleet's own launch, through its real marker and the selection path", () => {
  const OTHERS_OK: PreflightCheck[] = (["P1", "P2", "P3", "P4", "P5", "P6", "P7", "P9", "P10"] as const).map(id => ({ id, ok: true }));
  type Host = { lock?: { state: "live" | "unknown"; pid: number }; journal?: "none" | "open" };

  /** The stand-in fleet: the route's rules, the key check, and the REAL P8 over the marker on disk. */
  async function launchingFleet(home: string, token: string, launch: () => OwnLaunch | null, owned: () => object | null, host: Host = {}): Promise<number> {
    const d = {
      env: {}, pid: 4321, exists: async () => false,
      lockHolder: () => host.lock ? { state: host.lock.state, record: { pid: host.lock.pid } } : { state: "free" },
      journalState: () => host.journal ?? "none",
      updateInProgress: (h: string) => isUpdateInProgress(h),
      updateMarkerStartedAt: (h: string) => readUpdateProgress(h)?.startedAt ?? null,
    } as unknown as HostDeps;
    const server: Server = createServer((req, res) => {
      const asked = updatePreflightRequest(req.headers["x-agend-token"] === token ? "header-token" : null, false, new URL(req.url ?? "/", "http://localhost"));
      if (!asked.ok) { res.writeHead(asked.status); res.end("{}"); return; }
      const own = ownLaunchMarker(req.headers["x-agend-update-launch"], launch(), owned());
      void checkQuiet(d, home, null, false, own ?? undefined).then(p8 => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ preflight: { ...summarize([...OTHERS_OK, p8], 1), target: asked.target } }));
      });
    });
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    cleanup.push(() => server.close());
    return (server.address() as { port: number }).port;
  }

  function launched() {
    const home = mkdtempSync(join(tmpdir(), "agend-s252-launch-"));
    cleanup.push(() => rmSync(home, { recursive: true, force: true }));
    // Exactly as the fleet's launch writes it (launchClaimedUpdate / the web press): its marker, then "preparing".
    const startedAt = Date.now();
    expect(beginUpdateProgress(home, webUpdateTarget(startedAt), startedAt)).toBe(true);
    expect(setUpdateProgressStage(home, "preparing", { version: "2.5.1" })).toBe(true);
    const claim = { startedAt };
    return { home, claim, launch: { key: "k".repeat(32), claim, markerStartedAt: startedAt } as OwnLaunch };
  }

  const phaseFor = async (port: number, key: string | undefined) => {
    const fleet = otherFleetProcess();
    const r = await selectionPreflight("2.5.1", { readLock: () => ({ pid: fleet.pid!, role: "fleet" }), alive,
      askFleet: t => askFleetPreflight(port, "tok", t, fetch, 10_000, key), runLocal: async () => { throw new Error("a fleet runs"); } });
    return { r, choice: selectUpdatePhase({ ...ready, preflightClass: selectionClass(r) }) };
  };

  it("the launch's own updater (its key, the claim still owned) selects Phase 2; without the key its marker is another update", async () => {
    const { home, claim, launch } = launched();
    const port = await launchingFleet(home, "tok", () => launch, () => claim);
    expect((await phaseFor(port, launch.key)).choice).toEqual({ phase: 2, why: "both versions speak the update transaction" });
    const keyless = await phaseFor(port, undefined);                                          // the bug Prism found
    expect(keyless.r.source === "fleet" && keyless.r.preflight.checks.find(c => c.id === "P8")).toMatchObject({ ok: false, code: "update-running" });
    expect(keyless.choice).toMatchObject({ phase: 1 });
    expect((await phaseFor(port, "x".repeat(32))).choice).toMatchObject({ phase: 1 });          // a wrong key
  });

  it("the exemption holds only for that launch: a released claim, another launch's marker, a held lock or an open journal still refuse", async () => {
    const released = launched();
    expect((await phaseFor(await launchingFleet(released.home, "tok", () => released.launch, () => null), released.launch.key)).choice).toMatchObject({ phase: 1 });
    const other = launched();
    const stale = { ...other.launch, markerStartedAt: other.launch.markerStartedAt - 1 };      // a marker that isn't this launch's
    expect((await phaseFor(await launchingFleet(other.home, "tok", () => stale, () => other.claim), other.launch.key)).choice).toMatchObject({ phase: 1 });
    for (const host of [{ lock: { state: "live" as const, pid: 999 } }, { journal: "open" as const }]) {
      const l = launched();
      const port = await launchingFleet(l.home, "tok", () => l.launch, () => l.claim, host);
      const { r, choice } = await phaseFor(port, l.launch.key);
      expect([r.source === "fleet" && r.preflight.checks.find(c => c.id === "P8")?.code, choice.phase], JSON.stringify(host)).toEqual(["update-running", 1]);
    }
  });

  it("the fleet hands the key to its updater only, in the environment; the updater reads it once and passes it on to nothing", () => {
    const fm = readFileSync(join(process.cwd(), "src", "fleet-manager.ts"), "utf8");
    expect(fm).toMatch(/env: \{ \.\.\.withOrigin\(origin\), \.\.\.\(this\.updateLaunch \? \{ AGEND_UPDATE_LAUNCH_KEY: this\.updateLaunch\.key \} : \{\}\) \}/);
    expect(fm).toMatch(/ownLaunchMarker\(req\.headers\["x-agend-update-launch"\], this\.updateLaunch, this\.webUpdateOwned\)/);
    const cli = readFileSync(join(process.cwd(), "src", "cli.ts"), "utf8");
    expect(cli).toMatch(/const launchKey = process\.env\.AGEND_UPDATE_LAUNCH_KEY;\s*delete process\.env\.AGEND_UPDATE_LAUNCH_KEY;/);
  });
});
