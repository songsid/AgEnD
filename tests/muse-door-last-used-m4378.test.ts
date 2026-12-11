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
