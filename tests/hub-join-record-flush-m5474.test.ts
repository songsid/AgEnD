/** M-5474: a read of the Hub join record flushes each version of it once, not every time. Real files; fsync counted, and failed on demand. */
import { afterEach, describe, expect, it, vi } from "vitest";
const disk = vi.hoisted(() => ({ flushes: 0, fail: false, failFrom: Infinity, alike: false }));
vi.mock("node:fs", async original => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, fsyncSync(fd: number) {
    disk.flushes++;
    if (disk.fail || disk.flushes >= disk.failFrom) throw Object.assign(Error("Owned fsync failure"), { code: "EIO" });
    fs.fsyncSync(fd);
  }, lstatSync(path: string, options?: any) {
    // alike: a reused inode number within one tick of the file clock, so the version of a new record equals the old one's.
    return disk.alike && options?.bigint ? { dev: 1n, ino: 1n, size: 1n, mtimeNs: 1n, ctimeNs: 1n } : fs.lstatSync(path, options);
  } };
});
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CompanyJoinController } from "../src/hub/join/local.js";
import { companyIdentityDigest } from "../src/hub/join/protocol.js";
import { companyBindingSettled, companyJoinConnecting, createLocalJoin, currentLocalJoinId, localJoinPath, readLocalJoin, saveLocalJoin } from "../src/hub/join/local-journal.js";
import { createJoinPrivate } from "../src/hub/join/private.js";

const homes: string[] = [];
afterEach(() => { disk.fail = false; disk.failFrom = Infinity; disk.alike = false; for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });
/** The record plus company-joins, hub-member and the home; the pointer lies one folder higher. */
const RECORD = 4, POINTER = 3;
const flushes = (run: () => unknown): number => { const before = disk.flushes; run(); return disk.flushes - before; };
const times = (n: number, run: () => unknown) => () => { for (let i = 0; i < n; i++) run(); };

/** A join record as the real join controller leaves it. */
async function joined() {
  const home = mkdtempSync(join(tmpdir(), "join-flush-")); chmodSync(home, 0o700); homes.push(home);
  const issuer = generateKeyPairSync("ed25519"), hub = { hubId: randomUUID(), webOrigin: "https://hub.example.test", memberOrigin: "https://hub.example.test:9443",
    spkiSha256: "a".repeat(64), issuerPublicKey: issuer.publicKey.export({ type: "spki", format: "pem" }).toString() };
  const controller = new CompanyJoinController({ home, schedule: false,
    client: { discover: async () => ({ v: 1 as const, hub, identityDigest: companyIdentityDigest(hub), certificatePem: "", features: ["company-join-v1"] }),
      command: async (binding: any) => ({ requestId: binding.requestId, expiresAt: Date.now() + 600_000, browserAction: hub.webOrigin + "/hub/join/open" }) } as any,
    snapshot: () => ({ membership: false, binding: null }), enableMembership() {}, activate() {}, link: () => "offline" });
  const session = { ownerKey: {}, sessionId: "b".repeat(64), authorityEpoch: 1, hostHere: true, current: () => true };
  try { await controller.start({ address: hub.webOrigin, label: "Fleet", fleetOrigin: "http://127.0.0.1:4444" }, { session, confirmedCurrent: () => true }); }
  finally { controller.close(); }
  const id = currentLocalJoinId(home)!, read = () => readLocalJoin(home, id);
  const save = (reason: string) => saveLocalJoin(home, { ...read(), reason }, () => true);
  save("first"); // a version no read has seen yet
  return { home, hub, id, read, save, file: join(home, localJoinPath(id)) };
}

describe("a read of the join record", () => {
  it("flushes an unchanged record once, however often it is read", async () => {
    const w = await joined();
    expect(flushes(w.read)).toBe(RECORD);
    expect(flushes(times(200, w.read))).toBe(0);
  });
  it("so do the checks behind it and the pointer to the current join", async () => {
    const w = await joined(), profileDigest = "c".repeat(64), active = { ...w.read(), stage: "active" as const, profileDigest };
    saveLocalJoin(w.home, active, () => true);
    const marker = { operationId: w.id, profileDigest, journalCommitId: active.journalCommitId };
    createJoinPrivate(w.home, "hub-member/state.json", JSON.stringify({ companyJoin: marker }));
    currentLocalJoinId(w.home);
    expect(flushes(() => expect(companyBindingSettled(w.home, marker, w.hub.hubId, profileDigest)).toBe(true))).toBe(RECORD);
    expect(flushes(times(200, () => { companyBindingSettled(w.home, marker, w.hub.hubId, profileDigest); companyJoinConnecting(w.home, Date.now()); currentLocalJoinId(w.home); }))).toBe(0);
    copyFileSync(join(w.home, "hub-member/company-join-current.json"), join(w.home, "copy")); renameSync(join(w.home, "copy"), join(w.home, "hub-member/company-join-current.json"));
    expect(flushes(times(3, () => currentLocalJoinId(w.home)))).toBe(POINTER);
  });
  it("flushes a changed record again: saved here, or replaced by another process with the same bytes", async () => {
    const w = await joined(); w.read();
    w.save("second"); expect(flushes(w.read)).toBe(RECORD); expect(w.read().reason).toBe("second"); expect(flushes(w.read)).toBe(0);
    copyFileSync(w.file, `${w.file}.other`); renameSync(`${w.file}.other`, w.file);
    expect(flushes(w.read)).toBe(RECORD); expect(flushes(w.read)).toBe(0);
  });
  it("flushes again when a folder above the untouched record was replaced", async () => {
    const w = await joined(); w.read();
    renameSync(join(w.home, "hub-member"), join(w.home, "aside")); mkdirSync(join(w.home, "hub-member"), { mode: 0o700 });
    renameSync(join(w.home, "aside/company-joins"), join(w.home, "hub-member/company-joins"));
    expect(flushes(w.read)).toBe(RECORD); expect(flushes(w.read)).toBe(0);
  });
  it("is refused until a failed flush has succeeded, whether the read's own or that of the write before it", async () => {
    const w = await joined(); disk.fail = true;
    expect(w.read).toThrow("Owned fsync failure"); expect(w.read).toThrow("Owned fsync failure");
    disk.fail = false; expect(flushes(w.read)).toBe(RECORD); expect(flushes(w.read)).toBe(0);
    // The write's own flush (its temporary file, then the folder) works; the one of the new record fails after it is in place.
    const record = w.read(); disk.failFrom = disk.flushes + 3;
    expect(() => saveLocalJoin(w.home, { ...record, reason: "visible" }, () => true)).toThrow("Owned fsync failure");
    expect(JSON.parse(readFileSync(w.file, "utf8")).reason).toBe("visible");
    expect(w.read).toThrow("Owned fsync failure");
    disk.failFrom = Infinity; expect(flushes(w.read)).toBe(RECORD); expect(flushes(w.read)).toBe(0);
  });
  it("a record written here is new to the next read even if nothing in its file's data tells it from the old one", async () => {
    const w = await joined(), record = w.read(); disk.alike = true; w.read(); expect(flushes(w.read)).toBe(0);
    disk.failFrom = disk.flushes + 3;
    expect(() => saveLocalJoin(w.home, { ...record, reason: "visible" }, () => true)).toThrow("Owned fsync failure");
    disk.failFrom = Infinity; expect(flushes(w.read)).toBe(RECORD); expect(flushes(w.read)).toBe(0);
    rmSync(w.file); disk.failFrom = disk.flushes + 2;                                          // created anew: the file itself, then the full flush
    expect(() => createLocalJoin(w.home, record, () => true)).toThrow("Owned fsync failure");
    disk.failFrom = Infinity; expect(flushes(w.read)).toBe(RECORD); expect(flushes(w.read)).toBe(0);
  });
  it("a write is flushed in full every time, as before", async () => {
    const w = await joined(), record = w.read(), save = () => saveLocalJoin(w.home, record, () => true);
    const once = flushes(save); expect(once).toBeGreaterThan(RECORD);
    expect(flushes(times(5, save))).toBe(5 * once);
  });
});
