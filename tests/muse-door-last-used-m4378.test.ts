/**
 * M-4378: a Muse door token's last use (MuseDoorTokens.markUsed), written at most once a minute, kept by create and revoke,
 * and read from a file written before it existed.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MUSE_DOOR_LAST_USED_WRITE_MS, MuseDoorTokens, museDoorTokensPath } from "../src/muse-door-tokens.js";

let dir = "";
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "muse-last-used-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
const stored = () => (JSON.parse(readFileSync(museDoorTokensPath(dir), "utf8")).tokens as Array<{ id: string; lastUsedAt?: string }>);

describe("MuseDoorTokens.markUsed (M-4378)", () => {
  it("writes the first use, then at most once a minute; a clock set back writes again", () => {
    const tokens = new MuseDoorTokens(dir);
    const { record } = tokens.create("t", "person:test:1", "Owner");
    const t0 = Date.parse("2026-12-11T01:00:00.000Z");
    expect(tokens.markUsed(record.id, t0)).toBe(true);
    expect(stored()[0]!.lastUsedAt).toBe("2026-12-11T01:00:00.000Z");
    expect(tokens.markUsed(record.id, t0 + MUSE_DOOR_LAST_USED_WRITE_MS - 1)).toBe(false);
    expect(stored()[0]!.lastUsedAt).toBe("2026-12-11T01:00:00.000Z");
    expect(tokens.markUsed(record.id, t0 + MUSE_DOOR_LAST_USED_WRITE_MS)).toBe(true);
    expect(stored()[0]!.lastUsedAt).toBe("2026-12-11T01:01:00.000Z");
    expect(tokens.markUsed(record.id, t0 - 5_000)).toBe(true);                 // the clock went back: not stuck until it catches up
    expect(stored()[0]!.lastUsedAt).toBe("2026-12-11T00:59:55.000Z");
  });
  it("a revoked or unknown token is not marked", () => {
    const tokens = new MuseDoorTokens(dir);
    const { record } = tokens.create("t", "person:test:1", "Owner");
    tokens.revoke(record.id);
    expect(tokens.markUsed(record.id)).toBe(false);
    expect(tokens.markUsed("00000000-0000-4000-8000-000000000000")).toBe(false);
    expect(stored()[0]!.lastUsedAt).toBeUndefined();
  });
  it("create and revoke keep another token's last use", () => {
    const tokens = new MuseDoorTokens(dir);
    const a = tokens.create("a", "person:test:1", "Owner").record;
    tokens.markUsed(a.id, Date.parse("2026-12-11T01:00:00.000Z"));
    const b = tokens.create("b", "person:test:1", "Owner").record;
    tokens.revoke(b.id);
    expect(tokens.list().find(t => t.id === a.id)!.lastUsedAt).toBe("2026-12-11T01:00:00.000Z");
  });
  it("a file written before last use existed still reads, and its tokens still verify", () => {
    const tokens = new MuseDoorTokens(dir);
    const { record, secret } = tokens.create("t", "person:test:1", "Owner");
    const file = JSON.parse(readFileSync(museDoorTokensPath(dir), "utf8"));
    delete file.tokens[0].lastUsedAt;
    writeFileSync(museDoorTokensPath(dir), JSON.stringify(file));
    expect(new MuseDoorTokens(dir).verify(secret)?.id).toBe(record.id);
    expect(new MuseDoorTokens(dir).list()[0]!.lastUsedAt).toBeUndefined();
  });
});

// #5111 review (Prism): read() refuses a file over 64 KiB, and then no token reads. Revoked rows stay in the file, so one
// near the cap must not be pushed over it: a last-use time or a new token is written only with room left to revoke every
// live token, and a revoke on a file already too full reclaims room (last-use times, then the oldest revoked rows).
describe("the token file never crosses its read limit (M-4378)", () => {
  const MAX = 64 * 1024;
  /** `live` real tokens, then revoked filler rows to exactly MAX - spare bytes. */
  function nearCap(spare: number, live = 1) {
    const tokens = new MuseDoorTokens(dir);
    const made = Array.from({ length: live }, (_, i) => tokens.create(`live ${i}`, "person:test:1", "Owner"));
    const file = JSON.parse(readFileSync(museDoorTokensPath(dir), "utf8"));
    const filler = (i: number) => ({ id: `${String(i).padStart(8, "0")}-0000-4000-8000-000000000000`, verifier: `sha256:${"a".repeat(64)}`,
      label: "x".repeat(64), personId: "person:test:1", personLabel: "Owner", createdAt: "2026-12-01T00:00:00.000Z", revokedAt: "2026-12-01T00:00:00.000Z" });
    const size = () => Buffer.byteLength(JSON.stringify(file) + "\n", "utf8");
    const target = MAX - spare, fillers: Array<{ personLabel: string }> = [];
    // Whole rows while they fit, then the gap closed byte for byte through the fillers' personLabel (valid up to 128).
    for (let i = 0; ; i++) { const r = filler(i); file.tokens.push(r); if (size() > target) { file.tokens.pop(); break; } fillers.push(r); }
    for (const r of fillers) { const gap = target - size(); if (gap <= 0) break; r.personLabel += "x".repeat(Math.min(gap, 128 - r.personLabel.length)); }
    expect(size()).toBe(target);
    writeFileSync(museDoorTokensPath(dir), JSON.stringify(file) + "\n");
    return { made, bytes: size() };
  }
  const fileBytes = () => readFileSync(museDoorTokensPath(dir)).length;

  it("a last-use time that would leave no room to revoke is skipped; the file is unchanged and the token verifies", () => {
    const { made: [a], bytes } = nearCap(50);                                  // room for the time (~40), not for it and a revoke
    expect(new MuseDoorTokens(dir).markUsed(a!.record.id)).toBe(false);
    expect(fileBytes()).toBe(bytes);
    expect(new MuseDoorTokens(dir).verify(a!.secret)?.id).toBe(a!.record.id);
  });
  it("with room for the time and every revoke, the time is written", () => {
    const { made: [a] } = nearCap(200);
    expect(new MuseDoorTokens(dir).markUsed(a!.record.id)).toBe(true);
    expect(fileBytes()).toBeLessThanOrEqual(MAX);
  });
  it("two live tokens near the cap: mark and revoke the first; the second still verifies and the list shows the first revoked", () => {
    const { made: [a, b] } = nearCap(50, 2);
    const tokens = new MuseDoorTokens(dir);
    tokens.markUsed(a!.record.id);
    expect(tokens.revoke(a!.record.id)).toBe(true);
    expect(fileBytes()).toBeLessThanOrEqual(MAX);
    const after = new MuseDoorTokens(dir);
    expect(after.verify(b!.secret)?.id).toBe(b!.record.id);
    expect(after.verify(a!.secret)).toBeNull();
    expect(after.list().find(t => t.id === a!.record.id)!.revokedAt).toEqual(expect.any(String));
    expect(after.revoke(b!.record.id)).toBe(true);                            // and a further revoke still works
    expect(new MuseDoorTokens(dir).verify(b!.secret)).toBeNull();
  });
  it("a file already too full to revoke in place (written before the headroom): the revoke reclaims room and stays readable", () => {
    const { made: [a, b] } = nearCap(50, 2);
    const file = JSON.parse(readFileSync(museDoorTokensPath(dir), "utf8"));
    file.tokens.find((t: { id: string }) => t.id === b!.record.id).lastUsedAt = "2026-12-10T00:00:00.000Z";   // ~40 bytes
    writeFileSync(museDoorTokensPath(dir), JSON.stringify(file) + "\n");
    expect(fileBytes()).toBeGreaterThan(MAX - 22);                            // a revoke in place would cross the limit
    expect(new MuseDoorTokens(dir).revoke(a!.record.id)).toBe(true);
    expect(fileBytes()).toBeLessThanOrEqual(MAX);
    const after = new MuseDoorTokens(dir);
    expect(after.verify(b!.secret)?.id).toBe(b!.record.id);
    expect(after.verify(a!.secret)).toBeNull();
    expect(after.list().find(t => t.id === a!.record.id)!.revokedAt).toEqual(expect.any(String));
  });
  it("…and with no last-use times to drop, the oldest revoked rows make the room", () => {
    const { made: [a, b] } = nearCap(10, 2);                                  // a revoke in place (22 bytes) would cross
    const before = new MuseDoorTokens(dir).list().length;
    expect(new MuseDoorTokens(dir).revoke(a!.record.id)).toBe(true);
    expect(fileBytes()).toBeLessThanOrEqual(MAX);
    const after = new MuseDoorTokens(dir);
    expect(after.list().length).toBeLessThan(before);                         // an old revoked filler row went
    expect(after.verify(b!.secret)?.id).toBe(b!.record.id);
    expect(after.list().find(t => t.id === a!.record.id)!.revokedAt).toEqual(expect.any(String));
  });
  it("a new token that would leave no room to revoke is refused; the file is unchanged", () => {
    const { made: [a], bytes } = nearCap(200);
    expect(() => new MuseDoorTokens(dir).create("another", "person:test:1", "Owner")).toThrow(/too large/);
    expect(fileBytes()).toBe(bytes);
    expect(new MuseDoorTokens(dir).verify(a!.secret)?.id).toBe(a!.record.id);
  });
});
