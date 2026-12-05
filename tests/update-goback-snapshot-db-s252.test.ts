// S-252 acceptance 3 (Sentinel's review of the Go back marker read): the snapshot's outbox DB is handed to S-230's guard
// only as a verified private copy, and "the snapshot has none" (null) only when the manifest lists no outbox entry at
// all. An outbox entry that isn't a regular file, or sidecars with no DB beside them, is unverifiable: refused, never
// read as absence (absence lets the guard restore a home without the live activation and retirement history).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { journalDir } from "../src/update-journal.js";
import { OUTBOX_DB, privateSnapshotDb } from "../src/update-goback.js";
import type { ManifestEntry } from "../src/update-snapshot-manifest.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** A home and an attempt dir whose snapshot.json lists `entries`; each file entry's bytes are written to the tree. */
function world(entries: { rel: string; type: ManifestEntry["type"]; bytes?: string }[]) {
  const root = mkdtempSync(join(tmpdir(), "gb-snapdb-")); dirs.push(root);
  const home = join(root, "home"), attempt = join(root, "attempt");
  mkdirSync(home); mkdirSync(join(attempt, "snapshot"), { recursive: true });
  const listed: ManifestEntry[] = entries.map(e => {
    if (e.type !== "file") return { rel: e.rel, type: e.type, mode: 0o700, ...(e.type === "link" ? { target: "elsewhere" } : {}) };
    writeFileSync(join(attempt, "snapshot", e.rel), e.bytes ?? "");
    return { rel: e.rel, type: "file", mode: 0o600, size: (e.bytes ?? "").length, sha256: createHash("sha256").update(e.bytes ?? "").digest("hex") };
  });
  writeFileSync(join(attempt, "snapshot.json"), JSON.stringify({ schema: 1, home, entries: listed, databases: [] }));
  return { home, attempt };
}
const copies = (home: string) => existsSync(journalDir(home)) ? readdirSync(journalDir(home)).filter(n => n.startsWith("go-back-check-")) : [];

describe("S-252: Go back's snapshot outbox read — absence only when nothing is listed", () => {
  it("no outbox entry at all: the snapshot has none (null), nothing copied", () => {
    const { home, attempt } = world([{ rel: "fleet.yaml", type: "file", bytes: "x" }]);
    expect(privateSnapshotDb(home, attempt)).toMatchObject({ ok: true, path: null });
    expect(copies(home)).toEqual([]);
  });

  it("control: the DB and its WAL listed as files are copied and verified", () => {
    const { home, attempt } = world([{ rel: OUTBOX_DB, type: "file", bytes: "db" }, { rel: `${OUTBOX_DB}-wal`, type: "file", bytes: "wal" }]);
    const r = privateSnapshotDb(home, attempt);
    expect(r).toMatchObject({ ok: true, path: expect.stringContaining(OUTBOX_DB) });
    if (r.ok) r.cleanup();
    expect(copies(home)).toEqual([]);
  });

  it("Prism #4875: a neighbour that isn't a SQLite sidecar (delivery-outbox.db-backup/, a dir) doesn't change the verdict", () => {
    const { home, attempt } = world([{ rel: OUTBOX_DB, type: "file", bytes: "db" }, { rel: `${OUTBOX_DB}-backup`, type: "dir" }, { rel: `${OUTBOX_DB}-old`, type: "file", bytes: "x" }]);
    const r = privateSnapshotDb(home, attempt);
    expect(r).toMatchObject({ ok: true, path: expect.stringContaining(OUTBOX_DB) });
    if (r.ok) { expect(readdirSync(join(r.path!, ".."))).toEqual([OUTBOX_DB]); r.cleanup(); }
    // …nor stands in for the DB: with only neighbours, the snapshot has none.
    const only = world([{ rel: `${OUTBOX_DB}-backup`, type: "dir" }]);
    expect(privateSnapshotDb(only.home, only.attempt)).toMatchObject({ ok: true, path: null });
  });

  it.each(["dir", "link"] as const)("the outbox DB listed as a %s is unverifiable: refused, not null", type => {
    const { home, attempt } = world([{ rel: OUTBOX_DB, type }]);
    expect(privateSnapshotDb(home, attempt)).toEqual({ ok: false, reason: `the snapshot's ${OUTBOX_DB} is a ${type}, not a file` });
    expect(copies(home)).toEqual([]);
  });

  it("a sidecar listed as a non-file beside a good DB is refused", () => {
    const { home, attempt } = world([{ rel: OUTBOX_DB, type: "file", bytes: "db" }, { rel: `${OUTBOX_DB}-wal`, type: "link" }]);
    expect(privateSnapshotDb(home, attempt)).toEqual({ ok: false, reason: `the snapshot's ${OUTBOX_DB}-wal is a link, not a file` });
    expect(copies(home)).toEqual([]);
  });

  it("orphan sidecars (a WAL with no DB beside it) are refused, not read as absence", () => {
    const { home, attempt } = world([{ rel: `${OUTBOX_DB}-wal`, type: "file", bytes: "wal" }, { rel: `${OUTBOX_DB}-shm`, type: "file", bytes: "shm" }]);
    expect(privateSnapshotDb(home, attempt)).toEqual({ ok: false, reason: `the snapshot has ${OUTBOX_DB}-wal, ${OUTBOX_DB}-shm but no ${OUTBOX_DB}` });
    expect(copies(home)).toEqual([]);
  });
});
