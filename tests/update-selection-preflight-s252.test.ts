/**
 * S-252 (M-3770 2.5): `agend update`'s selection reads the running fleet's own readiness check. The scratch rig found
 * that run inside `agend update`, P2 compared fleet.lock's pid with the updater's own pid — always unknown-owner, a
 * stop — so Phase 2 could never be selected from any CLI-launched update.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { selectUpdatePhase, type PhaseInputs } from "../src/update-phase.js";
import type { UpdatePreflight } from "../src/update-readiness.js";
import { askFleetPreflight, selectionClass, selectionPreflight, updatePreflightRequest, type SelectionPreflightDeps } from "../src/update-selection-preflight.js";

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
