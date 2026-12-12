import { afterEach, expect, it, vi } from "vitest";
import { chmodSync, existsSync, linkSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentSecretStore } from "../src/agent-secret-store.js";
import { readSecretBytes } from "../src/agent-secret-files.js";

const hooks = vi.hoisted(() => ({ afterUnlink: undefined as undefined | ((path: string) => void) }));
vi.mock("node:fs", async original => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, unlinkSync(path: string) { fs.unlinkSync(path); hooks.afterUnlink?.(path); } };
});

const homes: string[] = [];
afterEach(() => {
  hooks.afterUnlink = undefined;
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "secret-publication-"));
  homes.push(home);
  const store = new AgentSecretStore(home, "atlas");
  store.put("token", "synthetic-value", { savedBy: "fixture" });
  const dir = join(home, "secret-keys");
  const key = join(dir, "agent-secrets.key");
  const temp = join(dir, ".agent-secrets.key.0123456789abcdef01234567.tmp");
  return { home, key, temp, store };
}

it("recovers the key between publication and unlink, leaving ordinary readers strict", () => {
  const { home, key, temp } = fixture();
  const before = statSync(key);
  renameSync(key, temp);
  linkSync(temp, key);
  expect(() => readSecretBytes(key, 32)).toThrow("folder");
  for (let i = 0; i < 2; i++) {
    expect(new AgentSecretStore(home, "atlas").use("token").fields.raw).toBe("synthetic-value");
    expect(statSync(key)).toMatchObject({ ino: before.ino, dev: before.dev, nlink: 1 });
    expect(existsSync(temp)).toBe(false);
  }
});

it.each(["other", "lookalike", "third", "permissions", "unpublished"])("leaves %s links untouched and never replaces a key", kind => {
  const { store, key, temp } = fixture();
  if (kind === "unpublished") renameSync(key, temp);
  else if (kind === "other") {
    linkSync(key, key + ".other");
    writeFileSync(temp, Buffer.alloc(32), { mode: 0o600 });
  } else if (kind === "lookalike") linkSync(key, temp + ".old");
  else {
    linkSync(key, temp);
    if (kind === "third") linkSync(key, key + ".third");
    else chmodSync(key, 0o644);
  }
  const path = kind === "unpublished" ? temp : key, before = statSync(path);
  expect(() => store.put("second", "synthetic-second", { savedBy: "fixture" })).toThrow("folder");
  expect(statSync(path)).toMatchObject({ ino: before.ino, nlink: before.nlink });
  if (kind === "unpublished") expect(existsSync(key)).toBe(false);
  if (kind === "other") expect(readFileSync(temp)).toEqual(Buffer.alloc(32));
});

it("refuses a competing key swapped into the published name during cleanup", () => {
  const { store, key, temp } = fixture();
  linkSync(key, temp);
  const replacement = key + ".other";
  writeFileSync(replacement, Buffer.alloc(32), { mode: 0o600 });
  hooks.afterUnlink = path => { if (path === temp) renameSync(replacement, key); };
  expect(() => store.put("second", "synthetic-second", { savedBy: "fixture" })).toThrow("folder");
  expect(existsSync(replacement)).toBe(false);
  expect(existsSync(join(store.directory, "second.enc"))).toBe(false);
});
