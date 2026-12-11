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
// near the cap must not be pushed over it by a last-use time or a new token. A revoke still writes.
describe("the token file never crosses its read limit (M-4378)", () => {
  const MAX = 64 * 1024;
  function nearCap(spare: number) {
    const tokens = new MuseDoorTokens(dir);
    const { record, secret } = tokens.create("live", "person:test:1", "Owner");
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
    return { record, secret, bytes: size() };
  }
  it("a last-use time that would cross the limit is skipped; the file stays readable and the token still verifies", () => {
    const { record, secret, bytes } = nearCap(10);
    expect(bytes).toBeLessThanOrEqual(MAX);
    expect(bytes).toBeGreaterThan(MAX - 60);                                  // a timestamp (~40 bytes) would not fit
    const tokens = new MuseDoorTokens(dir);
    expect(tokens.markUsed(record.id)).toBe(false);
    expect(readFileSync(museDoorTokensPath(dir)).length).toBe(bytes);
    expect(new MuseDoorTokens(dir).verify(secret)?.id).toBe(record.id);
    expect(new MuseDoorTokens(dir).list().find(t => t.id === record.id)!.lastUsedAt).toBeUndefined();
  });
  it("with room for it, the time is written as usual", () => {
    const { record } = nearCap(200);
    expect(new MuseDoorTokens(dir).markUsed(record.id)).toBe(true);
    expect(readFileSync(museDoorTokensPath(dir)).length).toBeLessThanOrEqual(MAX);
  });
  it("a new token that would cross the limit is refused; the file stays readable", () => {
    const { record, secret, bytes } = nearCap(10);
    expect(() => new MuseDoorTokens(dir).create("another", "person:test:1", "Owner")).toThrow(/too large/);
    expect(readFileSync(museDoorTokensPath(dir)).length).toBe(bytes);
    expect(new MuseDoorTokens(dir).verify(secret)?.id).toBe(record.id);
  });
  it("a revoke near the limit still takes effect", () => {
    const { record, secret } = nearCap(10);
    expect(new MuseDoorTokens(dir).revoke(record.id)).toBe(true);
    // Whatever the size now, the token no longer verifies: a revoke is never refused for room.
    let verified: unknown = "threw";
    try { verified = new MuseDoorTokens(dir).verify(secret); } catch { verified = "threw"; }
    expect(verified === null || verified === "threw").toBe(true);
  });
});
