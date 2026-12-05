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
import { readFleetLockRecord } from "./fleet-lock.js";
import { plistProgramArguments } from "./plist-args.js";
import { acquireHomeUpdateLock } from "./home-update-lock.js";
import { acquireInstallLock, type InstallLock, type InstallLockDeps } from "./install-lock.js";
import { identityOf, openingIdentity, ownershipDiff, type OwnedService } from "./install-ownership.js";
import { acquireServiceLock } from "./service-lock.js";
import type { Lease } from "./state-lease.js";
import { defaultJournalIo, newAttemptId, openAttempt, readAttemptRecord, type JournalIo, type LivenessDeps, type ProcessStartRecord } from "./update-journal.js";
import { runUpdate, type UpdateDeps, type UpdateResult } from "./update-forward.js";
import { barrierHand, commitHands, installHand, proveHand, refreshServiceDefinition, type InstallHandEnv, type RefreshOutcome } from "./update-hands.js";
import { drainHand, kitSources, liveHand, updaterManager, waitTakeover, type HostEnv } from "./update-host.js";
import { handedBack } from "./update-recovery/runner.js";
import { readGoBackOffer, runGoBack, type GoBackGuard } from "./update-goback.js";
import { adoptUpdateMarker, createWriterBoundMarker, isUpdateInProgress, readUpdateProgress, updateReceiptOf, type UpdateMarkerIdentity } from "./update-marker.js";
import { isOwnLaunchMarker, launchMarkerOf } from "./update-selection-preflight.js";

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
  /** Abandon's hand-back wait (bounded) until `done()`. */
  waitHandedBack(done: () => boolean): boolean;
  takeLease?: Parameters<typeof drainHand>[2];
  /** The proof's bound (default 90 s; the rig's is shorter). */
  proveMs?: number;
  /**
   * The update receipt's stage (Fable part 5 (d)), in today's words: stopping (the old fleet), downloading (the
   * install), installed, starting (the trial, its proof and the commit — minutes, with the fleet's own hold notice).
   */
  progress?(stage: "stopping" | "downloading" | "installed" | "starting"): void;
  log(line: string): void;
  io?: JournalIo;
}

export type Phase2Result =
  | { ran: false; reason: string }
  | { ran: true; result: UpdateResult; refresh?: RefreshOutcome };

export function runTransactionUpdate(i: Phase2Input, x: Phase2Env): Phase2Result {
  const io = x.io ?? defaultJournalIo;
  const spec = `${i.target.name}@${i.target.version}`;
  const held: InstallLock[] = [];
  let lease: Lease | null = null;
  const releaseAll = () => { lease?.release(); lease = null; for (const l of held.splice(0).reverse()) if (l.ok) l.release(); };
  try {
    // 1. home → prefix → service (§3.4), each proven free or its holder proven gone.
    const home = acquireHomeUpdateLock(i.home, { spec, installPrefix: i.prefix }, x.lockDeps);
    if (!home.ok) return { ran: false, reason: home.reason };
    held.push(home);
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
    // 2. The attempt, with that fleet as generation `old`.
    const opened = openAttempt(i.home, { id, kind: "update", updater: x.self, from: { name: i.target.name, version: old.version, integrity: old.integrity },
      to: { name: i.target.name, version: i.target.version, integrity: null }, extra: openingIdentity(ownership, old, oldFleet, x.date()) }, io);
    if (!opened.ok) return { ran: false, reason: opened.reason };
    x.log(`  Updating AgEnD v${old.version} → v${i.target.version} (update ${id})`);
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
      barrier: a => { const b = barrierHand(i.home, oldFleet, mailbox)(a); if (b.ok) x.progress?.("stopping"); return b; },
      drain: drainHand(i.home, l => { lease = l; }, x.takeLease),
      kit: kitSources(i.cliEntry, x.host),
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

/** What `agend update` prints for a Phase 2 result, and the one-time notice a refresh warning leaves (Fable). */
export function phase2Words(r: Phase2Result, version: string): { lines: string[]; exitCode: number; notice: string | null; command?: string } {
  if (!r.ran) return { lines: [`  ✗ Not updated: ${r.reason}. Nothing was changed.`], exitCode: 1, notice: null };
  const res = r.result;
  if (!res.ok) {
    const how = res.outcome === "rolled-back" ? "the previous version runs again" : res.outcome === "abandoned" ? "nothing was changed"
      : res.outcome === "manual" ? "it needs a person: run `agend update --resolve`" : "it resumes on the next fleet start";
    return { lines: [`  ✗ Not updated to v${version}: ${res.reason} — ${how}.`], exitCode: 1, notice: null };
  }
  const lines = [`  ✓ Updated to v${version}.`];
  const f = r.refresh;
  let notice: string | null = null;
  if (f?.kind === "refreshed" || f?.kind === "unchanged") lines.push(`  ${f.note}`);
  else if (f) { notice = `${f.warning}. Run \`${f.command}\` to refresh it.`; lines.push(`  ⚠ ${notice}`); return { lines, exitCode: 0, notice, command: f.command }; }
  return { lines, exitCode: 0, notice };
}

export interface GoBackInput {
  home: string;
  /** The committed attempt to go back from (its retained entry). */
  committedId: string;
  /**
   * The host's service now (systemd), or null for a detached fleet — the CLI passes what it finds. Safe because the driver
   * proves it is the committed update's own (its recorded ownership, service included: ownershipDiff, Prism #4876) and
   * that it runs the fleet (MainPID = fleet.lock's holder) before anything stops.
   */
  service: OwnedService | null;
  cliEntry: string;
}

export type GoBackRunResult =
  | { ran: false; reason: string }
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
    const home = acquireHomeUpdateLock(i.home, { spec, installPrefix: prefixPath }, x.lockDeps);
    if (!home.ok) return { ran: false, reason: home.reason };
    held.push(home);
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
    const claimed = x.claimProgress?.() ?? null;
    if (claimed !== null) return { ran: false, reason: claimed };
    x.log(`  Going back from AgEnD v${old.version} to v${entry.from} (go-back ${id} of ${i.committedId})`);
    const mailbox = { from: { pid: x.self.pid, token: service.token }, sleep: x.host.sleep, now: x.host.now, log: x.log, io };
    const result = runGoBack(i.home, i.committedId, { id, updater: x.self, from: { name, version: old.version, integrity: old.integrity },
      extra: openingIdentity(ownership, old, oldFleet, x.date()) }, {
      self: x.self, liveness: x.liveness, isProcessAlive: pid => x.host.exists(pid),
      proveWritersGone: () => x.proveWritersGone(),
      plistArgs: plistProgramArguments,
      manager: updaterManager(i.home, i.service, () => { const t = live().tuple; return t.state === "complete" ? [t.tuple.interpreter, t.tuple.entry] : null; }, x.host),
      waitTakeover: waitTakeover(i.home, x.host),
      barrier: a => { const b = barrierHand(i.home, oldFleet, mailbox)(a); if (b.ok) x.progress?.("stopping"); return b; },
      drain: drainHand(i.home, l => { lease = l; }, x.takeLease),
      kit: kitSources(i.cliEntry, x.host),
      live,
      prove: proveHand(i.home, id, { ...mailbox, timeoutMs: x.proveMs }),
      commit: commitHands(i.home, id, mailbox),
      handBack: a => x.waitHandedBack(() => handedBack(i.home, a.id, io)),
      guard: x.guard, now: () => x.date().getTime(),
      io,
    });
    return { ran: true, from: entry.from, result };
  } finally {
    releaseAll();
  }
}

/** What `agend update --go-back` prints, in Phase 2's words. */
export function goBackWords(r: GoBackRunResult): { lines: string[]; exitCode: number } {
  if (!r.ran) return { lines: [`  ✗ Not gone back: ${r.reason}. Nothing was changed.`], exitCode: 1 };
  const res = r.result;
  if (res.ok) return { lines: [`  ✓ Went back to v${r.from}.`], exitCode: 0 };
  const how = res.outcome === "refused" || res.outcome === "abandoned" ? "nothing was changed" : res.outcome === "rolled-back" ? "the current version runs again"
    : res.outcome === "manual" ? "it needs a person: run `agend update --resolve`" : "it resumes on the next fleet start";
  return { lines: [`  ✗ Not gone back to v${r.from}: ${res.reason} — ${how}.`], exitCode: 1 };
}

/** What `claimGoBackProgress` took: the record later stage writes are scoped to (null: none — nothing is written). */
export type GoBackClaim = { refused: string } | { claimed: UpdateMarkerIdentity | null };

/**
 * Prism #4876 P2-1 (r1, r2): `agend update --go-back` takes the update's progress record only where taking it can't
 * touch anyone else's. Fleet progress writers take none of the updater's locks, so nothing here deletes or re-reads by
 * path and writes blind:
 * - THIS launch's record — the fleet's web receipt, still "preparing", written by the running fleet (fleet.lock's pid) at
 *   the `startedAt` the fleet named at spawn (`receipt`): adopted, tagged as the transaction's own (S-252), only while it is
 *   still that record (`adoptUpdateMarker`);
 * - no record: our own tagged one, by an exclusive create (a receipt a fleet publishes meanwhile is never replaced);
 * - a record that isn't in progress (settled, or a gone writer's): left exactly as it is, and no stage is written;
 * - one in progress that isn't ours: refused, the record byte-identical.
 * A claim succeeds only once its record is durable: a write that fails refuses ("can't be recorded"). Every later stage
 * write names the claimed record (`setClaimedProgressStage`), so a successor published since is never marked.
 */
export function claimGoBackProgress(home: string, receipt: number | undefined, fleetPid: number | null, now = Date.now(), pid = process.pid): GoBackClaim {
  const unrecorded = { refused: "the update's progress can't be recorded" };
  const marker = readUpdateProgress(home);
  if (marker && receipt !== undefined && fleetPid !== null && isOwnLaunchMarker(launchMarkerOf(marker), receipt, fleetPid)) {
    const identity = { startedAt: marker.startedAt, receipt: updateReceiptOf(marker) };
    return adoptUpdateMarker(home, identity, pid) ? { claimed: identity } : unrecorded;
  }
  if (isUpdateInProgress(home)) return { refused: "another update's progress is on record" };
  const created = createWriterBoundMarker(home, now, pid);
  if (created === "created") return { claimed: { startedAt: now, receipt: null } };
  if (created === "failed") return unrecorded;
  // One is there: settled or a gone writer's (left untouched), or one a fleet published since the check above.
  return isUpdateInProgress(home) ? { refused: "another update's progress is on record" } : { claimed: null };
}
