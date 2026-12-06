// M-4205: the writers' proof recognises the updater (and the runner and their helpers) by its start ticks and boot when
// recorded (install-lock's rule), else by the exact lstart text (no tolerance: Prism #4900). `ps -o lstart` is derived from the boot
// time, which moves when the wall clock steps (a WSL or VM resync moved it ~9 s on the #4897 systemd rig), so an exact
// lstart compare read a Go back's own updater, its cwd in the home (the fleet unit's WorkingDirectory), as a foreign
// writer at the restore's verify step: the go-back install (which restores the home) and the rollback both stopped.
import { createRequire } from "node:module";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { realHands, sameStart } from "../src/update-recovery/recover.js";

const BOOT = "0b0b0b0b-1111-4222-8333-444444444444";
const live = (o: { ticks?: string | null; boot?: string | null; text?: string | null; exists?: boolean } = {}) => ({
  exists: () => o.exists ?? true, processStart: () => o.text === undefined ? "Sun Dec  6 14:38:27 2026" : o.text,
  startTicks: () => o.ticks === undefined ? "77559238" : o.ticks, bootId: () => o.boot === undefined ? BOOT : o.boot,
});
const REC = { processStart: "Sun Dec  6 14:38:27 2026", startTicks: "77559238", bootId: BOOT };

describe("sameStart: install-lock's identity, not the lstart text alone", () => {
  it("with ticks: the same ticks in the same boot is the process whatever lstart now prints (a stepped clock)", () => {
    expect(sameStart(live({ text: "Sun Dec  6 14:38:18 2026" }))(1662, REC)).toBe(true);    // the clock stepped ~9 s
    expect(sameStart(live({ text: null }))(1662, REC)).toBe(true);                          // ps unreadable: ticks decide
  });
  it("with ticks: other ticks, another boot, or ticks/boot unreadable is never the same process, even with the exact text", () => {
    expect(sameStart(live({ ticks: "77559239" }))(1662, REC)).toBe(false);                  // a reused pid
    expect(sameStart(live({ boot: "0c0c0c0c-1111-4222-8333-444444444444" }))(1662, REC)).toBe(false);
    expect(sameStart(live({ ticks: null }))(1662, REC)).toBe(false);
    expect(sameStart(live({ boot: null }))(1662, REC)).toBe(false);
    expect(sameStart(live({ exists: false }))(1662, REC)).toBe(false);
  });
  it("without ticks (macOS, an older record): the exact lstart text only; 1 s off, unreadable or gone is not the same", () => {
    const text = { processStart: REC.processStart };
    expect(sameStart(live({ text: REC.processStart }))(1662, text)).toBe(true);
    expect(sameStart(live({ text: "Sun Dec  6 14:38:28 2026" }))(1662, text)).toBe(false);   // a replacement pid a second apart
    expect(sameStart(live({ text: "Sun Dec  6 14:38:30 2026" }))(1662, text)).toBe(false);
    expect(sameStart(live({ text: null }))(1662, text)).toBe(false);
    expect(sameStart(live({ exists: false }))(1662, text)).toBe(false);
  });
});

describe.runIf(process.platform === "linux")("the real hands' writers' proof (real /proc)", () => {
  const admission = createRequire(import.meta.url)("../launcher/install-admission.cjs") as {
    processStart(pid: number): string | null; startTicks(pid: number): string | null; bootId(): string | null };
  const kids: ChildProcess[] = [], dirs: string[] = [];
  afterEach(() => {
    for (const k of kids.splice(0)) { try { k.stdin?.end(); k.kill(); } catch { /* gone */ } }
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  /** The updater as the unit runs it: cwd in the home. */
  const inHome = async () => {
    const home = mkdtempSync(join(tmpdir(), "m4205-")); dirs.push(home);
    const k = spawn(process.execPath, ["-e", `process.stdout.write("ready\\n"); process.stdin.resume(); process.stdin.on("end", () => process.exit(0));`],
      { cwd: home, env: { PATH: process.env.PATH ?? "" }, stdio: ["pipe", "pipe", "inherit"] });
    kids.push(k);
    await new Promise(r => k.stdout!.once("data", r));
    return { home, pid: k.pid! };
  };
  /** Its start as the attempt records it, with the lstart text shifted by `s` seconds (a clock step since). */
  const recorded = (pid: number, s: number, ticks = true) => {
    const d = new Date(Date.parse(`${admission.processStart(pid)!} UTC`) + s * 1000), two = (n: number) => String(n).padStart(2, "0");
    // ps's own form under LC_ALL=C TZ=UTC: "Sun Dec  6 14:38:27 2026".
    const processStart = `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()]} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, " ")} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} ${d.getUTCFullYear()}`;
    return ticks ? { processStart, startTicks: admission.startTicks(pid)!, bootId: admission.bootId()! } : { processStart };
  };
  const proof = (home: string, pid: number, start: any) => realHands(home).proveWritersGone({ updater: { pid, start }, runner: null, helpers: [] });

  it("the updater, cwd in the home, recorded before a 9 s clock step: still exempt by its ticks (the #4897 rig's Go back)", async () => {
    const { home, pid } = await inHome();
    expect(proof(home, pid, recorded(pid, 9)), "exempt by ticks").toEqual({ ok: true });
  }, 30_000);

  it("the same process with other ticks is a writer (a reused pid is never exempt by its lstart text)", async () => {
    const { home, pid } = await inHome();
    const r = proof(home, pid, { ...recorded(pid, 0), startTicks: String(Number(admission.startTicks(pid)) + 1) });
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining(`pid ${pid}: its working directory is under the home`) });
  }, 30_000);

  it("without ticks: the exact text is exempt; 1 s or 9 s off is a writer (no tolerance for a text-only record)", async () => {
    const { home, pid } = await inHome();
    expect(proof(home, pid, recorded(pid, 0, false))).toEqual({ ok: true });
    expect(proof(home, pid, recorded(pid, 1, false))).toMatchObject({ ok: false, reason: expect.stringContaining(`pid ${pid}: its working directory is under the home`) });
    expect(proof(home, pid, recorded(pid, 9, false))).toMatchObject({ ok: false, reason: expect.stringContaining(`pid ${pid}:`) });
  }, 30_000);
});
