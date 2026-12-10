/**
 * M-4320 (#5053): the Muse door token store — verifier-only, one-time secret,
 * owner binding, revocation. No test ever logs a secret value.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MuseDoorTokens, generateMuseDoorToken, museDoorVerifierOf } from "../src/muse-door-tokens.js";

describe("muse-door-tokens", () => {
  let dir = "";
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "muse-door-")); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
  const store = () => new MuseDoorTokens(dir);

  it("creates a token the owner can verify, then forgets the secret", () => {
    const { record, secret } = store().create("my Muse", "person-1", "Owner");
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(record.verifier).toBe(museDoorVerifierOf(secret));
    expect(record.verifier).not.toContain(secret.slice(0, 16));
    // A fresh store instance reads the file and verifies the same bearer.
    expect(store().verify(secret)?.id).toBe(record.id);
  });

  it("rejects unknown, malformed and revoked bearers", () => {
    const s = store();
    const { secret, record } = s.create("my Muse", "person-1", "Owner");
    expect(s.verify("0".repeat(64))).toBeNull();
    expect(s.verify("not-hex")).toBeNull();
    expect(s.verify("")).toBeNull();
    expect(s.revoke(record.id)).toBe(true);
    expect(s.verify(secret)).toBeNull();
    expect(s.revoke(record.id)).toBe(false);
    expect(s.revoke("00000000-0000-4000-8000-000000000000")).toBe(false);
  });

  it("lists records without secrets and survives a damaged file loudly", () => {
    const s = store();
    expect(s.list()).toEqual([]);
    s.create("a", "person-1", "Owner");
    const rows = s.list();
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]!).sort()).toEqual(["createdAt", "id", "label", "personId", "personLabel", "revokedAt", "verifier"]);
    writeFileSync(s.path, "{broken", "utf8");
    expect(() => s.list()).toThrow("damaged");
  });

  it("refuses bad labels and caps the fleet at 16 tokens", () => {
    const s = store();
    expect(() => s.create("", "p", "O")).toThrow();
    for (let i = 0; i < 16; i++) s.create(`t${i}`, "p", "O");
    expect(() => s.create("one-more", "p", "O")).toThrow("too many");
  });

  it("two tokens hash differently and verify independently", () => {
    const a = generateMuseDoorToken(), b = generateMuseDoorToken();
    expect(a).not.toBe(b);
    expect(museDoorVerifierOf(a)).not.toBe(museDoorVerifierOf(b));
  });
});
