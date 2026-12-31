// M-3770 slice 2.3 (design update-transaction §5.5): the restore on a real temp home — the snapshot's scope back
// exactly, the new state in replaced/, excluded state untouched, containers kept in place — and a crash injected at
// every step boundary (every rename, every fsync, before every log line, including before the first `aside` line),
// each retried to the same end state. Plus the states the retry table hands to manual-recovery.
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { goBackChanges, snapshotChanges } from "../src/update-goback.js";
import { AgentSecretStore } from "../src/agent-secret-store.js";
import { takeSnapshot } from "../src/update-snapshot.js";
import { REPLACED_DIR, RESTORE_LOG, restoreHome, type RestoreIo } from "../src/update-restore.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (p = "restore-") => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
const gone = { proveWritersGone: () => ({ ok: true as const }) };

/** A home and its attempt: seeded, snapshotted, then changed by "the new version". */
function scenario(): { home: string; attempt: string } {
  const root = tmp(), home = join(root, "home"), attempt = join(root, "attempt");
  mkdirSync(home); mkdirSync(attempt);
  writeFileSync(join(home, "fleet.yaml"), "version: old\n");
  mkdirSync(join(home, "hub", "deep"), { recursive: true });                           // a unit: a nested directory
  writeFileSync(join(home, "hub", "deep", "a.json"), "old-a"); writeFileSync(join(home, "hub", "b.json"), "old-b");
  mkdirSync(join(home, "instances", "a"), { recursive: true });                        // a container (output.log excluded)
  writeFileSync(join(home, "instances", "a", "session.jsonl"), "old-session"); writeFileSync(join(home, "instances", "a", "output.log"), "log-1");
  chmodSync(join(home, "instances", "a"), 0o750);
  writeFileSync(join(home, "removed-later.json"), "only-in-snapshot");                 // manifest-only after the change
  symlinkSync("fleet.yaml", join(home, "fleet-link"));
  mkdirSync(join(home, "workspaces", "w"), { recursive: true }); writeFileSync(join(home, "workspaces", "w", "f"), "w1");   // excluded
  const snap = takeSnapshot(home, attempt, gone);
  if (!snap.ok) throw new Error(snap.reason);
  // The new version: a migrated fleet.yaml, changed and new files, a new directory, a removed file, a re-pointed link,
  // and excluded state that moves on (it must be left alone).
  writeFileSync(join(home, "fleet.yaml"), "version: new\nmigrated: true\n");
  writeFileSync(join(home, "hub", "deep", "a.json"), "new-a"); writeFileSync(join(home, "hub", "new.db"), "new-db");
  mkdirSync(join(home, "new-dir", "x"), { recursive: true }); writeFileSync(join(home, "new-dir", "x", "y"), "new");   // new-only directory
  writeFileSync(join(home, "new-file.json"), "new");                                    // new-only file
  rmSync(join(home, "removed-later.json"));
  writeFileSync(join(home, "instances", "a", "session.jsonl"), "new-session"); writeFileSync(join(home, "instances", "a", "output.log"), "log-2");
  chmodSync(join(home, "instances", "a"), 0o700);
  rmSync(join(home, "fleet-link")); symlinkSync("elsewhere", join(home, "fleet-link"));
  writeFileSync(join(home, "workspaces", "w", "f"), "w2");
  return { home, attempt };
}

/** Everything under a directory (excluded state included), by content: the end state to compare. */
function state(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const visit = (rel: string) => {
    if (!existsSync(rel ? join(dir, rel) : dir)) return;
    for (const n of readdirSync(rel ? join(dir, rel) : dir).sort()) {
      const r = rel ? `${rel}/${n}` : n, st = lstatSync(join(dir, r));
      if (st.isSymbolicLink()) out[r] = `link:${readlinkSync(join(dir, r))}`;
      else if (st.isDirectory()) { out[r] = `dir:${(st.mode & 0o777).toString(8)}`; visit(r); }
      else out[r] = `file:${createHash("sha256").update(readFileSync(join(dir, r))).digest("hex").slice(0, 12)}`;
    }
  };
  visit("");
  return out;
}

describe("M-3770 §5.5: the restore", () => {
  it.each([false, true])("keeps current secrets through a restore (older manifest includes the store: %s)", legacy => {
    const home = tmp(), attempt = tmp();
    const store = new AgentSecretStore(home, "atlas");
    writeFileSync(join(home, "fleet.yaml"), "version: old\n");
    store.put("token", "fixture-before-update", { savedBy: "owner", level: "secret" });
    mkdirSync(join(home, "secret-migrations"));
    const receipt = join(home, "secret-migrations", "receipt");
    writeFileSync(receipt, "pending");
    store.put("revoked", "fixture-revoked", { savedBy: "owner", level: "secret" });
    const snapshot = takeSnapshot(home, attempt, gone);
    if (!snapshot.ok) throw new Error(snapshot.reason);
    expect(snapshot.manifest.entries.map(entry => entry.rel)).toEqual(["fleet.yaml"]);
    let skippedEntries = 0;
    if (legacy) {
      // Older builds include unknown directories. Model a full verified snapshot from one of those builds.
      const tree = join(attempt, "snapshot");
      for (const folder of ["agent-secrets", "secret-keys", "secret-migrations"]) {
        cpSync(join(home, folder), join(tree, folder), { recursive: true });
      }
      const entries = readdirSync(tree, { recursive: true, encoding: "utf8" }).map(rel => {
        const file = join(tree, rel), st = lstatSync(file), mode = st.mode & 0o7777;
        return st.isDirectory() ? { rel, type: "dir", mode } : {
          rel, type: "file", mode, size: st.size, sha256: createHash("sha256").update(readFileSync(file)).digest("hex"),
        };
      });
      skippedEntries = entries.length - snapshot.manifest.entries.length;
      writeFileSync(join(attempt, "snapshot.json"), JSON.stringify({ ...snapshot.manifest, entries }));
    }

    writeFileSync(receipt, "complete");
    store.delete("revoked");
    if (legacy) {
      const updatedHome = tmp(), oldPair = tmp();
      new AgentSecretStore(updatedHome, "atlas").put("token", "fixture-after-update", { savedBy: "owner", level: "secret" });
      for (const folder of ["agent-secrets", "secret-keys"]) {
        renameSync(join(home, folder), join(oldPair, folder));
        renameSync(join(updatedHome, folder), join(home, folder));
      }
    } else {
      store.put("token", "fixture-after-update", { savedBy: "owner", replace: true });
    }
    writeFileSync(join(home, "fleet.yaml"), "version: new\n");
    const savedPaths = ["agent-secrets/atlas/token.enc", "secret-keys/agent-secrets.key"].map(rel => join(home, rel));
    const bytes = savedPaths.map(path => readFileSync(path));
    const manifestPath = join(attempt, "snapshot.json"), originalManifest = readFileSync(manifestPath);
    const current = tmp();
    expect(takeSnapshot(home, current, gone).ok).toBe(true);
    expect(goBackChanges(home, attempt)).toEqual({ ok: true, changed: ["fleet.yaml"] });
    expect(snapshotChanges(attempt, current)).toEqual({ ok: true, changed: ["fleet.yaml"] });
    expect(restoreHome(home, attempt, gone)).toEqual({ ok: true });
    expect(restoreHome(home, attempt, gone)).toEqual({ ok: true });
    expect(readFileSync(join(home, "fleet.yaml"), "utf8")).toBe("version: old\n");
    expect(readFileSync(manifestPath)).toEqual(originalManifest);
    expect(readFileSync(receipt, "utf8")).toBe("complete");
    expect(savedPaths.map(path => readFileSync(path))).toEqual(bytes);
    const preserveLines = readFileSync(join(attempt, RESTORE_LOG), "utf8").trim().split("\n")
      .map(line => JSON.parse(line)).filter(line => line.step === "agent-secrets-preserved");
    expect(preserveLines).toEqual(legacy ? [{ step: "agent-secrets-preserved", skippedEntries }] : []);

    const restored = new AgentSecretStore(home, "atlas");
    expect(restored.get("token", "raw")).toBe("fixture-after-update");
    expect(() => restored.get("revoked", "raw")).toThrow("not_found");
  });

  it("puts the snapshot's scope back exactly, moves the new state to replaced/, keeps containers and excluded state", () => {
    const { home, attempt } = scenario();
    expect(restoreHome(home, attempt, gone)).toEqual({ ok: true });
    expect(readFileSync(join(home, "fleet.yaml"), "utf8")).toBe("version: old\n");
    expect(readFileSync(join(home, "hub", "deep", "a.json"), "utf8")).toBe("old-a");
    expect(existsSync(join(home, "hub", "new.db"))).toBe(false);
    expect(existsSync(join(home, "new-dir"))).toBe(false);
    expect(existsSync(join(home, "new-file.json"))).toBe(false);
    expect(readFileSync(join(home, "removed-later.json"), "utf8")).toBe("only-in-snapshot");
    expect(readlinkSync(join(home, "fleet-link"))).toBe("fleet.yaml");
    expect(readFileSync(join(home, "instances", "a", "session.jsonl"), "utf8")).toBe("old-session");
    expect(lstatSync(join(home, "instances", "a")).mode & 0o777).toBe(0o750);                      // the container's mode, restored
    // Excluded state is never touched: the container stayed in place, and its excluded child kept the new value.
    expect(readFileSync(join(home, "instances", "a", "output.log"), "utf8")).toBe("log-2");
    expect(readFileSync(join(home, "workspaces", "w", "f"), "utf8")).toBe("w2");
    // The new version's state, in replaced/.
    const r = join(attempt, REPLACED_DIR);
    expect(readFileSync(join(r, "fleet.yaml"), "utf8")).toBe("version: new\nmigrated: true\n");
    expect(readFileSync(join(r, "hub", "new.db"), "utf8")).toBe("new-db");
    expect(readFileSync(join(r, "new-dir", "x", "y"), "utf8")).toBe("new");
    expect(readFileSync(join(r, "new-file.json"), "utf8")).toBe("new");
    expect(existsSync(join(r, "instances", "a", "output.log"))).toBe(false);
    // S-334: after `verified`, the web sign-in step (no withdrawn sign-in comes back) is the last line.
    expect(readFileSync(join(attempt, RESTORE_LOG), "utf8").trim().split("\n").slice(-3)).toEqual([JSON.stringify({ step: "verified" }), JSON.stringify({ step: "web-signin" }), JSON.stringify({ step: "credentials" })]);
    // A retry after `verified` changes nothing.
    const before = state(home);
    expect(restoreHome(home, attempt, gone)).toEqual({ ok: true });
    expect(state(home)).toEqual(before);
  });

  it("full IP addresses of the Hub's audit are never in a snapshot, and going back deletes them, also after a crash (M-5866)", () => {
    const { home, attempt } = scenario(), root = tmp(), again = join(root, "attempt"), folder = join(home, "hub", "audit"), file = join(folder, "addresses-00000000-0000-4000-8000-0000000000e1.sqlite");
    mkdirSync(again); mkdirSync(folder); writeFileSync(join(folder, "record.sqlite"), "events-1"); writeFileSync(file, "203.0.113.9"); writeFileSync(`${file}-journal`, "203.0.113.9");
    const snap = takeSnapshot(home, again, gone); expect(snap.ok).toBe(true);
    expect(Object.values(state(again)).join()).not.toContain("203.0.113.9"); expect(existsSync(join(again, "snapshot", "hub", "audit", "record.sqlite"))).toBe(false);
    writeFileSync(join(folder, "record.sqlite"), "events-2"); writeFileSync(file, "203.0.113.10");
    // Gone before anything moves, so a crash right after leaves none.
    let crash = true; const io: RestoreIo = { step: name => { if (crash && name === "header") { crash = false; throw new Error("crash"); } } };
    expect(() => restoreHome(home, again, { ...gone, io })).toThrow("crash"); expect(readdirSync(folder)).toEqual(["record.sqlite"]);
    expect(restoreHome(home, again, gone)).toEqual({ ok: true }); expect(readdirSync(folder)).toEqual(["record.sqlite"]); expect(readFileSync(join(folder, "record.sqlite"), "utf8")).toBe("events-2");
    expect(Object.values(state(again)).join()).not.toContain("203.0.113");
    // Back to a version from before there was an audit record at all: nothing of them stays either.
    writeFileSync(file, "203.0.113.11"); expect(restoreHome(home, attempt, gone)).toEqual({ ok: true }); expect(existsSync(file)).toBe(false); expect(readFileSync(join(home, "hub", "b.json"), "utf8")).toBe("old-b");
  });

  it.each(["none", "after the update", "before it", "in an older updater's backup"])("the audit log's record stays through going back, with who its codes stand for (S-1539): in the backup or made %s", when => {
    const { home } = scenario(), attempt = join(tmp(), "attempt"), folder = join(home, "hub", "audit"), files = ["record.sqlite", "record.sqlite-wal", "people.sqlite"];
    const write = (dir: string, text: string) => { mkdirSync(dir, { recursive: true }); for (const f of files) writeFileSync(join(dir, f), `${text} ${f}`); };
    mkdirSync(attempt); writeFileSync(join(home, "hub", "hub.sqlite.txt"), "hub-1"); if (when === "before it" || when.startsWith("in an")) write(folder, "events-1");
    expect(takeSnapshot(home, attempt, gone).ok).toBe(true);
    const copied = join(attempt, "snapshot", "hub", "audit"); expect(existsSync(copied) ? readdirSync(copied) : []).toEqual([]);
    if (when.startsWith("in an")) {   // it copied them too, and wrote them down
      const path = join(attempt, "snapshot.json"), manifest = JSON.parse(readFileSync(path, "utf8")) as { entries: object[] };
      for (const f of files) { const text = `events-1 ${f}`; writeFileSync(join(copied, f), text, { mode: 0o644 }); chmodSync(join(copied, f), 0o644);
        manifest.entries.push({ rel: `hub/audit/${f}`, type: "file", mode: 0o644, size: text.length, sha256: createHash("sha256").update(text).digest("hex") }); }
      writeFileSync(path, JSON.stringify(manifest));
    }
    writeFileSync(join(home, "hub", "hub.sqlite.txt"), "hub-2"); if (when !== "none") write(folder, "events-2");
    expect(restoreHome(home, attempt, gone)).toEqual({ ok: true });
    expect(readFileSync(join(home, "hub", "hub.sqlite.txt"), "utf8")).toBe("hub-1");
    if (when === "none") expect(existsSync(folder)).toBe(false);
    else for (const f of files) expect(readFileSync(join(folder, f), "utf8")).toBe(`events-2 ${f}`);
  });

  it.runIf(process.getuid?.() !== 0)("addresses that can't be deleted: nothing is moved; once they can be, the restore completes with the events kept (M-5866)", () => {
    const { home } = scenario(), attempt = join(tmp(), "attempt"), folder = join(home, "hub", "audit"), record = join(folder, "record.sqlite"), file = join(folder, "addresses-00000000-0000-4000-8000-0000000000e1.sqlite");
    mkdirSync(attempt); mkdirSync(folder); writeFileSync(record, "events"); writeFileSync(file, "203.0.113.9");
    expect(takeSnapshot(home, attempt, gone).ok).toBe(true); const before = readFileSync(join(home, "fleet.yaml"), "utf8");
    writeFileSync(join(home, "fleet.yaml"), "version: newer\n");
    const refused = { ok: false, manual: false, reason: "stored IP addresses in hub/audit/addresses-00000000-0000-4000-8000-0000000000e1.sqlite can't be deleted. Remove that file by hand." };
    chmodSync(folder, 0o500);
    try {
      expect(restoreHome(home, attempt, gone)).toEqual(refused); expect(restoreHome(home, attempt, gone), "again, while it still refuses").toEqual(refused);
      expect(readFileSync(join(home, "fleet.yaml"), "utf8")).toBe("version: newer\n"); expect(existsSync(join(attempt, RESTORE_LOG))).toBe(false); expect(existsSync(file)).toBe(true);
      // Two of them: one is named after the other, never the folder, which holds the events as well.
      chmodSync(folder, 0o700); writeFileSync(`${file}-journal`, "203.0.113.9"); chmodSync(folder, 0o500); expect(restoreHome(home, attempt, gone)).toEqual(refused);
    } finally { chmodSync(folder, 0o700); }
    expect(restoreHome(home, attempt, gone)).toEqual({ ok: true }); expect(readdirSync(folder)).toEqual(["record.sqlite"]);
    expect(readFileSync(record, "utf8")).toBe("events"); expect(readFileSync(join(home, "fleet.yaml"), "utf8")).toBe(before);
  });

  it("a restore that ends in manual recovery leaves no address; one whose Hub or writers may still run touches nothing (M-5866)", () => {
    const { home, attempt } = scenario(), folder = join(home, "hub", "audit"), file = join(folder, "addresses-00000000-0000-4000-8000-0000000000e1.sqlite"), log = join(attempt, RESTORE_LOG);
    mkdirSync(folder); writeFileSync(join(folder, "record.sqlite"), "events"); writeFileSync(join(folder, "address-switch.json"), "{}");
    const ends = (reason: RegExp, manual: boolean, kept: boolean, deps = {}) => {
      writeFileSync(file, "203.0.113.9"); const before = state(home);
      expect(restoreHome(home, attempt, { ...gone, ...deps })).toMatchObject({ ok: false, manual, reason: expect.stringMatching(reason) });
      expect(existsSync(file), String(reason)).toBe(kept); if (kept) expect(state(home)).toEqual(before);
      expect(readdirSync(folder)).toEqual(expect.arrayContaining(["address-switch.json", "record.sqlite"]));
    };
    writeFileSync(log, "damaged\n"); ends(/header can't be read/, true, false); rmSync(log);
    ends(/a writer appeared/, false, true, { proveWritersGone: () => ({ ok: false, reason: "pid 7" }) });
    writeFileSync(join(home, "hub", "hub.sqlite"), "hub"); ends(/needs an owner lease/, true, true); ends(/in use/, false, true, { takeHubRestoreLease: () => { throw new Error("in use"); } });
    const lease = { takeHubRestoreLease: () => ({ release: () => undefined }) };
    ends(/a writer appeared/, false, true, { ...lease, proveWritersGone: () => ({ ok: false, reason: "pid 7" }) });
    writeFileSync(join(attempt, "snapshot", "fleet.yaml"), "changed"); ends(/doesn't verify/, true, false, lease);
    rmSync(join(attempt, "snapshot.json")); ends(/manifest can't be read/, true, false, lease);
  });

  it("the snapshot itself is never modified", () => {
    const { home, attempt } = scenario();
    const snap = state(join(attempt, "snapshot"));
    restoreHome(home, attempt, gone);
    expect(state(join(attempt, "snapshot"))).toEqual(snap);
  });

  it("a crash at EVERY step boundary, then a retry, ends in the same state as an uninterrupted restore", () => {
    const ref = scenario();
    let steps = 0;
    expect(restoreHome(ref.home, ref.attempt, { ...gone, io: { step: () => { steps++; } } })).toEqual({ ok: true });
    const want = { home: state(ref.home), replaced: state(join(ref.attempt, REPLACED_DIR)) };
    expect(steps).toBeGreaterThan(20);
    for (let k = 1; k <= steps; k++) {
      const s = scenario();
      let n = 0;
      const crashing: RestoreIo = { step: name => { if (++n === k) throw new Error(`crash at ${k} (${name})`); } };
      expect(() => restoreHome(s.home, s.attempt, { ...gone, io: crashing }), `step ${k}`).toThrow(/crash at/);
      expect(restoreHome(s.home, s.attempt, gone), `retry after step ${k}`).toEqual({ ok: true });
      expect(state(s.home), `home after step ${k}`).toEqual(want.home);
      expect(state(join(s.attempt, REPLACED_DIR)), `replaced after step ${k}`).toEqual(want.replaced);
    }
  }, 120_000);

  it("a torn last line, then a SECOND crash at later boundaries, then a retry: still the same end state (Fable #4525 F1)", () => {
    const ref = scenario();
    let steps = 0;
    restoreHome(ref.home, ref.attempt, { ...gone, io: { step: () => { steps++; } } });
    const want = { home: state(ref.home), replaced: state(join(ref.attempt, REPLACED_DIR)) };
    const crashAt = (k: number): RestoreIo => { let n = 0; return { step: name => { if (++n === k) throw new Error(`crash at ${k} (${name})`); } }; };
    for (let k = 1; k < steps; k++) {
      for (const later of [1, 2, 3, 5, 8]) {
        const s = scenario();
        expect(() => restoreHome(s.home, s.attempt, { ...gone, io: crashAt(k) })).toThrow(/crash at/);
        if (!existsSync(join(s.attempt, RESTORE_LOG))) continue;
        appendFileSync(join(s.attempt, RESTORE_LOG), "{\"u\":\"tor");                                      // torn: no newline
        try { restoreHome(s.home, s.attempt, { ...gone, io: crashAt(later) }); } catch { /* the second crash */ }
        expect(readFileSync(join(s.attempt, RESTORE_LOG), "utf8")).not.toContain("{\"u\":\"tor{");             // nothing glued on
        expect(restoreHome(s.home, s.attempt, gone), `crash ${k}, torn, crash +${later}`).toEqual({ ok: true });
        expect(state(s.home)).toEqual(want.home);
        expect(state(join(s.attempt, REPLACED_DIR))).toEqual(want.replaced);
      }
    }
  }, 300_000);

  it("a directory made after the snapshot that holds excluded state stays, its new included child set aside (Fable #4525 F2)", () => {
    const s = scenario();
    mkdirSync(join(s.home, "instances", "b", "muse-xdg"), { recursive: true }); writeFileSync(join(s.home, "instances", "b", "muse-xdg", "x"), "cli");
    writeFileSync(join(s.home, "instances", "b", "session.jsonl"), "new agent");
    expect(restoreHome(s.home, s.attempt, gone)).toEqual({ ok: true });
    expect(readFileSync(join(s.home, "instances", "b", "muse-xdg", "x"), "utf8")).toBe("cli");                  // excluded: kept
    expect(existsSync(join(s.home, "instances", "b", "session.jsonl"))).toBe(false);
    expect(readFileSync(join(s.attempt, REPLACED_DIR, "instances", "b", "session.jsonl"), "utf8")).toBe("new agent");
    // The variant with only excluded state in it.
    const t = scenario();
    mkdirSync(join(t.home, "instances", "c", "muse-xdg"), { recursive: true });
    expect(restoreHome(t.home, t.attempt, gone)).toEqual({ ok: true });
    expect(existsSync(join(t.home, "instances", "c", "muse-xdg"))).toBe(true);
  });

  it("a new container's included child that reappears before the check is still refused", () => {
    const s = scenario();
    mkdirSync(join(s.home, "instances", "b", "muse-xdg"), { recursive: true });
    writeFileSync(join(s.home, "instances", "b", "session.jsonl"), "new agent");
    expect(restoreHome(s.home, s.attempt, { ...gone, io: { step: name => { if (name === "log:containers") writeFileSync(join(s.home, "instances", "b", "late.json"), "x"); } } }))
      .toMatchObject({ ok: false, manual: true, reason: expect.stringMatching(/instances\/b\/late\.json is in the home but not in the snapshot/) });
  });
});

describe("M-3770 §5.5: the states the table doesn't cover go to manual-recovery", () => {
  it("a unit present both in the home and in replaced/ (a both-unit), or with another identity: manual", () => {
    const s = scenario();
    let n = 0;
    expect(() => restoreHome(s.home, s.attempt, { ...gone, io: { step: name => { if (name.startsWith("rename-aside:fleet.yaml") && ++n === 1) throw new Error("crash"); } } })).toThrow();
    writeFileSync(join(s.home, "fleet.yaml"), "someone wrote it back");                         // now in both places
    expect(restoreHome(s.home, s.attempt, gone)).toMatchObject({ ok: false, manual: true, reason: expect.stringMatching(/fleet\.yaml is in a state/) });
  });

  it.each([
    ["units", "runtime-linux-machines.json", "paired Linux"],
    ["containers", "runtime-linux-machines.json", "paired Linux"],
    ["units", "assistant-inbox", "personal assistant inbox"],
    ["containers", "assistant-inbox", "personal assistant inbox"],
  ])("refuse an older restore plan with %s touching %s", (part, file, reason) => {
    const s = scenario();
    writeFileSync(join(s.home, file), "revoked");
    expect(() => restoreHome(s.home, s.attempt, { ...gone, io: { step: name => {
      if (name === "header") throw Error("interrupt");
    } } })).toThrow("interrupt");
    const path = join(s.attempt, RESTORE_LOG);
    const header = JSON.parse(readFileSync(path, "utf8"));
    header[part].push(part === "units" ? { rel: file } : file);
    writeFileSync(path, JSON.stringify(header) + "\n");
    expect(restoreHome(s.home, s.attempt, gone)).toMatchObject({
      ok: false, manual: true, reason: expect.stringContaining(reason),
    });
    expect(readFileSync(join(s.home, file), "utf8")).toBe("revoked");
  });

  it("a unit replaced (another identity) between the plan and its move: manual — never moved aside as if it were the planned one", () => {
    const s = scenario();
    expect(() => restoreHome(s.home, s.attempt, { ...gone, io: { step: name => { if (name === "header") throw new Error("crash after the plan"); } } })).toThrow();
    rmSync(join(s.home, "fleet.yaml")); writeFileSync(join(s.home, "fleet.yaml"), "a new inode");
    expect(restoreHome(s.home, s.attempt, gone)).toMatchObject({ ok: false, manual: true, reason: expect.stringMatching(/fleet\.yaml is in a state/) });
    expect(existsSync(join(s.attempt, REPLACED_DIR, "fleet.yaml"))).toBe(false);
  });

  it("a present unit matching neither the plan nor the snapshot after its aside: manual", () => {
    const s = scenario();
    expect(() => restoreHome(s.home, s.attempt, { ...gone, io: { step: name => { if (name === "log:aside:fleet.yaml") throw new Error("crash"); } } })).toThrow();
    writeFileSync(join(s.home, "fleet.yaml"), "a stranger");
    expect(restoreHome(s.home, s.attempt, gone)).toMatchObject({ ok: false, manual: true, reason: expect.stringMatching(/fleet\.yaml is present and matches neither/) });
  });

  it("a snapshot that no longer verifies, or a log for another snapshot: manual, before anything moves", () => {
    const s = scenario();
    writeFileSync(join(s.attempt, "snapshot", "fleet.yaml"), "tampered");
    expect(restoreHome(s.home, s.attempt, gone)).toMatchObject({ ok: false, manual: true, reason: expect.stringMatching(/doesn't verify/) });
    expect(readFileSync(join(s.home, "fleet.yaml"), "utf8")).toBe("version: new\nmigrated: true\n");
    const c = scenario();
    writeFileSync(join(c.attempt, RESTORE_LOG), "{not a header\n");
    expect(restoreHome(c.home, c.attempt, gone)).toMatchObject({ ok: false, manual: true, reason: expect.stringMatching(/header can't be read/) });
    const t = scenario();
    writeFileSync(join(t.attempt, RESTORE_LOG), JSON.stringify({ schema: 1, manifestSha256: "0".repeat(64), units: [], containers: [] }) + "\n");
    expect(restoreHome(t.home, t.attempt, gone)).toMatchObject({ ok: false, manual: true, reason: expect.stringMatching(/header doesn't match/) });
  });

  it("the final exact-set check catches what the plan never saw: a stray file appearing in a container, or a restored file changed", () => {
    const s = scenario();
    expect(restoreHome(s.home, s.attempt, { ...gone, io: { step: name => { if (name === "log:containers") writeFileSync(join(s.home, "instances", "a", "stray.json"), "x"); } } }))
      .toMatchObject({ ok: false, manual: true, reason: expect.stringMatching(/instances\/a\/stray\.json is in the home but not in the snapshot/) });
    const t = scenario();
    expect(restoreHome(t.home, t.attempt, { ...gone, io: { step: name => { if (name === "log:containers") writeFileSync(join(t.home, "fleet.yaml"), "changed again"); } } }))
      .toMatchObject({ ok: false, manual: true, reason: expect.stringMatching(/fleet\.yaml doesn't match/) });
    const u = scenario();
    expect(restoreHome(u.home, u.attempt, { ...gone, io: { step: name => { if (name === "log:containers") rmSync(join(u.home, "removed-later.json")); } } }))
      .toMatchObject({ ok: false, manual: true, reason: expect.stringMatching(/removed-later\.json is missing/) });
  });

  it("a writer appearing during the restore: not verified (retryable), and the retry completes", () => {
    const s = scenario();
    expect(restoreHome(s.home, s.attempt, { proveWritersGone: () => ({ ok: false, reason: "pid 7" }) })).toEqual({ ok: false, manual: false, reason: expect.stringMatching(/pid 7/) });
    expect(readFileSync(join(s.attempt, RESTORE_LOG), "utf8")).not.toContain("verified");
    expect(restoreHome(s.home, s.attempt, gone)).toEqual({ ok: true });
  });
});
