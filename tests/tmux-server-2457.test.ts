/**
 * M-2457 PR C §6 rule 2 (docs/design/bundled-tmux.md): the bundled tmux's server across a pin change. A server still
 * on the socket is kept when it is the recorded one from this same binary, ended by its RECORDED client when it is the
 * recorded one from another pin, ended by pid only when that pid is provably the recorded server, and otherwise the
 * fleet is held with nothing killed. Every end waits for a positive exit (pid gone AND the socket refusing).
 * Isolation: temp dirs; the real-tmux case runs on a private agend-test- socket.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type DecideInputs, type ServerProbes, type ServerRecord, decideServer, holdMessage, pruneCopies, readServerRecord, realProbes,
  reconcileServer, recordServer, sha256File, socketPath, unreachableHoldMessage, writeServerRecord,
} from "../src/tmux-server.js";

import { dropFreshServerWindowIds, readJournal, tagWindowId } from "../src/tmux-legacy.js";

const roots: string[] = [];
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "agend-tmuxsrv-")); roots.push(d); return d; };
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

const SHA_A = "a".repeat(64), SHA_B = "b".repeat(64);
const REC: ServerRecord = { socket: "agend", binary: "/h/tmux/3.8-aaaaaaaaaaaa/bin/tmux", version: "3.8", sha256: SHA_A, serverPid: 4242, serverStart: 1_800_000_000 };
const base: DecideInputs = { socket: "agend", current: { binary: REC.binary, sha256: SHA_A }, alive: true, record: REC,
  recordedClientIntact: true, facts: { version: "3.8", pid: 4242, start: 1_800_000_000 }, recordedPidOurs: true, recordedPidMayBeLive: true };

describe("decideServer (pure)", () => {
  it.each<[string, Partial<DecideInputs>, string]>([
    ["no server on the socket", { alive: false, record: null }, "fresh"],
    ["the recorded server, from this same binary", {}, "same"],
    ["the recorded server, from another pin", { current: { binary: "/h/tmux/3.9-bbbbbbbbbbbb/bin/tmux", sha256: SHA_B } }, "handover"],
    ["no record, pid unknown", { record: null, recordedPidOurs: false }, "hold"],
    ["the recorded client gone, the pid provably ours", { recordedClientIntact: false, facts: null }, "pid-fallback"],
    ["the recorded client gone, the pid not ours", { recordedClientIntact: false, facts: null, recordedPidOurs: false }, "hold"],
    ["the server does not answer its own client (protocol)", { facts: { error: "protocol version mismatch" }, recordedPidOurs: false }, "hold"],
    ["another server than the recorded one", { facts: { version: "3.8", pid: 999, start: 1 }, recordedPidOurs: false }, "hold"],
    ["the record names another socket", { record: { ...REC, socket: "agend-1a2b3c" } }, "hold"],
  ])("%s → %s", (_why, over, kind) => {
    expect(decideServer({ ...base, ...over }).kind).toBe(kind);
  });

  it("a handover names the recorded client, never this start's", () => {
    expect(decideServer({ ...base, current: { binary: "/new/tmux", sha256: SHA_B } })).toEqual({ kind: "handover", client: REC.binary, pid: 4242 });
  });
});

/** Fake probes: a server that is alive until `exitsAfter` waits after the end request (Infinity = never). */
function fakes(o: { alive?: boolean; facts?: string | Error; proc?: { start: number | null; exe: string | null; uid?: number | null; signalDenied?: boolean } | null; exitsAfter?: number;
  selfUid?: number | null; bootId?: string | null } = {}) {
  const calls: string[] = [];
  let ended = false, polls = 0, t = 0;
  const gone = () => ended && polls >= (o.exitsAfter ?? 1);
  const p: ServerProbes = {
    async accepts() { return (o.alive ?? true) && !gone(); },
    async run(bin, args) {
      calls.push(`${bin} ${args.join(" ")}`);
      if (args.includes("kill-server")) { ended = true; return ""; }
      if (o.facts instanceof Error) throw o.facts;
      return o.facts ?? "3.8 4242 1800000000";
    },
    async proc() { return gone() || o.proc === null ? null : o.proc ?? { start: REC.serverStart, exe: REC.binary }; },
    kill(pid, sig) { calls.push(`kill ${sig} ${pid}`); ended = true; },
    async sleep(ms) { t += ms; if (ended) polls++; },
    now: () => t,
    ...("selfUid" in o ? { selfUid: () => o.selfUid ?? null } : {}),
    ...("bootId" in o ? { bootId: () => o.bootId ?? null } : {}),
  };
  return { p, calls };
}

/** A home whose record names a real file (so the recorded client is intact), and a different current binary. */
function home(opts: { record?: boolean; client?: "intact" | "changed" | "gone" } = {}) {
  const h = scratch();
  const bin = join(h, "tmux", "3.8-aaaaaaaaaaaa", "bin", "tmux");
  mkdirSync(join(h, "tmux", "3.8-aaaaaaaaaaaa", "bin"), { recursive: true });
  writeFileSync(bin, "#!/bin/sh\n"); chmodSync(bin, 0o755);
  const rec = { ...REC, binary: bin, sha256: sha256File(bin) };
  if (opts.record !== false) writeServerRecord(h, rec);
  if (opts.client === "changed") writeFileSync(bin, "#!/bin/sh\necho changed\n");
  if (opts.client === "gone") rmSync(bin);
  return { h, rec, next: { binary: join(h, "tmux", "3.9-bbbbbbbbbbbb", "bin", "tmux"), sha256: SHA_B } };
}

describe("reconcileServer: the actions", () => {
  it("a pin change: kill-server from the RECORDED client, then a positive exit → go ahead", async () => {
    const { h, rec, next } = home();
    const { p, calls } = fakes({ exitsAfter: 3 });
    expect(await reconcileServer({ agendHome: h, socket: "agend", current: next, probes: p })).toBeNull();
    expect(calls).toEqual([`${rec.binary} -L agend display-message -p #{version} #{pid} #{start_time}`, `${rec.binary} -L agend kill-server`]);
  });

  it("the same server from this binary is kept: nothing ended", async () => {
    const { h, rec } = home();
    const { p, calls } = fakes();
    expect(await reconcileServer({
      agendHome: h, socket: "agend", current: { binary: rec.binary, sha256: rec.sha256 }, probes: p,
      onFreshServer: () => { throw Error("a retained server must keep its addresses"); },
    })).toBeNull();
    expect(calls.some(c => c.includes("kill"))).toBe(false);
  });

  it("a server that does not exit in time holds the fleet (no instance starts on top of it)", async () => {
    const { h, next } = home();
    const { p } = fakes({ exitsAfter: Infinity });
    expect(await reconcileServer({ agendHome: h, socket: "agend", current: next, probes: p }))
      .toBe(holdMessage("it did not exit after kill-server from its own tmux"));
  });

  it("the recorded client changed: SIGTERM to the recorded pid only when it is provably that server", async () => {
    const { h, rec, next } = home({ client: "changed" });
    const ours = fakes({ proc: { start: REC.serverStart + 1, exe: rec.binary } });   // tmux's start_time vs the OS's: ±2 s
    expect(await reconcileServer({ agendHome: h, socket: "agend", current: next, probes: ours.p })).toBeNull();
    expect(ours.calls).toEqual(["kill SIGTERM 4242"]);
    // Started at another time (a reused pid): held, nothing killed.
    const reused = fakes({ proc: { start: REC.serverStart + 60, exe: "/somewhere/else" } });
    const hold = await reconcileServer({ agendHome: h, socket: "agend", current: next, probes: reused.p });
    expect(hold).toMatch(/can't be verified: the tmux that started it .* is missing or changed/);
    expect(reused.calls).toEqual([]);
  });

  it("a positive exit needs BOTH the pid gone and the socket refusing (a socket still answering holds)", async () => {
    const { waitServerGone } = await import("../src/tmux-server.js");
    const { p } = fakes({ proc: null });                 // the pid is gone at once...
    expect(await waitServerGone(p, 4242, "/x", 1000)).toBe(false);   // ...but the socket keeps answering
  });

  it("the pid fallback needs the recorded start time too: a reused pid running the same binary is not ours", async () => {
    const { h, rec, next } = home({ client: "changed" });
    const reused = fakes({ proc: { start: REC.serverStart + 60, exe: rec.binary } });
    expect(await reconcileServer({ agendHome: h, socket: "agend", current: next, probes: reused.p })).toMatch(/can't be verified/);
    expect(reused.calls).toEqual([]);
  });

  it("the pid fallback needs the recorded binary too: the recorded pid and start time running another program is not ours", async () => {
    const { h, next } = home({ client: "changed" });
    const other = fakes({ proc: { start: REC.serverStart, exe: "/usr/bin/something-else" } });
    expect(await reconcileServer({ agendHome: h, socket: "agend", current: next, probes: other.p })).toMatch(/can't be verified/);
    expect(other.calls).toEqual([]);
  });

  it("no record at all: held, nothing run or killed", async () => {
    const { h, next } = home({ record: false });
    const { p, calls } = fakes();
    expect(await reconcileServer({ agendHome: h, socket: "agend", current: next, probes: p })).toBe(holdMessage("no record of the server AgEnD started"));
    expect(calls).toEqual([]);
  });

  it("holds a missing socket with a surviving or unidentified process, without signalling it", async () => {
    const { h, rec, next } = home();
    for (const proc of [{ start: rec.serverStart, exe: rec.binary }, { start: null, exe: null },
      { start: null, exe: "tmux" }, { start: rec.serverStart + 2, exe: null }]) {
      const { p, calls } = fakes({ alive: false, proc });
      expect(await reconcileServer({ agendHome: h, socket: rec.socket, current: next, probes: p })).toBe(unreachableHoldMessage(rec.serverPid, join(h, "tmux", "server.json")));
      expect(calls).toEqual([]);
      expect(readServerRecord(h)).toEqual(rec);
    }
  });

  it("allows startup without signalling a recycled PID when the socket is gone", async () => {
    const { h, rec, next } = home();
    const { p, calls } = fakes({ alive: false, proc: { start: rec.serverStart + 60, exe: null } });
    expect(await reconcileServer({ agendHome: h, socket: rec.socket, current: next, probes: p })).toBeNull();
    expect(calls).toEqual([]);
  });

  it("recognizes a positively different executable when the start time is unreadable", async () => {
    const { h, rec, next } = home();
    const other = join(h, "other-program");
    writeFileSync(other, "");
    const { p, calls } = fakes({ alive: false, proc: { start: null, exe: other } });
    expect(await reconcileServer({ agendHome: h, socket: rec.socket, current: next, probes: p })).toBeNull();
    expect(calls).toEqual([]);
  });

  it("M-4261: drops every old server id before startup and preserves legacy migration state", async () => {
    const { h, next } = home(), root = join(h, "instances");
    for (const name of ["agent-a", "agent-b", "legacy"]) {
      const dir = join(root, name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "window-id"), "@21");
      if (name !== "legacy") tagWindowId(dir, "agend", "@21");
      writeFileSync(join(dir, "session-id"), "keep");
    }
    const { p } = fakes({ alive: false, proc: null });
    expect(await reconcileServer({
      agendHome: h, socket: "agend", current: next, probes: p,
      onFreshServer: () => dropFreshServerWindowIds(h, root, "agend"),
    })).toBeNull();
    for (const name of ["agent-a", "agent-b", "legacy"]) {
      expect(existsSync(join(root, name, "window-id"))).toBe(false);
      expect(existsSync(join(root, name, "window-id.socket"))).toBe(false);
      expect(readFileSync(join(root, name, "session-id"), "utf8")).toBe("keep");
    }
    expect(readJournal(h).pending).toEqual({ legacy: "@21" });
  });

  it("a missing socket and a gone recorded process permit a fresh start", async () => {
    const { h, next } = home();
    const { p, calls } = fakes({ alive: false, proc: null });
    expect(await reconcileServer({ agendHome: h, socket: "agend", current: next, probes: p })).toBeNull();
    expect(calls).toEqual([]);
  });
});

describe("M-4406 (#5134): a recorded pid reused after a reboot never holds the fleet", () => {
  const BOOT_A = "11111111-2222-4333-8444-555555555555", BOOT_B = "99999999-8888-4777-8666-555555555555";
  const ME = 1000;
  const hidden = { start: null, exe: null };                       // ProcSubset=pid / EPERM: identity unreadable

  it("socket gone, the pid owned by another user: a fresh start, nothing signalled", async () => {
    const { h, rec, next } = home();
    const { p, calls } = fakes({ alive: false, selfUid: ME, proc: { ...hidden, uid: 0 } });
    let fresh = 0;
    expect(await reconcileServer({ agendHome: h, socket: rec.socket, current: next, probes: p, onFreshServer: () => fresh++ })).toBeNull();
    expect([fresh, calls]).toEqual([1, []]);
  });

  it("socket gone, signal 0 refused (EPERM) with the uid hidden: still held (EPERM only takes the pid fallback away)", async () => {
    const { h, rec, next } = home();
    for (const selfUid of [ME, 0]) {
      const { p, calls } = fakes({ alive: false, selfUid, proc: { ...hidden, uid: null, signalDenied: true } });
      expect(await reconcileServer({ agendHome: h, socket: rec.socket, current: next, probes: p })).toBe(unreachableHoldMessage(rec.serverPid, join(h, "tmux", "server.json")));
      expect(calls).toEqual([]);
    }
  });

  it("Prism #5136: socket gone, EPERM, owner unknown, but a start proven different → fresh (EPERM never adds a hold)", async () => {
    const { h, rec, next } = home();
    const { p, calls } = fakes({ alive: false, selfUid: ME, proc: { start: rec.serverStart + 600, exe: null, uid: null, signalDenied: true } });
    expect(await reconcileServer({ agendHome: h, socket: rec.socket, current: next, probes: p })).toBeNull();
    expect(calls).toEqual([]);
  });

  it("socket gone, the pid ours by uid but its start unknown: held as today, with the way out named", async () => {
    const { h, rec, next } = home();
    const { p, calls } = fakes({ alive: false, selfUid: ME, proc: { ...hidden, uid: ME } });
    const held = await reconcileServer({ agendHome: h, socket: rec.socket, current: next, probes: p });
    expect(held).toBe(unreachableHoldMessage(rec.serverPid, join(h, "tmux", "server.json")));
    expect(held).toContain(`process ${rec.serverPid}`);
    expect(held).toContain(`delete ${join(h, "tmux", "server.json")}`);
    expect(calls).toEqual([]);
  });

  it.each<[string, string | undefined, string | null, "fresh" | "hold"]>([
    ["a different boot id: that server cannot have outlived its boot", BOOT_A, BOOT_B, "fresh"],
    ["the same boot id: today's rule (held)", BOOT_A, BOOT_A, "hold"],
    ["no boot id in the record (an older AgEnD wrote it): today's rule", undefined, BOOT_B, "hold"],
    ["the current boot id unreadable: today's rule", BOOT_A, null, "hold"],
    ["a malformed recorded boot id is ignored: today's rule", "not-a-boot-id", BOOT_B, "hold"],
    // Prism #5136 P3: a non-string boot id (RegExp.test would coerce ["<the current id>"] to it) is no boot id.
    ["a recorded boot id that is not a string is ignored: today's rule", [BOOT_B] as unknown as string, BOOT_B, "hold"],
  ])("socket gone, the pid unidentifiable; %s", async (_why, recorded, current, outcome) => {
    const { h, rec, next } = home();
    writeServerRecord(h, { ...rec, ...(recorded ? { bootId: recorded } : {}) });
    const { p, calls } = fakes({ alive: false, selfUid: ME, bootId: current, proc: hidden });
    const r = await reconcileServer({ agendHome: h, socket: rec.socket, current: next, probes: p });
    expect(r === null ? "fresh" : "hold").toBe(outcome);
    expect(calls).toEqual([]);
  });

  it("a live socket never takes the pid fallback on a foreign owner or another boot: held, nothing signalled", async () => {
    const { h, rec, next } = home({ client: "changed" });
    writeServerRecord(h, { ...readServerRecord(h)!, bootId: BOOT_A });
    // The pid's start and executable match the record (it would be "ours"), but the owner or the boot says otherwise.
    for (const over of [{ selfUid: ME, proc: { start: REC.serverStart, exe: rec.binary, uid: 0 } },
      { selfUid: ME, proc: { start: REC.serverStart, exe: rec.binary, signalDenied: true } },
      // Prism #5136: root gets no exemption (CAP_KILL is checked in the target's user namespace).
      { selfUid: 0, proc: { start: REC.serverStart, exe: rec.binary, uid: 0, signalDenied: true } },
      { selfUid: ME, bootId: BOOT_B, proc: { start: REC.serverStart, exe: rec.binary, uid: ME } }]) {
      const { p, calls } = fakes(over);
      expect(await reconcileServer({ agendHome: h, socket: rec.socket, current: next, probes: p })).toMatch(/can't be verified/);
      expect(calls).toEqual([]);
    }
    // Control: same owner, same boot → the fallback as before.
    const ours = fakes({ selfUid: ME, bootId: BOOT_A, proc: { start: REC.serverStart, exe: rec.binary, uid: ME } });
    expect(await reconcileServer({ agendHome: h, socket: rec.socket, current: next, probes: ours.p })).toBeNull();
    expect(ours.calls).toEqual(["kill SIGTERM 4242"]);
  });

  it("recordServer stores the boot id it can read, and none it cannot", async () => {
    const h = scratch();
    const read = fakes({ bootId: BOOT_A });
    expect((await recordServer({ agendHome: h, socket: "agend", current: { binary: REC.binary, sha256: SHA_A }, version: "", probes: read.p }))?.bootId).toBe(BOOT_A);
    expect(readServerRecord(h)?.bootId).toBe(BOOT_A);
    const none = fakes({ bootId: null });
    const rec = await recordServer({ agendHome: h, socket: "agend", current: { binary: REC.binary, sha256: SHA_A }, version: "", probes: none.p });
    expect(rec && "bootId" in rec).toBe(false);
  });

  it("the real probes read this process's uid, the pid's owner and the kernel's boot id (Linux)", async () => {
    if (process.platform !== "linux") return;
    const self = await realProbes.proc(process.pid);
    expect(self?.uid).toBe(process.getuid!());
    expect(self?.signalDenied).toBe(false);
    expect(realProbes.selfUid!()).toBe(process.getuid!());
    expect(realProbes.bootId!()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });
});

describe("the record and the copies", () => {
  it("a malformed record is no record", () => {
    const h = scratch();
    mkdirSync(join(h, "tmux"), { recursive: true });
    for (const bad of ["{", JSON.stringify({ ...REC, sha256: "x" }), JSON.stringify({ ...REC, serverPid: 1 })]) {
      writeFileSync(join(h, "tmux", "server.json"), bad);
      expect(readServerRecord(h)).toBeNull();
    }
  });

  it("prunes copies that neither this start nor the record names; keeps both, and anything else in the folder", () => {
    const h = scratch();
    for (const n of ["3.6a-111111111111", "3.8-aaaaaaaaaaaa", "3.9-bbbbbbbbbbbb", "3.7b-222222222222"]) mkdirSync(join(h, "tmux", n, "bin"), { recursive: true });
    writeFileSync(join(h, "tmux", "agend-tmux.conf"), "x");
    const removed = pruneCopies(h, [join(h, "tmux", "3.9-bbbbbbbbbbbb", "bin", "tmux"), join(h, "tmux", "3.8-aaaaaaaaaaaa", "bin", "tmux")]);
    expect(removed.sort()).toEqual(["3.6a-111111111111", "3.7b-222222222222"]);
    expect(["3.8-aaaaaaaaaaaa", "3.9-bbbbbbbbbbbb", "agend-tmux.conf"].every(n => existsSync(join(h, "tmux", n)))).toBe(true);
  });
});

const TMUX = (() => { try { return execFileSync("sh", ["-c", "command -v tmux"], { encoding: "utf8" }).trim() || null; } catch { return null; } })();

describe.skipIf(!TMUX)("a real handover on a private socket", () => {
  it("records the server, then a pin change ends it through the recorded client with a positive exit", async () => {
    const h = scratch();
    const socket = `agend-test-srv-${process.pid}`;
    execFileSync(TMUX!, ["-L", socket, "-f", "/dev/null", "new-session", "-d", "-s", "srv", "sleep 600"]);
    try {
      const current = { binary: TMUX!, sha256: sha256File(TMUX!) };
      const rec = await recordServer({ agendHome: h, socket, current, version: "" });
      expect(rec).toMatchObject({ socket, binary: TMUX, sha256: current.sha256 });
      expect(readServerRecord(h)).toEqual(rec);
      expect(await realProbes.accepts(socketPath(socket))).toBe(true);
      // The same binary: kept.
      expect(await reconcileServer({ agendHome: h, socket, current })).toBeNull();
      expect(await realProbes.accepts(socketPath(socket))).toBe(true);
      // A new pin: ended by the recorded client; gone positively.
      expect(await reconcileServer({ agendHome: h, socket, current: { binary: "/new/pin/tmux", sha256: SHA_B } })).toBeNull();
      expect(await realProbes.accepts(socketPath(socket))).toBe(false);
      expect(await realProbes.proc(rec!.serverPid)).toBeNull();
    } finally {
      try { execFileSync(TMUX!, ["-L", socket, "kill-server"], { stdio: "ignore" }); } catch { /* gone */ }
    }
  });
});

describe("Needs-you: a tmux hold", () => {
  it("a fleet hold is one Settings-group line with the reason; an instance hold is that instance's", async () => {
    const { deriveNeedsYou } = await import("../src/needs-you.js");
    const items = deriveNeedsYou({ prompts: [], instances: [], deliveries: [], ownerOf: () => undefined,
      tmuxHolds: [{ instance: null, key: "server:1", detail: holdMessage("no record of the server AgEnD started"), since: 1 },
        { instance: "dev", key: "legacy:@3", detail: "An old tmux window for dev may still be running", since: 2 }] });
    expect(items.map(i => [i.id, i.type, i.instance, i.reason])).toEqual([
      ["tmux-hold:-:server:1", "config", "", "tmux_hold"], ["tmux-hold:dev:legacy:@3", "instance", "dev", "tmux_hold"]].sort((a, b) => (a[2]! < b[2]! ? -1 : 1)));
  });

  it("while held, TmuxManager creates no session (every way in is refused with the reason)", async () => {
    const { TmuxManager } = await import("../src/tmux-manager.js");
    TmuxManager.setHold("held for the test");
    try { await expect(TmuxManager.ensureSession("agend-test-held")).rejects.toThrow("held for the test"); }
    finally { TmuxManager.setHold(null); }
  });
});
