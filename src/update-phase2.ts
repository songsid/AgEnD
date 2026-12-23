/**
 * M-3770 slice 2.5, wiring part 5 (design update-wiring-m3770.md §2, §14): `agend update`'s Phase 2 — the update
 * transaction on a real host, once `selectUpdatePhase` chose it. This updater (the OLD install's):
 *   1. takes the three locks in order — home, prefix, service — and proves the install and its artifact tuple;
 *   2. opens the attempt with that identity and the running fleet as generation `old`;
 *   3. drives it with `runUpdate` and the real hands (update-hands, update-host);
 *   4. committed: refreshes the service definition from the committed install — after the terminal write, the service
 *      lock released first (the refresh takes it itself), before the home and prefix locks go (Fable) —
 *      a failure being a warning and a notice, never a rollback;
 *   5. releases the state lease and the locks in reverse.
 * Every effect is injected, so the whole sequence runs against a scratch home with stand-in fleets.
 */
import { linuxInstallRefusal } from "./linux-runtime-downgrade.js";
import { updateRequestContextMode, type UpdateRequestContextMode } from "./update-request-context.js";
import { unresolvedAttemptRefusal } from "./update-phase.js";
import { readBackLine, t, tForLocale } from "./locale.js";
import { readFleetLockRecord } from "./fleet-lock.js";
import { plistProgramArguments } from "./plist-args.js";
import { acquireHomeUpdateLock } from "./home-update-lock.js";
import { acquireInstallLock, type InstallLock, type InstallLockDeps } from "./install-lock.js";
import { identityOf, openingIdentity, ownershipDiff, type OwnedService } from "./install-ownership.js";
import { acquireServiceLock } from "./service-lock.js";
import type { Lease } from "./state-lease.js";
import { defaultJournalIo, newAttemptId, openAttempt, readAttemptRecord, readCurrent, type JournalIo, type LivenessDeps, type ProcessStartRecord } from "./update-journal.js";
import { runUpdate, type UpdateDeps, type UpdateResult } from "./update-forward.js";
import { barrierHand, commitHands, installHand, proveHand, refreshServiceDefinition, type InstallHandEnv, type RefreshOutcome } from "./update-hands.js";
import { drainHand, kitSources, liveHand, updaterManager, waitTakeover, type HostEnv } from "./update-host.js";
import { handedBack } from "./update-recovery/runner.js";
import { readGoBackOffer, runGoBack, type GoBackGuard } from "./update-goback.js";
import { forgetGoBackResult, keepGoBackResult } from "./update-goback-outcome.js";
import { createWriterBoundMarker, isUpdateInProgress, readUpdateProgress, updateMarkerState } from "./update-marker.js";
import { isOwnLaunchMarker, launchMarkerOf } from "./update-selection-preflight.js";
import type { InUse } from "./update-outside.js";

export interface Phase2Input {
  home: string;
  /** The exact target. */
  target: { name: string; version: string };
  /** The npm global prefix this install lives in (its realpath). */
  prefix: string;
  /** The attempt's service (systemd only in Phase 2), or null for a detached fleet. */
  service: OwnedService | null;
  /** The running (old) install's CLI entry, `<package>/dist/cli.js`: the kit's runner is bundled beside it. */
  cliEntry: string;
  /** M-5314: a person started it (typed, Update now, /update now): it doesn't wait for working agents. False: an idle or automatic one. */
  manual: boolean;
}

export interface Phase2Env {
  host: HostEnv;
  liveness: LivenessDeps;
  lockDeps: InstallLockDeps;
  /** This process: its pid and start (the attempt's updater). */
  self: { pid: number; start: ProcessStartRecord };
  hex8(): string;
  date(): Date;
  /** The install hand's process runner (npm exec), and the refresh's. */
  installEnv: Omit<InstallHandEnv, "readFile">;
  /** §4.4's writers proof, with this updater exempt. */
  proveWritersGone(): { ok: true } | { ok: false; reason: string };
  /** M-5321: why the service's stop would be for nothing (a program outside it uses the home); null: nothing is. */
  outsidePrograms?(unit: string, fleetPid: number): InUse | null;
  /** M-5321: the update goes ahead: called once, just before the running fleet is asked to hold its agents. */
  beforeHold?(): void;
  /** Abandon's hand-back wait (bounded) until `done()`. */
  waitHandedBack(done: () => boolean): boolean;
  takeLease?: Parameters<typeof drainHand>[2];
  /** The proof's bound (default 90 s; the rig's is shorter). */
  proveMs?: number;
  /**
   * S-261 gate (b), asked again under the home update lock (Prism #5177): S-230's persisted mode. Selection read it before
   * the idle wait; an On that committed since (its activation holds this same lock) must not see an attempt opened, with
   * or without an old fleet to refuse the barrier. Default: the real reader.
   */
  requestContextMode?(home: string): UpdateRequestContextMode;
  /**
   * Prism #5177: called once this update holds the home update lock and has found no attempt in the way and request-context
   * Off — the first point where its update record may be written (no other updater can be mid-update on this home then).
   */
  homeHeld?(): void;
  /**
   * Prism #5177 (rounds 3–5): the home update lock the caller already holds (taken at `agend update`'s start and kept till
   * it exits, so every shared record write happens under it). This update's own, never released here; for another install
   * prefix its record is retargeted in place (`retarget`: the same token, ownership never lapses). Refused: terminal.
   */
  heldHome?: { installPrefix: string | null; retarget(installPrefix: string): string | null };
  /**
   * The update receipt's stage (Fable part 5 (d)), in today's words: stopping (the old fleet), downloading (the
   * install), installed, starting (the trial, its proof and the commit — minutes, with the fleet's own hold notice).
   */
  progress?(stage: "stopping" | "downloading" | "installed" | "starting"): void;
  log(line: string): void;
  io?: JournalIo;
}

export type Phase2Result =
  /**
   * `terminal`: an open or unresolved attempt stands in the way — the caller stops; no other updater may run either.
   * `refused`: the person has something to do first, and no other updater may go on instead.
   * `said`: the reason in the person's language, where it has one; `reason` stays English, for the record.
   */
  | { ran: false; reason: string; said?: string; terminal?: true; refused?: true }
  | { ran: true; result: UpdateResult; refresh?: RefreshOutcome };

export function runTransactionUpdate(i: Phase2Input, x: Phase2Env): Phase2Result {
  const io = x.io ?? defaultJournalIo;
  const spec = `${i.target.name}@${i.target.version}`;
  const held: InstallLock[] = [];
  let lease: Lease | null = null;
  const releaseAll = () => { lease?.release(); lease = null; for (const l of held.splice(0).reverse()) if (l.ok) l.release(); };
  try {
    // 1. home → prefix → service (§3.4), each proven free or its holder proven gone.
    if (x.heldHome) {
      if (x.heldHome.installPrefix !== i.prefix) {
        const why = x.heldHome.retarget(i.prefix);
        if (why) return { ran: false, terminal: true, reason: why };
      }
    } else {
      const home = acquireHomeUpdateLock(i.home, { spec, installPrefix: i.prefix }, x.lockDeps);
      if (!home.ok) return { ran: false, reason: home.reason };
      held.push(home);
    }
    // Prism #5177: the journal again under the home lock — the lock every attempt opens under. Open, unresolved or unreadable
    // is terminal (no updater may run under it); a closing one is finished by openAttempt below.
    const journal = readCurrent(i.home, io);
    if (journal.state === "open" || journal.state === "manual" || journal.state === "unknown") {
      return { ran: false, terminal: true, reason: unresolvedAttemptRefusal(journal.state === "unknown" ? { journal: "unknown" }
        : { journal: journal.state, attempt: { id: journal.attempt.id, stage: journal.attempt.stage } }) ?? "an update attempt stands in the way" };
    }
    const mode = (x.requestContextMode ?? updateRequestContextMode)(i.home);
    if (mode !== "off") return { ran: false, reason: mode === "on"
      ? "request-based contact approvals are on"
      : "whether request-based contact approvals are on can't be read" };
    x.homeHeld?.();
    const prefix = acquireInstallLock(i.prefix, { spec, agendHome: i.home }, x.lockDeps);
    if (!prefix.ok) return { ran: false, reason: prefix.reason };
    held.push(prefix);
    const id = newAttemptId(x.date(), x.hex8());
    const service = acquireServiceLock(i.home, id, x.lockDeps);
    if (!service.ok) return { ran: false, reason: service.reason };
    held.push(service);
    // The running fleet (its fleet.lock record, alive) — generation `old`.
    const rec = readFleetLockRecord(i.home);
    const oldFleet = rec?.role === "fleet" && x.host.exists(rec.pid) ? { pid: rec.pid, nonce: rec.nonce } : null;
    // The service this update drives must be the one running the fleet (Fable part 5 (c)): with both a user and a system
    // unit on the host, the unit picked must be the one whose MainPID is fleet.lock's holder — never drive the other.
    if (i.service && oldFleet) {
      const mainPid = updaterManager(i.home, i.service, () => null, x.host).mainPid();
      if (mainPid !== oldFleet.pid) return { ran: false, reason: `the running fleet (pid ${oldFleet.pid}) isn't ${i.service.unit}'s (its MainPID is ${mainPid ?? "unreadable"})` };
    }
    const live = liveHand({ home: i.home, prefix: i.prefix, service: i.service }, x.host);
    const now = live();
    if (!now.ownership.ok) return { ran: false, reason: `the install can't be proven: ${now.ownership.reason}` };
    if (now.tuple.state !== "complete") return { ran: false, reason: `the installed AgEnD can't be read whole: ${now.tuple.reason}` };
    const ownership = now.ownership.value, old = now.tuple.tuple;
    const inUse = i.service && oldFleet ? x.outsidePrograms?.(i.service.unit, oldFleet.pid) ?? null : null;
    if (inUse) return { ran: false, ...inUse, refused: true };
    // 2. The attempt, with that fleet as generation `old`.
    const opened = openAttempt(i.home, { id, kind: "update", updater: x.self, from: { name: i.target.name, version: old.version, integrity: old.integrity },
      to: { name: i.target.name, version: i.target.version, integrity: null }, extra: openingIdentity(ownership, old, oldFleet, x.date()) }, io);
    if (!opened.ok) return { ran: false, terminal: true, reason: opened.reason };   // Prism #5177: never a fall-through
    // The log's reader takes the version from this line (update-launch.ts), so a log keeps it in English.
    x.log(readBackLine(`  Updating AgEnD v${old.version} → v${i.target.version} (update ${id})`, `  正在將 AgEnD 從 v${old.version} 更新到 v${i.target.version}（更新 ${id}）`));
    // 3. The hands.
    const bin = ownership.binLinks.agend;
    const mailbox = { from: { pid: x.self.pid, token: service.token }, sleep: x.host.sleep, now: x.host.now, log: x.log, io };
    const deps: UpdateDeps = {
      self: x.self, liveness: x.liveness, isProcessAlive: pid => x.host.exists(pid),
      proveWritersGone: () => x.proveWritersGone(),
      plistArgs: plistProgramArguments,
      // A detached fleet starts as the transaction proved it: the live tuple's Node and entry (Fable part 5 F1).
      manager: updaterManager(i.home, i.service, () => { const t = live().tuple; return t.state === "complete" ? [t.tuple.interpreter, t.tuple.entry] : null; }, x.host),
      waitTakeover: waitTakeover(i.home, x.host),
      barrier: a => { x.beforeHold?.(); const b = barrierHand(i.home, oldFleet, { ...mailbox, manual: i.manual })(a); if (b.ok) x.progress?.("stopping"); return b; },
      drain: drainHand(i.home, l => { lease = l; }, x.takeLease),
      kit: kitSources(i.cliEntry, x.host),
      beforeInstall: () => {
        const reason = linuxInstallRefusal(i.home, old.version, i.target.version);
        return reason ? { ok: false, reason } : { ok: true };
      },
      install: () => {
        x.progress?.("downloading");
        const done = installHand({ name: i.target.name, version: i.target.version, packagePath: ownership.packagePath, prefixToken: prefix.token },
          { ...x.installEnv, readFile: p => x.host.readFile(p) });
        if (done.ok) { x.progress?.("installed"); x.progress?.("starting"); }
        return done;
      },
      live,
      prove: proveHand(i.home, id, { ...mailbox, timeoutMs: x.proveMs }),
      commit: commitHands(i.home, id, mailbox),
      handBack: a => x.waitHandedBack(() => handedBack(i.home, a.id, io)),
      io,
    };
    const result = runUpdate(i.home, opened.attempt, { target: { name: i.target.name, version: i.target.version, integrity: null },
      // The intent records what the install hand runs (the rig found an empty command made the intent malformed).
      command: ["npm", "exec", "--yes", "--package", spec, "--", "agend-install", "--install-only", "--target", i.target.version] }, deps);
    // 4. Committed: the service definition from the committed install, under the home and prefix locks still held. The
    // service lock goes first: the refresh is the new install's `agend install`, whose own service guard admits no
    // other process while a live update holds it (S-252 rig: every systemd commit's refresh was refused, exit 1).
    if (result.ok) {
      held.splice(held.indexOf(service), 1);
      service.release();
      const refresh = refreshServiceDefinition({ bin, version: i.target.version, service: i.service }, { run: x.host.run, readFile: x.host.readFile, uid: x.host.uid });
      return { ran: true, result, refresh };
    }
    return { ran: true, result };
  } finally {
    releaseAll();
  }
}

/** How an attempt that didn't commit ended, as the last word of its locale key. */
const ENDED = { refused: "Abandoned", abandoned: "Abandoned", "rolled-back": "RolledBack", manual: "Manual", retry: "Retry" } as const;

/**
 * What `agend update` prints for a Phase 2 result, and the one-time notice a refresh warning leaves (Fable). The lines are
 * in the person's language; `record` is a failure's English, for the update's own record (M-5345).
 */
export function phase2Words(r: Phase2Result, version: string): { lines: string[]; record: string | null; exitCode: number; notice: string | null; command?: string } {
  if (!r.ran) return { lines: [`  ✗ ${t("update.terminal.notUpdated", r.said ?? r.reason)}`], record: `✗ ${tForLocale("en", "update.terminal.notUpdated", r.reason)}`, exitCode: 1, notice: null };
  const res = r.result;
  if (!res.ok) {
    const key = `update.terminal.update${ENDED[res.outcome]}`;
    return { lines: [`  ✗ ${t(key, version, res.reason)}`], record: `✗ ${tForLocale("en", key, version, res.reason)}`, exitCode: 1, notice: null };
  }
  const lines = [`  ✓ ${t("update.terminal.updated", version)}`];
  const f = r.refresh;
  let notice: string | null = null;
  if (f?.kind === "refreshed" || f?.kind === "unchanged") lines.push(`  ${f.note}`);
  else if (f) { notice = t("update.refresh.notice", f.warning, f.command); lines.push(`  ⚠ ${notice}`); return { lines, record: null, exitCode: 0, notice, command: f.command }; }
  return { lines, record: null, exitCode: 0, notice };
}

export interface GoBackInput {
  home: string;
  /** The committed attempt to go back from (its retained entry). */
  committedId: string;
  /** Prism #4896 P2-1: a web Go back's confirmed set-aside items (runGoBack refuses anything beyond them). */
  confirmedSetAside?: readonly string[];
  /** S-329: the web receipt (its startedAt) this Go back was launched for; none for one typed in a terminal. */
  webReceipt?: number;
  /**
   * The host's service now (systemd), or null for a detached fleet — the CLI passes what it finds. Safe because the driver
   * proves it is the committed update's own (its recorded ownership, service included: ownershipDiff, Prism #4876) and
   * that it runs the fleet (MainPID = fleet.lock's holder) before anything stops.
   */
  service: OwnedService | null;
  cliEntry: string;
}

export type GoBackRunResult =
  | { ran: false; reason: string; said?: string }
  | { ran: true; from: string; result: ReturnType<typeof runGoBack> };

/**
 * S-327: `agend update --go-back <attempt>` — Go back (§5.7) on a real host, as `runTransactionUpdate` drives an update:
 * the offer first (only the one-step entry `readGoBackOffer` offers; its version and the install's prefix come from it
 * and the committed record), then the three locks in order, the running fleet proven the service's, the install proven,
 * and `runGoBack` with the same hands — no install hand (the restore is the committed attempt's own artifacts, no npm)
 * and S-230's real guard (update-goback-guard.ts) under the locks. No service refresh after: the restored unit is the
 * old version's own. Locks and the state lease are released whatever happens.
 */
export function runGoBackUpdate(i: GoBackInput, x: Phase2Env & {
  guard: GoBackGuard;
  /**
   * Take the update's progress record for this Go back (Prism #4876 P2-1), once the locks are held and the install and
   * the entry are proven — before the attempt opens. A reason refuses, the record untouched; null: it's this Go back's.
   */
  claimProgress?(): string | null;
}): GoBackRunResult {
  const io = x.io ?? defaultJournalIo;
  const offer = readGoBackOffer(i.home, x.date().getTime(), io);
  const entry = offer.eligible.find(e => e.attemptId === i.committedId);
  if (!entry) return { ran: false, reason: offer.unavailable.find(u => u.attemptId === i.committedId)?.reason ?? `no Go back is offered for ${i.committedId}` };
  const committed = readAttemptRecord(i.home, i.committedId, io);
  const identity = committed && identityOf(committed);
  if (!committed || !identity) return { ran: false, reason: "the update's recorded ownership can't be read" };
  const name = committed.to.name, prefixPath = identity.ownership.prefix;
  const spec = `${name}@${entry.from}`;
  const held: InstallLock[] = [];
  let lease: Lease | null = null;
  const releaseAll = () => { lease?.release(); lease = null; for (const l of held.splice(0).reverse()) if (l.ok) l.release(); };
  try {
    // Prism #5177 (rounds 3–5): the caller's held home lock, retargeted in place for this install's prefix; else afresh.
    if (x.heldHome) {
      if (x.heldHome.installPrefix !== prefixPath) {
        const why = x.heldHome.retarget(prefixPath);
        if (why) return { ran: false, reason: why };
      }
    } else {
      const home = acquireHomeUpdateLock(i.home, { spec, installPrefix: prefixPath }, x.lockDeps);
      if (!home.ok) return { ran: false, reason: home.reason };
      held.push(home);
    }
    const prefix = acquireInstallLock(prefixPath, { spec, agendHome: i.home }, x.lockDeps);
    if (!prefix.ok) return { ran: false, reason: prefix.reason };
    held.push(prefix);
    const id = newAttemptId(x.date(), x.hex8());
    const service = acquireServiceLock(i.home, id, x.lockDeps);
    if (!service.ok) return { ran: false, reason: service.reason };
    held.push(service);
    const rec = readFleetLockRecord(i.home);
    const oldFleet = rec?.role === "fleet" && x.host.exists(rec.pid) ? { pid: rec.pid, nonce: rec.nonce } : null;
    if (i.service && oldFleet) {
      const mainPid = updaterManager(i.home, i.service, () => null, x.host).mainPid();
      if (mainPid !== oldFleet.pid) return { ran: false, reason: `the running fleet (pid ${oldFleet.pid}) isn't ${i.service.unit}'s (its MainPID is ${mainPid ?? "unreadable"})` };
    }
    const live = liveHand({ home: i.home, prefix: prefixPath, service: i.service }, x.host);
    const now = live();
    if (!now.ownership.ok) return { ran: false, reason: `the install can't be proven: ${now.ownership.reason}` };
    if (now.tuple.state !== "complete") return { ran: false, reason: `the installed AgEnD can't be read whole: ${now.tuple.reason}` };
    const ownership = now.ownership.value, old = now.tuple.tuple;
    // Prism #4876 P2-2: the retained artifacts are that install's — the same user, home, prefix, package, bins and service
    // (a detached update's retained entry has no unit preimage for a service attached since). Refused before anything stops.
    const changed = ownershipDiff(identity.ownership, ownership);
    if (changed.length) return { ran: false, reason: `the install changed since that update (${changed.join(", ")})` };
    const inUse = i.service && oldFleet ? x.outsidePrograms?.(i.service.unit, oldFleet.pid) ?? null : null;
    if (inUse) return { ran: false, ...inUse };
    const claimed = x.claimProgress?.() ?? null;
    if (claimed !== null) return { ran: false, reason: claimed };
    // S-329 (Prism #4897 P2-1): which attempt is this web Go back's, recorded by this code (the newer version's) before it
    // opens, so the page reads exactly its outcome even on a fleet that boots an older version. A terminal Go back clears
    // a previous web Go back's record instead (Fable #4897). Best effort: neither ever stops the Go back.
    if (i.webReceipt !== undefined) keepGoBackResult(i.home, { startedAt: i.webReceipt, goBackOf: i.committedId, attemptId: id, version: entry.from });
    else forgetGoBackResult(i.home);
    x.log(`  ${t("update.terminal.backBegun", old.version, entry.from, id, i.committedId)}`);
    const mailbox = { from: { pid: x.self.pid, token: service.token }, sleep: x.host.sleep, now: x.host.now, log: x.log, io };
    const result = runGoBack(i.home, i.committedId, { id, updater: x.self, from: { name, version: old.version, integrity: old.integrity },
      extra: openingIdentity(ownership, old, oldFleet, x.date()) }, {
      self: x.self, liveness: x.liveness, isProcessAlive: pid => x.host.exists(pid),
      proveWritersGone: () => x.proveWritersGone(),
      plistArgs: plistProgramArguments,
      manager: updaterManager(i.home, i.service, () => { const t = live().tuple; return t.state === "complete" ? [t.tuple.interpreter, t.tuple.entry] : null; }, x.host),
      waitTakeover: waitTakeover(i.home, x.host),
      barrier: a => { x.beforeHold?.(); const b = barrierHand(i.home, oldFleet, { ...mailbox, manual: true })(a); if (b.ok) x.progress?.("stopping"); return b; },
      drain: drainHand(i.home, l => { lease = l; }, x.takeLease),
      kit: kitSources(i.cliEntry, x.host),
      live,
      prove: proveHand(i.home, id, { ...mailbox, timeoutMs: x.proveMs }),
      commit: commitHands(i.home, id, mailbox),
      handBack: a => x.waitHandedBack(() => handedBack(i.home, a.id, io)),
      guard: x.guard, now: () => x.date().getTime(),
      ...(i.confirmedSetAside ? { confirmedSetAside: i.confirmedSetAside } : {}),
      io,
    });
    return { ran: true, from: entry.from, result };
  } finally {
    releaseAll();
  }
}

/** What `agend update --go-back` prints, in Phase 2's words. */
export function goBackWords(r: GoBackRunResult): { lines: string[]; exitCode: number } {
  if (!r.ran) return { lines: [`  ✗ ${t("update.terminal.notBack", r.said ?? r.reason)}`], exitCode: 1 };
  const res = r.result;
  if (res.ok) return { lines: [`  ✓ ${t("update.terminal.back", r.from)}`], exitCode: 0 };
  return { lines: [`  ✗ ${t(`update.terminal.back${ENDED[res.outcome]}`, r.from, res.reason)}`], exitCode: 1 };
}

/**
 * Prism #4876 (r1–r3): `agend update --go-back` marks an update as running only where that touches no one else's record.
 * Fleet progress writers take none of the updater's locks, so this never deletes, replaces or rewrites a record:
 * - no record: our own tagged one (S-252), by an exclusive create — a receipt a fleet publishes meanwhile is kept;
 * - a record that reads as one and isn't in progress (settled, expired, or a writer's proven gone): left exactly as it is;
 * - a record that can't be read (a directory, a truncated write): refused, unchanged;
 * - one in progress: refused, byte-identical.
 * A record that can't be written refuses ("can't be recorded"). Nothing writes a stage after this: the web's progress —
 * adopting the fleet's receipt for a launch and its stages — comes with the web trigger (S-327 PR B).
 */
export function claimGoBackProgress(home: string, now = Date.now(), pid = process.pid, launch?: { receipt: number; fleetPid: number }): string | null {
  const busy = "another update's progress is on record";
  // S-327 PR B: the fleet's own record for THIS web launch (its receipt, still "preparing", by the running fleet): the
  // fleet writes its stages; this updater only proceeds under it, writing nothing.
  const marker = launch ? readUpdateProgress(home) : null;
  if (marker && launch && isOwnLaunchMarker(launchMarkerOf(marker), launch.receipt, launch.fleetPid)) return null;
  if (isUpdateInProgress(home)) return busy;
  const created = createWriterBoundMarker(home, now, pid);
  if (created === "failed") return "the update's progress can't be recorded";
  if (created === "created") return null;
  // One is there. Classified from ONE read (r5): free only when that read proves it inactive — settled, expired, or a
  // writer's proven gone (left untouched); active (one a fleet published since the check above) is busy; one that can't
  // be read, or is gone again, refuses, unchanged (r4).
  const state = updateMarkerState(home);
  return state === "inactive" ? null : state === "active" ? busy : "the update's progress record can't be read";
}
