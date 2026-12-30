import {getLocale} from "./locale.js";
import {requestContextGoBackUnavailable} from "./request-context-go-back-view.js";
/**
 * M-3770 slice 2.5 (design update-transaction §5.7, rev 16; Fable's Go back review, Sentinel's S-230 read contract):
 * **Go back** — an update in reverse, through the same transaction. A new attempt `kind: "go-back"`, `goBackOf` the
 * committed attempt, driven by `runUpdate`: the current fleet is stopped and fenced, the CURRENT home snapshotted (so a
 * failed Go back rolls back to now with the existing driver), and "install" restores the committed attempt's retained
 * artifacts — its home snapshot, package preimage and unit preimage — with no npm and no network. It commits like an
 * update; the retained entry it returned to is then marked used. A go-back is not itself go-back-able.
 *
 * Offered (`readGoBackOffer`) only for a committed, unexpired, unused entry whose `from` version speaks this transaction
 * (`txProtocol`), whose artifacts are present and verify, on a systemd, launchd or detached install. retained.json
 * is never permission on its own: S-230's guard (`requestContextGoBackAllowed`, injected until #4519 lands) is asked
 * under the locks before the attempt opens, and again at snapshotted → installing against the fresh snapshot.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { identityOf } from "./install-ownership.js";
import { attemptDir, defaultJournalIo, journalDir, openAttempt, readAttemptRecord, type AttemptInit, type JournalIo } from "./update-journal.js";
import { readAttemptPreimage, restorePackage, restoreUnit, type Substeps } from "./update-package-restore.js";
import { verifyRecoveryKit } from "./update-recovery/kit.js";
import { REPLACED_DIR, restoreHome } from "./update-restore.js";
import { preserveOnRestore } from "./update-snapshot-scope.js";
import { carrySchedulerRuns } from "./update-goback-scheduler.js";
import { linuxAssignmentRefusal } from "./linux-runtime-downgrade.js";
import { accessPlanRefusal, keepWithdrawnFleetAccess } from "./update-goback-fleet-access.js";
import { cacheRetainedUnavailable, readRetained, type RetainedEntry } from "./update-retained.js";
import { readManifest, SNAPSHOT_DIR, SNAPSHOT_MANIFEST } from "./update-snapshot-manifest.js";
import { SIDECARS, walkScope } from "./update-snapshot.js";
import { hasHubServerState, isHubServerStatePath } from "./hub/server-state-paths.js";
import { hasLocalPaneLayoutFloor, retainedPackageReadsLocalPaneLayout } from "./local-pane-layout-floor.js";
import { settleAddressSwitch } from "./hub/audit/address-switch.js";
import { takeHubOwnerLease } from "./hub/owner-lease.js";
import { runUpdate, type UpdateDeps, type UpdateResult } from "./update-forward.js";

/** The lowest transaction protocol a version Go back returns to must speak (handoff takeover, the fleet's hand-back). */
export const MIN_GO_BACK_PROTOCOL = 1;
/** The fleet's delivery outbox: S-230's activation record lives in it (Sentinel, S-252-goback-s230). */
export const OUTBOX_DB = "delivery-outbox.db";

export interface GoBackEligible { attemptId: string; committedAt: number; expiresAt: number; from: string; version: string }
export interface GoBackOffer {
  /** Every committed attempt Go back could return to now, oldest first (S-230 binds the exact set). */
  eligible: GoBackEligible[];
  /** The latest `expiresAt` among them (Unix ms), or null with none. */
  latestDeadline: number | null;
  /** Entries not offered, with why (for Settings → Version). */
  unavailable: { attemptId: string; reason: string }[];
}

/** S-230's four-argument guard (`requestContextGoBackAllowed`): the live outbox DB, the committed attempt, its commit
 *  time (Unix ms, audit only) and the private, verified copy of a snapshot's outbox DB (null: the snapshot has none). */
export type GoBackGuard = (liveDb: string, attemptId: string, committedAt: number, snapshotDb: string | null) => boolean;

type Check = { ok: true } | { ok: false; reason: string };

/** The installed package's version, read from the package the attempts own (the newest readable record names it; every
 *  attempt of this home owns the same package path). null: it can't be read. */
function installedVersion(entries: RetainedEntry[], io: JournalIo, home: string): string | null {
  const id = [...entries].sort((a, b) => Date.parse(b.committedAt) - Date.parse(a.committedAt))
    .map(e => { const record = readAttemptRecord(home, e.attemptId, io); return record && identityOf(record); }).find(Boolean);
  if (!id) return null;
  try {
    const v = (JSON.parse(readFileSync(join(id.ownership.packagePath, "package.json"), "utf8")) as { version?: unknown }).version;
    return typeof v === "string" && v ? v : null;
  } catch { return null; }
}

function hubGoBackRefusal(home: string, snapshotDir: string): string | null {
  const snapshot = readManifest(snapshotDir);
  if (!hasHubServerState(home) && !snapshot?.entries.some(entry => isHubServerStatePath(entry.rel))) return null;
  // Legacy retained packages cannot prove that they accept the live Hub schema and coordinate its writers.
  // Restoring the older Hub unit to make such a package start could bring back revoked sessions and grants.
  return getLocale() === "zh-TW"
    ? "Hub 資料比這個版本可安全開啟的資料更新。請保留目前版本，或在接受遺失快照後變更的前提下，依文件從快照還原。"
    : "This Hub's data is newer than this version can safely open. Stay on the current version, or follow the documented restore procedure if you accept losing changes made since the snapshot.";
}

function localPaneGoBackRefusal(home: string, preimage: string): string | null {
  try {
    if (!hasLocalPaneLayoutFloor(home) || retainedPackageReadsLocalPaneLayout(preimage)) return null;
  } catch { /* An unconfirmed floor is a refusal. */ }
  return getLocale() === "zh-TW"
    ? "較舊版本的 AgEnD 無法安全使用 Windows Agent 的私人資料夾，所以不能退回。請繼續使用目前的版本。"
    : "Older versions of AgEnD can't safely use the private folder for Windows agents, so going back is blocked. Stay on this version.";
}

/**
 * Why an entry isn't offered (null: it is). Reads only; nothing is written. `verify` false (Prism #4896 r2: Settings'
 * status, read on the fleet's event loop): the records only — no snapshot manifest parsed, no package tree or recovery
 * kit hashed. Starting Go back and the updater always verify.
 */
function unavailableReason(home: string, e: RetainedEntry, now: number, io: JournalIo, verify = true): string | null {
  if (e.used) return `Go back to ${e.from} was already used (${e.used.by})`;
  if (e.unavailable) return e.unavailable.reason;
  if (!(Date.parse(e.expiresAt) > now)) return `the Go back window to ${e.from} ended ${e.expiresAt}`;
  if (e.txProtocol === null || e.txProtocol < MIN_GO_BACK_PROTOCOL) return `AgEnD ${e.from} can't take part in a Go back (it predates this update transaction)`;
  const record = readAttemptRecord(home, e.attemptId, io);
  if (!record || record.stage !== "committed") return `the update to ${e.version} isn't recorded as committed`;
  const id = identityOf(record);
  if (!id) return "the update's recorded ownership is missing or malformed";
  const paneRefusal = localPaneGoBackRefusal(home, e.preimage.dir);
  if (paneRefusal) return paneRefusal;
  if (!verify) return existsSync(join(e.snapshotDir, SNAPSHOT_MANIFEST)) ? (e.unitPreimage !== null && !existsSync(e.unitPreimage) ? "the service definition from before the update is missing" : null)
    : "the snapshot from before the update is missing or unreadable";
  if (!readManifest(e.snapshotDir)) return "the snapshot from before the update is missing or unreadable";
  const hubRefusal = hubGoBackRefusal(home, e.snapshotDir);
  if (hubRefusal) return hubRefusal;
  const tree = join(e.snapshotDir, SNAPSHOT_DIR);
  const linux = linuxAssignmentRefusal(home, tree);
  if (linux) return accessPlanRefusal(tree, home) ?? linux;
  const pre = readAttemptPreimage(e.preimage.dir, e.preimage.manifestSha256);
  if (!pre.ok) return `the package from before the update doesn't verify: ${pre.reason}`;
  if (e.unitPreimage !== null && !existsSync(e.unitPreimage)) return "the service definition from before the update is missing";
  const kit = verifyRecoveryKit(home, e.attemptId);
  if (!kit.ok) return `the update's recovery kit doesn't verify: ${kit.reason}`;
  return null;
}

/**
 * §5.7: what Go back can return to now — for the Settings offer and for S-230's On confirmation, which binds this exact
 * set. Mutates nothing. An unreadable retained.json offers nothing (and says so).
 */
export function readGoBackOffer(home: string, now: number = Date.now(), io: JournalIo = defaultJournalIo, opts: { verify?: boolean } = {}): GoBackOffer {
  const read = readRetained(home, io);
  if (!read.ok) return { eligible: [], latestDeadline: null, unavailable: [{ attemptId: "", reason: read.reason }] };
  const eligible: GoBackEligible[] = [], unavailable: GoBackOffer["unavailable"] = [];
  // One step back only (#4480: "Go back to vX"; Fable #4547 F2): the newest unused entry that made the INSTALLED version
  // current. Any other entry would skip a hop, or move forward after a Go back.
  const installed = installedVersion(read.entries, io, home);
  const byCommit = [...read.entries].sort((a, b) => Date.parse(b.committedAt) - Date.parse(a.committedAt));
  const candidate = byCommit.find(e => !e.used && e.version === installed) ?? null;
  for (const e of read.entries) {
    let contextReason:string|null=null;
    try{if(requestContextGoBackUnavailable(home,e.attemptId))contextReason=getLocale()==="zh-TW"?"已無法退回上一版：已開啟依請求核准聯絡。":"Go back is no longer available: request-based contact approvals were enabled";}
    catch{contextReason=getLocale()==="zh-TW"?"無法確認依請求核准聯絡的開啟記錄。":"Request-based contact approval history can't be checked";}
    const why = contextReason ?? (installed === null ? "the installed AgEnD version can't be read"
      : e !== candidate ? (e.used ? `Go back to ${e.from} was already used (${e.used.by})`
        : e.version === installed ? `a later update (${candidate!.attemptId}) made ${installed} current again: Go back only returns one step`
          : `AgEnD ${installed} is installed now, not ${e.version}: Go back only returns one step`)
        : unavailableReason(home, e, now, io, opts.verify ?? true));
    if (why) unavailable.push({ attemptId: e.attemptId, reason: why });
    else eligible.push({ attemptId: e.attemptId, committedAt: Date.parse(e.committedAt), expiresAt: Date.parse(e.expiresAt), from: e.from, version: e.version });
  }
  eligible.sort((a, b) => a.committedAt - b.committedAt || a.attemptId.localeCompare(b.attemptId));
  return { eligible, latestDeadline: eligible.length ? Math.max(...eligible.map(e => e.expiresAt)) : null, unavailable };
}

/**
 * S-230's read contract: a snapshot's outbox DB is never opened in the snapshot tree (a WAL file grows sidecars even on
 * a read-only connection). It and its manifest-listed sidecars are copied to a fresh 0700 directory on the home's own
 * volume, each checked against its manifest sha256. `cleanup` removes it (the caller's finally).
 */
export function privateSnapshotDb(home: string, snapshotDir: string): { ok: true; path: string | null; cleanup(): void } | { ok: false; reason: string } {
  const manifest = readManifest(snapshotDir);
  if (!manifest) return { ok: false, reason: "the snapshot's manifest can't be read" };
  // Sentinel (S-252): only a manifest with no outbox entry at all means "the snapshot has none" (null). An outbox entry
  // that isn't a regular file, or sidecars with no DB beside them, is unverifiable — never read as absence.
  // Exactly the DB and SQLite's own sidecars (Prism #4875): a neighbour such as delivery-outbox.db-backup/ is not the DB.
  const files = manifest.entries.filter(e => e.rel === OUTBOX_DB || SIDECARS.some(x => e.rel === `${OUTBOX_DB}${x}`));
  const odd = files.find(e => e.type !== "file");
  if (odd) return { ok: false, reason: `the snapshot's ${odd.rel} is a ${odd.type}, not a file` };
  if (!files.some(e => e.rel === OUTBOX_DB)) {
    if (files.length) return { ok: false, reason: `the snapshot has ${files.map(e => e.rel).join(", ")} but no ${OUTBOX_DB}` };
    return { ok: true, path: null, cleanup: () => {} };
  }
  mkdirSync(journalDir(home), { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(journalDir(home), "go-back-check-"));
  const cleanup = () => { rmSync(dir, { recursive: true, force: true }); };
  try {
    for (const e of files) {
      const to = join(dir, e.rel);
      copyFileSync(join(snapshotDir, "snapshot", e.rel), to);
      const sha = createHash("sha256").update(readFileSync(to)).digest("hex");
      if (sha !== e.sha256) { cleanup(); return { ok: false, reason: `the snapshot's ${e.rel} doesn't match its manifest` }; }
    }
  } catch (err) { cleanup(); return { ok: false, reason: `the snapshot's ${OUTBOX_DB} can't be copied (${(err as Error).message})` }; }
  return { ok: true, path: join(dir, OUTBOX_DB), cleanup };
}

/**
 * The S-230 guard against `snapshotDir`'s outbox DB: a false answer, a thrown error or an unverifiable copy refuses.
 * Only the guard's own false is `definitive` (On was activated after the commit) and may be cached; an error or a copy
 * that failed is re-evaluated by the next offer read (Fable #4547 F1).
 */
export function goBackAllowed(home: string, entry: { attemptId: string; committedAt: string }, snapshotDir: string, guard: GoBackGuard):
  { ok: true } | { ok: false; reason: string; definitive: boolean } {
  const copy = privateSnapshotDb(home, snapshotDir);
  if (!copy.ok) return { ok: false, reason: copy.reason, definitive: false };
  try {
    return guard(join(home, OUTBOX_DB), entry.attemptId, Date.parse(entry.committedAt), copy.path)
      // A false answer now has more than one cause (Sentinel/M-3897): turning request-based approvals on, an owner's Stop of
      // saved work, or an owner's Retire of an earlier request. Each one is permanent, and each ends Go back for it.
      ? { ok: true } : { ok: false, reason: "a contact-approval change after this update (turning on request-based approvals, stopping saved work, or retiring an earlier request) ended its Go back", definitive: true };
  } catch (err) {
    return { ok: false, reason: `whether Go back is still allowed can't be read (${(err as Error).message})`, definitive: false };
  } finally { copy.cleanup(); }
}

/** A content check's cache for one confirmation's lifetime: (path, size, mtime) → sha256. */
export type HashCache = Map<string, string>;

/**
 * §5.7, Fable's Go back review (c): what Go back sets aside — the top-level home entries whose scope content differs from
 * the committed snapshot (changed, added since, or gone), for the confirmation (computed when it opens, not for the offer
 * card). Size first; only a same-size file is hashed, cached by (path, size, mtime). The confirmation words them (labels)
 * and says "everything since <committedAt>".
 */
export function goBackChanges(home: string, snapshotDir: string, cache: HashCache = new Map()): { ok: true; changed: string[] } | { ok: false; reason: string } {
  const manifest = readManifest(snapshotDir);
  if (!manifest) return { ok: false, reason: "the snapshot's manifest can't be read" };
  let live;
  try { live = walkScope(home); } catch (err) { return { ok: false, reason: (err as Error).message } }
  const top = (rel: string) => rel.split("/")[0]!;
  const changed = new Set<string>();
  const before = new Map(manifest.entries.map(e => [e.rel, e]));
  const now = new Map(live.entries.map(e => [e.rel, e]));
  for (const rel of new Set([...before.keys(), ...now.keys()])) {
    if (preserveOnRestore(rel)) continue;
    const b = before.get(rel), n = now.get(rel);
    // Prism #4896 r2: a mode alone is a change too (the restore puts the saved mode back).
    if (!b || !n || b.type !== n.type || b.mode !== n.mode) { changed.add(top(rel)); continue; }
    if (b.type === "link") { if (b.target !== n.target) changed.add(top(rel)); continue; }
    if (b.type !== "file") continue;
    if (b.size !== n.size) { changed.add(top(rel)); continue; }
    const key = `${rel}\0${n.size}\0${n.mtimeMs}`;
    let sha = cache.get(key);
    if (sha === undefined) { sha = createHash("sha256").update(readFileSync(join(home, rel))).digest("hex"); cache.set(key, sha); }
    if (sha !== b.sha256) changed.add(top(rel));
  }
  // Prism #4896 r4: named as items at the source — a database's sidecar under its database — so the list the person
  // confirms is the one every later check compares, whatever a checkpoint moves between the two files meanwhile.
  return { ok: true, changed: asItems(changed, topLevelDatabases(snapshotDir), fileItemsOf(manifest.entries, live.entries)) };
}

/**
 * Prism #4896 r3: the top-level names that are a regular file on every side they exist on — the snapshot writer's own
 * distinction. Only such a name can be a database's sidecar; a directory or link named `x.db-wal` stays its own item.
 */
function fileItemsOf(...sides: ReadonlyArray<ReadonlyArray<{ rel: string; type: string }>>): Set<string> {
  const file = new Set<string>(), other = new Set<string>();
  for (const side of sides) for (const e of side) if (!e.rel.includes("/")) (e.type === "file" ? file : other).add(e.rel);
  return new Set([...file].filter(n => !other.has(n)));
}

/** The changed top-level names as set-aside items (sorted, each once). */
function asItems(changed: Iterable<string>, databases: ReadonlySet<string>, fileItems: ReadonlySet<string>): string[] {
  return [...new Set([...changed].map(x => setAsideItem(x, databases, fileItems)))].sort();
}

/**
 * A database and SQLite's own sidecars are one item for the confirmed scope (a checkpoint moves changes between them) —
 * only for a name the snapshots classify as a database (Prism #4896 r2: never an ordinary `notes-journal/`).
 */
export function setAsideItem(name: string, databases: ReadonlySet<string>, fileItems: ReadonlySet<string>): string {
  const m = /^(.+)-(wal|shm|journal)$/.exec(name);
  return m && databases.has(m[1]!) && fileItems.has(name) ? m[1]! : name;
}

/** The top-level databases the snapshots at `dirs` classify (their manifests' `databases`). */
export function topLevelDatabases(...dirs: string[]): Set<string> {
  const out = new Set<string>();
  for (const d of dirs) for (const db of readManifest(d)?.databases ?? []) if (!db.rel.includes("/")) out.add(db.rel);
  return out;
}

/**
 * Prism #4896 P2-1: the items in `changed` the confirmation didn't show (empty: everything set aside was confirmed).
 * Both are item lists (goBackChanges / snapshotChanges name them so): compared as they are, never re-derived (r4).
 */
export function beyondConfirmed(changed: readonly string[], confirmed: readonly string[]): string[] {
  const ok = new Set(confirmed);
  return [...new Set(changed)].filter(x => !ok.has(x)).sort();
}

/**
 * Prism #4896 P2-1: what a restore from `beforeDir` would set aside of the home `afterDir` snapshotted — the same top-level
 * items goBackChanges names, read from the two manifests (the final snapshot of now, taken with the fleet stopped).
 */
export function snapshotChanges(beforeDir: string, afterDir: string): { ok: true; changed: string[] } | { ok: false; reason: string } {
  const before = readManifest(beforeDir), after = readManifest(afterDir);
  if (!before) return { ok: false, reason: "the snapshot's manifest can't be read" };
  if (!after) return { ok: false, reason: "the snapshot of now can't be read" };
  const top = (rel: string) => rel.split("/")[0]!;
  const b = new Map(before.entries.map(e => [e.rel, e])), a = new Map(after.entries.map(e => [e.rel, e]));
  const changed = new Set<string>();
  for (const rel of new Set([...b.keys(), ...a.keys()])) {
    if (preserveOnRestore(rel)) continue;
    const x = b.get(rel), y = a.get(rel);
    if (!x || !y || x.type !== y.type || x.mode !== y.mode) { changed.add(top(rel)); continue; }
    if (x.type === "link" ? x.target !== y.target : x.type === "file" && (x.size !== y.size || x.sha256 !== y.sha256)) changed.add(top(rel));
  }
  return { ok: true, changed: asItems(changed, topLevelDatabases(beforeDir, afterDir), fileItemsOf(before.entries, after.entries)) };
}

export interface GoBackDeps extends Omit<UpdateDeps, "install" | "beforeInstall"> {
  guard: GoBackGuard;
  now?(): number;
  /**
   * Prism #4896 P2-1: what the person confirmed would be moved aside (the web's confirmation). Given, the restore is
   * refused when the final snapshot of now would set aside anything beyond it (or can't be compared). Absent: the CLI's.
   */
  confirmedSetAside?: readonly string[];
  /** S-368: how the access-filtered fleet.yaml is written (tests make it fail; absent: the atomic owner-only write). */
  fleetAccessWrite?: (path: string, data: string) => void;
}

/**
 * §5.7: Go back to the committed attempt `committedId`. The caller holds the three locks and the EXCLUSIVE state lease,
 * has proven ownership, and supplies the opening identity (`init`: the current install as the old side, the current
 * fleet as generation old). Refused before any attempt opens when the entry isn't offered or the guard says no (its
 * reason cached in retained.json).
 */
export function runGoBack(home: string, committedId: string, init: Omit<AttemptInit, "kind" | "goBackOf" | "to">, d: GoBackDeps):
  UpdateResult | { ok: false; outcome: "refused"; reason: string } {
  const io = d.io ?? defaultJournalIo;
  const offer = readGoBackOffer(home, d.now?.() ?? Date.now(), io);
  const entry = offer.eligible.find(e => e.attemptId === committedId);
  if (!entry) return { ok: false, outcome: "refused", reason: offer.unavailable.find(u => u.attemptId === committedId)?.reason ?? `no Go back is offered for ${committedId}` };
  const retained = { attemptId: committedId, committedAt: new Date(entry.committedAt).toISOString() };
  const first = goBackAllowed(home, retained, attemptDir(home, committedId), d.guard);
  if (!first.ok) {
    if (first.definitive) cacheRetainedUnavailable(home, committedId, first.reason, io);
    return { ok: false, outcome: "refused", reason: first.reason };
  }

  const read = readRetained(home, io);
  const kept = read.ok ? read.entries.find(e => e.attemptId === committedId) : undefined;
  if (!kept) return { ok: false, outcome: "refused", reason: "the Go back entry vanished" };
  const opened = openAttempt(home, { ...init, kind: "go-back", goBackOf: committedId, to: { name: init.from.name, version: kept.from, integrity: null } }, io);
  if (!opened.ok) return { ok: false, outcome: "refused", reason: opened.reason };
  const goBackId = opened.attempt.id;

  // The restore's substeps live only for this run: a crash in installing rolls back (§7), never resumes these.
  const done = new Set<string>();
  const steps: Substeps = { done: n => done.has(n), record: n => { done.add(n); } };
  return runUpdate(home, opened.attempt, { target: { name: init.from.name, version: kept.from, integrity: null }, command: ["agend-go-back", committedId] }, {
    ...d,
    // Blocking 2 (Fable): the guard again, right before anything is restored, under the locks and with the fleet stopped.
    // First against the image the restore actually puts back (`kept.snapshotDir`): the check before the attempt opened
    // ran while the fleet was still live, so On (or a Stop/Retire) may have landed since (Sentinel, S-252). Then against
    // the snapshot just taken of now, which recovery would restore.
    beforeInstall: () => {
      const reason = localPaneGoBackRefusal(home, kept.preimage.dir) ?? hubGoBackRefusal(home, kept.snapshotDir);
      if (reason) return { ok: false, reason };
      if (hasLocalPaneLayoutFloor(home)) {
        const packageProof = readAttemptPreimage(kept.preimage.dir, kept.preimage.manifestSha256);
        if (!packageProof.ok) return { ok: false, reason: packageProof.reason };
      }
      // S-368: fleet.yaml's access can't fail closed by removal: Go back goes on only when it can be compared.
      const tree = join(kept.snapshotDir, SNAPSHOT_DIR);
      const refusal = accessPlanRefusal(tree, home) ?? linuxAssignmentRefusal(home, tree);
      if (refusal) return { ok: false, reason: refusal };
      const target = goBackAllowed(home, retained, kept.snapshotDir, d.guard);
      // Prism #4874: the guard's own false about the retained image is permanent, as before opening: cache it so the
      // offer stops showing that image. A read or verification failure isn't (not cached; the offer stays).
      if (!target.ok && target.definitive) cacheRetainedUnavailable(home, committedId, target.reason, io);
      if (!target.ok) return target;
      // Prism #4896 P2-1: under the locks, with the fleet stopped and now snapshotted: nothing beyond what was confirmed.
      if (d.confirmedSetAside) {
        const now = snapshotChanges(kept.snapshotDir, attemptDir(home, goBackId));
        if (!now.ok) return { ok: false, reason: `what Go back would move aside can't be compared with what was confirmed: ${now.reason}` };
        const beyond = beyondConfirmed(now.changed, d.confirmedSetAside);
        if (beyond.length) return { ok: false, reason: `${beyond.join(", ")} changed after Go back was confirmed; nothing was moved aside` };
      }
      return goBackAllowed(home, retained, attemptDir(home, goBackId), d.guard);
    },
    install: () => {
      const work = join(attemptDir(home, goBackId), "go-back");
      mkdirSync(work, { recursive: true, mode: 0o700 });
      const h = restoreHome(home, work, { proveWritersGone: d.proveWritersGone, takeHubRestoreLease: d.takeHubRestoreLease ?? takeHubOwnerLease, settleHub: settleAddressSwitch }, { snapshotFrom: kept.snapshotDir });
      if (!h.ok) return { ok: false, reason: `the home from before ${kept.version} can't be restored: ${h.reason}` };
      // S-314: what ran since the update stays ran (no catch-up of a delivered occurrence, no consumed one-shot again).
      // Not an authority: a failure leaves the plain restore, and its reason is kept beside the work for the record.
      const carried = carrySchedulerRuns(home, join(work, REPLACED_DIR));
      try { writeFileSync(join(work, "scheduler-carry.json"), JSON.stringify(carried) + "\n", { mode: 0o600 }); } catch { /* a trace only */ }
      // S-368: no fleet admin, allowed user or looser mode withdrawn from fleet.yaml since comes back. An authority: a
      // failure fails the install (rolled back), never the plain restore.
      const access = keepWithdrawnFleetAccess(home, join(work, REPLACED_DIR), d.fleetAccessWrite);
      if (!access.ok) return { ok: false, reason: `who may use this fleet can't be kept as it is now: ${access.reason}` };
      try { writeFileSync(join(work, "fleet-access.json"), JSON.stringify(access) + "\n", { mode: 0o600 }); } catch { /* a trace only */ }
      const record = readAttemptRecord(home, goBackId, io);
      const id = record && identityOf(record);
      if (!record || !id) return { ok: false, reason: "the Go back's own record can't be read" };
      const p = restorePackage(id.ownership, committedId, kept.preimage.manifestSha256, steps, { work: goBackId });
      if (!p.ok) return { ok: false, reason: `AgEnD ${kept.from} can't be put back: ${p.reason}` };
      if (id.ownership.service) {
        const u = restoreUnit(home, record, { keepRoute: true, plistArgs: d.plistArgs, reload: d.manager.reload, preimageOf: committedId }, steps);
        if (!u.ok) return { ok: false, reason: `the service definition can't be put back: ${u.reason}` };
      }
      return { ok: true };
    },
  });
}
