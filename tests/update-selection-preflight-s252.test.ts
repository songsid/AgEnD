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
import { tForLocale } from "../src/locale.js";
import { selectUpdatePhase, type PhaseInputs } from "../src/update-phase.js";
import { summarize, type PreflightCheck, type UpdatePreflight } from "../src/update-readiness.js";
import { checkQuiet, type HostDeps } from "../src/update-readiness-host.js";
import { beginUpdateProgress, isUpdateInProgress, markUpdateInProgress, readUpdateProgress, setUpdateProgressStage } from "../src/update-marker.js";
import { webUpdateTarget } from "../src/web-update.js";
import { askFleetPreflight, boundLaunch, launchMarkerOf, ownLaunchMarker, takeUpdateLaunch, UPDATE_CHAT_LAUNCH_ENV, UPDATE_LAUNCH_KEY_ENV, selectionClass, selectionPreflight, updatePreflightRequest, type OwnLaunch, type SelectionPreflightDeps } from "../src/update-selection-preflight.js";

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

  it("M-4470: translates the fallback without changing selection or the preflight class", async () => {
    const deps = { alive: () => true, askFleet: async () => null, runLocal: async () => SELF };
    const held = await selectionPreflight("2.5.1", { ...deps, readLock: () => ({ pid: 42, role: "update" }) }, "zh-TW");
    const silent = await selectionPreflight("2.5.1", { ...deps, readLock: () => ({ pid: 42, role: "fleet" }) }, "zh-TW");
    expect(held).toEqual({ source: "none", reason: "update（PID 42）正在使用 fleet.lock" });
    expect(silent).toEqual({ source: "none", reason: "執行中的 Fleet（PID 42）沒有回應更新前檢查" });
    expect([selectionClass(held), selectionClass(silent)]).toEqual(["stop", "stop"]);
    const cases: [Partial<PhaseInputs>, string][] = [
      [{ preflightClass: "admin-only" }, "更新前檢查的結果是 admin-only，不符合自動更新的條件"],
      [{ runningTx: 0 }, "目前執行的 AgEnD 版本不支援新的更新方式"],
      [{ targetTx: 0 }, "要安裝的 AgEnD 版本不支援新的更新方式"],
      [{ service: null }, "這個 Fleet 是手動啟動的，無法透過系統服務復原"],
      [{ service: "launchd" }, "這台電腦透過 macOS 服務執行 AgEnD"],
      [{ systemUnit: true, root: false }, "更新系統服務需要 root 權限"],
      [{ requestContext: "on" }, "已開啟「依請求核准聯絡」，重新傳送暫存訊息時無法保留驗證資訊"],
      [{ requestContext: "unknown" }, "無法讀取「依請求核准聯絡」的設定"],
    ];
    for (const [input, why] of cases) {
      expect(selectUpdatePhase({ ...ready, preflightClass: "self", ...input }, "zh-TW")).toEqual({ phase: 1, why });
    }
    for (const locale of ["en", "zh-TW"] as const) {
      expect(tForLocale(locale, "update.terminal.fallback", tForLocale(locale, "update.terminal.chat"))).toBe(locale === "en"
        ? "Today's updater runs: a chat /update that couldn't claim the AgEnD computer keeps it."
        : "這次沿用原本的更新方式，因為聊天裡的 /update 無法取得 AgEnD 電腦的更新權。");
    }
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
    const selection = cli.slice(cli.indexOf("readiness = await sel.selectionPreflight("), cli.indexOf('t("update.terminal.fallback"'));
    expect(selection.match(/}, getLocale\(\)\);/g)).toHaveLength(2);
    expect(selection).toContain('UPDATE_LAUNCH.chat ? t("update.terminal.chat") : readiness?.source === "none" ? readiness.reason : choice.why');
    const block = cli.slice(cli.lastIndexOf("M-3770 2.5: the update transaction (Phase 2)", at), at + 400);
    expect(block).toContain("sel.selectionPreflight(targetVersion,");
    expect(block).toContain("preflightClass: readiness ?");
    expect(block).not.toMatch(/preflightClass:[^\n]*runUpdatePreflight/);
    // Fable #4854 R1: with no fleet, P3 judges the unit this update picked (transactionServiceOf), never no unit at all.
    expect(block).toMatch(/runLocal: opts => rd\.runUpdatePreflight\(\{ \.\.\.opts, noFleetUnit: service\.kind === "systemd" && service\.owned\?\.kind === "systemd"\s*\? \{ manager: service\.system \? "system" : "user", unit: service\.owned\.unit \} : null \}/);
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
      env: {}, pid: process.pid, exists: async () => false,                                     // the fleet: it wrote the marker
      lockHolder: () => host.lock ? { state: host.lock.state, record: { pid: host.lock.pid } } : { state: "free" },
      journalState: () => host.journal ?? "none",
      updateInProgress: (h: string) => isUpdateInProgress(h),
      updateMarker: (h: string) => launchMarkerOf(readUpdateProgress(h)),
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

  function launched(chat = false) {
    const home = mkdtempSync(join(tmpdir(), "agend-s252-launch-"));
    cleanup.push(() => rmSync(home, { recursive: true, force: true }));
    // Exactly as the fleet's launch writes it (launchClaimedUpdate / the web press; S-315: launchChatUpdate's chat target
    // marked claimed): its marker, then "preparing".
    const startedAt = Date.now();
    const target = chat ? { adapterId: "telegram-main", chatId: "c", threadId: "1", messageId: "p1", launch: "claimed" as const } : webUpdateTarget(startedAt);
    expect(beginUpdateProgress(home, target, startedAt)).toBe(true);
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

  it("S-315: a chat /update that claimed (its chat target marked claimed) selects Phase 2 with its key, the same as a web press", async () => {
    const { home, claim, launch } = launched(true);
    const port = await launchingFleet(home, "tok", () => launch, () => claim);
    expect((await phaseFor(port, launch.key)).choice).toEqual({ phase: 2, why: "both versions speak the update transaction" });
    expect((await phaseFor(port, undefined)).choice).toMatchObject({ phase: 1 });
  });

  it("the exemption holds only for that launch: a released claim, another launch's marker, a held lock or an open journal still refuse", async () => {
    const released = launched();
    expect((await phaseFor(await launchingFleet(released.home, "tok", () => released.launch, () => null), released.launch.key)).choice).toMatchObject({ phase: 1 });
    const other = launched();
    const stale = { ...other.launch, markerStartedAt: other.launch.markerStartedAt - 1 };      // a marker that isn't this launch's
    expect((await phaseFor(await launchingFleet(other.home, "tok", () => stale, () => other.claim), other.launch.key)).choice).toMatchObject({ phase: 1 });
    for (const host of [{ lock: { state: "live" as const, pid: 4_200_025 } }, { journal: "open" as const }]) {
      const l = launched();
      const port = await launchingFleet(l.home, "tok", () => l.launch, () => l.claim, host);
      const { r, choice } = await phaseFor(port, l.launch.key);
      expect([r.source === "fleet" && r.preflight.checks.find(c => c.id === "P8")?.code, "phase" in choice ? choice.phase : choice], JSON.stringify(host)).toEqual(["update-running", 1]);
    }
  });

  it("the fleet hands the key to its updater only, in the environment; the updater reads it once and passes it on to nothing", () => {
    const fm = readFileSync(join(process.cwd(), "src", "fleet-manager.ts"), "utf8");
    expect(fm).toMatch(/env: \{ \.\.\.withOrigin\(origin\), \.\.\.\(own \? \{ \[UPDATE_LAUNCH_KEY_ENV\]: own\.key \} : \{\}\), \.\.\.\(claim && !claim\.receiptless \? \{\} : \{ \[UPDATE_CHAT_LAUNCH_ENV\]: "1" \}\),\n(?:[^\n]*\n){3}\s*\.\.\.\(own \? \{ \[UPDATE_LAUNCH_RECEIPT_ENV\]: String\(own\.markerStartedAt\) \} : \{\}\),\n\s*\.\.\.\(goBack && own \? \{ \[GO_BACK_SET_ASIDE_ENV\]: JSON\.stringify\(goBack\.setAside\) \} : \{\}\),\n[^\n]*\n\s*\.\.\.\(kind === "press" \? \{\} : \{ \[UPDATE_WAIT_IDLE_ENV\]: "1" \}\) \}/);
    expect(fm).toMatch(/ownLaunchMarker\(req\.headers\["x-agend-update-launch"\], this\.updateLaunch, this\.webUpdateOwned\)/);
    const cli = readFileSync(join(process.cwd(), "src", "cli.ts"), "utf8");
    expect(cli).not.toContain("AGEND_UPDATE_LAUNCH_KEY");                                       // read nowhere else
    expect(cli).not.toContain("AGEND_UPDATE_CHAT_LAUNCH");
    expect(cli).not.toContain("AGEND_UPDATE_WAIT_IDLE");
    // Prism #5177 round 5: the home-lock token travels beside the key (its own row in the lock model).
    expect(cli).toContain("sel.askFleetPreflight(port, token, target, fetch, 120_000, UPDATE_LAUNCH.key, heldHome?.token)");
  });
});

// Prism #4854 r2: three boundaries of the launch key.
describe("S-252 (Prism #4854 r2): the key is bound at the launch, leaves the environment first, and chat launches get none", () => {
  const home = () => { const h = mkdtempSync(join(tmpdir(), "agend-s252-bind-")); cleanup.push(() => rmSync(h, { recursive: true, force: true })); return h; };
  const snap = (h: string, claim: { startedAt: number } | null) => ({ claim, marker: launchMarkerOf(readUpdateProgress(h)) });
  const SELF = process.pid;                                                                    // the fleet: beginUpdateProgress writes its pid
  const key = () => "k".repeat(32);

  it("a claimed launch: its claim and its own marker, unchanged from entry to spawn, get the key (through the real marker)", () => {
    const h = home(); const startedAt = Date.now(); const claim = { startedAt };
    beginUpdateProgress(h, webUpdateTarget(startedAt), startedAt); setUpdateProgressStage(h, "preparing", { version: "2.5.1" });
    const atEntry = snap(h, claim);
    expect(boundLaunch(atEntry, snap(h, claim), SELF, key)).toEqual({ key: key(), claim, markerStartedAt: startedAt });
  });

  it("another update's marker written between entry and spawn is never exempted; nor a marker that wasn't the claim's at entry, or a claim replaced", () => {
    const h = home(); const startedAt = Date.now() - 5000; const claim = { startedAt };
    beginUpdateProgress(h, webUpdateTarget(startedAt), startedAt);
    const atEntry = snap(h, claim);
    beginUpdateProgress(h, webUpdateTarget(startedAt + 1234), startedAt + 1234);               // replaced before the spawn
    expect(boundLaunch(atEntry, snap(h, claim), SELF, key)).toBeNull();
    expect(boundLaunch(snap(h, claim), snap(h, claim), SELF, key)).toBeNull();                       // on disk at entry already: not the claim's
    const mk = (t: number) => ({ startedAt: t, pid: SELF, stage: "preparing", web: true });
    expect(boundLaunch({ claim, marker: mk(startedAt + 1234) }, { claim, marker: mk(startedAt) }, SELF, key)).toBeNull();   // put back by spawn: still not
    const h2 = home(); beginUpdateProgress(h2, webUpdateTarget(startedAt), startedAt);
    expect(boundLaunch(snap(h2, claim), snap(h2, { startedAt }), SELF, key)).toBeNull();              // another claim object, same time
    expect(boundLaunch(snap(h2, claim), snap(h2, null), SELF, key)).toBeNull();                       // released before the spawn
  });

  // Prism #4854 r3 (1): markUpdateInProgress keeps startedAt but writes its own pid — another updater took the marker over.
  it("a marker taken over by another updater (same startedAt, its pid) or moved on from preparing is never the launch's own", async () => {
    const h = home(); const startedAt = Date.now(); const claim = { startedAt };
    beginUpdateProgress(h, webUpdateTarget(startedAt), startedAt); setUpdateProgressStage(h, "preparing", { version: "2.5.1" });
    const atEntry = snap(h, claim);
    markUpdateInProgress(h, Date.now(), 4_200_027);                                              // the real takeover
    expect(readUpdateProgress(h)?.startedAt).toBe(startedAt);
    expect(boundLaunch(atEntry, snap(h, claim), SELF, key)).toBeNull();
    const h2 = home(); beginUpdateProgress(h2, webUpdateTarget(startedAt), startedAt); setUpdateProgressStage(h2, "preparing", {});
    const entry2 = snap(h2, claim); setUpdateProgressStage(h2, "stopping", {});
    expect(boundLaunch(entry2, snap(h2, claim), SELF, key)).toBeNull();
    // A chat target with the claim's startedAt (written by the fleet, preparing) is not a claimed launch's marker.
    const h3 = home(); beginUpdateProgress(h3, { adapterId: "discord", chatId: "c", messageId: "m" }, startedAt);
    expect(snap(h3, claim).marker).toMatchObject({ startedAt, pid: SELF, stage: "preparing", web: false });
    expect(boundLaunch(snap(h3, claim), snap(h3, claim), SELF, key)).toBeNull();
  });

  it("…and P8 through the selection path: a key issued earlier no longer exempts a marker another updater took over", async () => {
    const h = home(); const startedAt = Date.now(); const claim = { startedAt };
    beginUpdateProgress(h, webUpdateTarget(startedAt), startedAt); setUpdateProgressStage(h, "preparing", { version: "2.5.1" });
    const launch: OwnLaunch = { key: key(), claim, markerStartedAt: startedAt };
    const d = { env: {}, pid: SELF, exists: async () => false, lockHolder: () => ({ state: "free" }), journalState: () => "none",
      updateInProgress: (x: string) => isUpdateInProgress(x), updateMarker: (x: string) => launchMarkerOf(readUpdateProgress(x)) } as unknown as HostDeps;
    const others: PreflightCheck[] = (["P1", "P2", "P3", "P4", "P5", "P6", "P7", "P9", "P10"] as const).map(id => ({ id, ok: true }));
    const phase = async () => selectUpdatePhase({ ...ready, preflightClass: summarize([...others,
      await checkQuiet(d, h, null, false, ownLaunchMarker(key(), launch, claim) ?? undefined)], 1).class });
    expect(await phase()).toMatchObject({ phase: 2 });                                         // control: its own marker
    markUpdateInProgress(h, Date.now(), 4_200_027);
    expect(await phase()).toMatchObject({ phase: 1 });
  });

  it("an unclaimed chat /update (S-315: the machine was busy, or no progress message) gets no key and is marked a chat launch, Phase 1 even with no marker", async () => {
    const h = home();
    beginUpdateProgress(h, { adapterId: "discord", chatId: "c1", threadId: "t1", messageId: "m1" });
    expect(boundLaunch(snap(h, null), snap(h, null), SELF, key)).toBeNull();
    // A concurrent web launch's claim and untouched marker are no chat launch's: the claim is the caller's, passed in.
    const w = home(); const startedAt = Date.now(); const web = { startedAt };
    beginUpdateProgress(w, webUpdateTarget(startedAt), startedAt); setUpdateProgressStage(w, "preparing", {});
    expect(boundLaunch(snap(w, null), snap(w, web), SELF, key)).toBeNull();
    // The mark, and the key, leave the environment together.
    const env: NodeJS.ProcessEnv = { [UPDATE_CHAT_LAUNCH_ENV]: "1", [UPDATE_LAUNCH_KEY_ENV]: "z".repeat(32) };
    expect(takeUpdateLaunch(env)).toEqual({ key: "z".repeat(32), chat: true });
    expect(env).toEqual({});
    expect(takeUpdateLaunch({})).toEqual({ key: undefined, chat: false });
    // The source (S-315): every chat /update goes through launchChatUpdate, which claims only a free machine (checked
    // synchronously with the claim) and otherwise passes null; claimed callers pass their own claim; an unclaimed chat
    // launch never replaces the claimed launch's record; agend update asks nothing for a chat launch (marker or not).
    const fm = readFileSync(join(process.cwd(), "src", "fleet-manager.ts"), "utf8");
    expect(fm).toContain("await this.launchChatUpdate(`slash /update by ${adapterId}:${data.userId}`,");
    expect(fm).toContain("await this.launchChatUpdate(`hub-recommended /update by ${adapterId}:${by}`,");
    // Prism #5000: busy (any claim or an update in progress) starts nothing; only a free machine with no message is unclaimed.
    expect(fm).toContain("return !!this.webUpdateOwned || isUpdateInProgress(this.dataDir);");
    const chat = fm.slice(fm.indexOf("  async launchChatUpdate("), fm.indexOf("  /** S-315: a chat /update's own message says"));
    expect(chat.indexOf("if (this.chatUpdateBusy()) {")).toBeGreaterThan(0);
    // Prism #5000 r2: with no message it still holds the machine (receiptless: no key, a chat launch), then the claim.
    expect(chat.indexOf("if (this.chatUpdateBusy()) {")).toBeLessThan(chat.indexOf("if (!place) {"));
    expect(chat.indexOf("if (!place) {")).toBeLessThan(chat.indexOf("const held = { startedAt: Date.now(), chat: true as const, receiptless: true as const };\n      this.webUpdateOwned = held;"));
    expect(chat).toContain("await this.launchInstalledUpdate(origin, held, () => this.webUpdateOwned === held && stillAllowed(), pin);");
    expect(chat.indexOf("this.webUpdateOwned = held;")).toBeLessThan(chat.indexOf("this.webUpdateOwned = claim;"));
    expect(fm).toContain("const own = claim && !claim.receiptless ? boundLaunch(");
    expect(fm.match(/this\.launchInstalledUpdate\(origin, null,/g)).toBeNull();
    // A claimed chat launch's failures and lost receipt are its own (Prism #5000 P2-2).
    expect(fm).toContain("const fail = claim?.receiptless ? (message: string) => { this.logger.warn(");
    expect(fm).toContain(": (goBack || claim?.chat) && claim ? (message: string) => {");
    expect(fm).toContain("if ((goBack || (claim?.chat && !claim.receiptless)) && !own) {");
    expect(fm).toContain("const child = await this.launchInstalledUpdate(origin, claim, () => this.webUpdateOwned === claim && stillAllowed(), pin);");
    expect(fm).toContain("this.launchInstalledUpdate(input.origin, claim,");
    expect(fm).toContain("this.launchInstalledUpdate(origin, claim, () =>");
    expect(fm).toContain("this.launchInstalledUpdate(`web go-back by ${person}`, claim,");   // S-327 PR B: a web Go back carries the claim
    expect(fm.match(/this\.launchInstalledUpdate\(/g)).toHaveLength(5);
    expect(fm).toMatch(/const atEntry = \{ claim, marker: launchMarkerOf\(readUpdateProgress\(this\.dataDir\)\) \};\n[^\n]*\n\s*const refused = await this\.updatePreflightGate\(kind === "unattended" \? "unattended" : "press"\);/);
    expect(fm).toMatch(/const own = claim && !claim\.receiptless \? boundLaunch\(atEntry, \{ claim: this\.webUpdateOwned, marker: launchMarkerOf\(readUpdateProgress\(this\.dataDir\)\) \},\s*process\.pid,/);
    expect(fm).toContain("if (claim) this.updateLaunch = own;");
    // Typed /update launches through the fleet: no spawn, no key or chat mark of its own.
    const tc = readFileSync(join(process.cwd(), "src", "topic-commands.ts"), "utf8");
    expect(tc).not.toContain("LAUNCH_KEY");
    expect(tc).not.toContain("UPDATE_CHAT_LAUNCH_ENV");
    expect(tc).toContain("await this.ctx.launchChatUpdate(`command /update by ${msg.adapterId}:${msg.userId}`, place, allowed);");
    const cli = readFileSync(join(process.cwd(), "src", "cli.ts"), "utf8");
    expect(cli).toContain("if (switchedOn && targetVersion && !UPDATE_LAUNCH.chat) {");
  });

  it("agend update takes the key out of its environment before anything runs: a child it starts afterwards never sees it", async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, [UPDATE_LAUNCH_KEY_ENV]: "s".repeat(32), [UPDATE_CHAT_LAUNCH_ENV]: "1" };
    expect(takeUpdateLaunch(env)).toEqual({ key: "s".repeat(32), chat: true });
    const seen = await new Promise<string>((resolve, reject) => {
      const c = spawn(process.execPath, ["-e", `process.stdout.write(String(process.env.${UPDATE_LAUNCH_KEY_ENV}) + String(process.env.${UPDATE_CHAT_LAUNCH_ENV}))`], { env });
      let out = ""; c.stdout.on("data", b => { out += b; }); c.on("error", reject); c.on("close", () => resolve(out));
    });
    expect(seen).toBe("undefinedundefined");
    // The ordering: in cli.ts it is the first statement after the imports — before DATA_DIR, the preAction hooks
    // (start-failure's subprocesses), npm config/ping/view, and --resolve/--recover's early return.
    const cli = readFileSync(join(process.cwd(), "src", "cli.ts"), "utf8");
    const take = cli.indexOf("const UPDATE_LAUNCH = takeUpdateLaunch();");
    expect(take).toBeGreaterThan(cli.lastIndexOf("\nimport "));
    const between = cli.slice(cli.indexOf("\n", cli.lastIndexOf("\nimport ") + 1), take);
    expect(between.split("\n").filter(l => l.trim() && !l.trim().startsWith("//"))).toEqual([]);
    expect(take).toBeLessThan(cli.indexOf("program.hook(\"preAction\""));
  });
});
