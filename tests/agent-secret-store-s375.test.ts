import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { AgentSecretStore } from "../src/agent-secret-store.js";

const homes: string[] = [];
const sample = "fixture-only-123456789";
const owner = { savedBy: "fixture-owner" };
function world() {
  const home = mkdtempSync(join(tmpdir(), "agend-s375-"));
  homes.push(home);
  return { home, store: new AgentSecretStore(home, "atlas") };
}
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });

it("stores ciphertext and metadata privately with a separate key and isolates instances", () => {
  const { home, store } = world();
  expect(store.list()).toEqual([]);
  expect(store.put("token", sample, owner)).toMatchObject({ level: "top_secret", state: "unsplit", fields: { raw: { length: sample.length } } });
  const file = join(store.directory, "token.enc"), meta = join(store.directory, "token.meta.json");
  const key = join(home, "secret-keys", "agent-secrets.key");
  for (const path of [file, meta, key]) expect(statSync(path).mode & 0o777).toBe(0o600);
  for (const path of [store.directory, join(home, "agent-secrets"), join(home, "secret-keys")]) expect(statSync(path).mode & 0o777).toBe(0o700);
  expect(readFileSync(key)).toHaveLength(32);
  expect(readFileSync(file).includes(sample)).toBe(false);
  expect(readFileSync(meta, "utf8")).not.toContain(sample);
  expect(store.use("token").fields.raw).toBe(sample);
  expect(store.get.bind(store, "token", "raw")).toThrow("refused");
  expect(new AgentSecretStore(home, "other").list()).toEqual([]);
  expect(() => new AgentSecretStore(home, "other", [home])).toThrow("folder");
});

it("binds ciphertext to its agent even when the filename and Fleet key match", () => {
  const { home, store } = world();
  const other = new AgentSecretStore(home, "other");
  store.put("token", sample, owner);
  other.put("token", "other-fixture", owner);
  copyFileSync(join(store.directory, "token.enc"), join(other.directory, "token.enc"));

  expect(other.list()).toEqual([{ name: "token", state: "broken" }]);
  expect(() => other.use("token")).toThrow("write");
  expect(store.use("token").fields.raw).toBe(sample);
});

it("refuses get if the encrypted replacement commits before the old sidecar can be rewritten", () => {
  const { store } = world();
  store.put("token", "old-fixture", { ...owner, level: "secret" });
  expect(store.get("token", "raw")).toBe("old-fixture");
  const meta = join(store.directory, "token.meta.json");
  chmodSync(meta, 0o644);
  expect(() => store.put("token", sample, { ...owner, replace: true, level: "top_secret" })).toThrow("folder");
  chmodSync(meta, 0o600);
  expect(JSON.parse(readFileSync(meta, "utf8")).level).toBe("secret");
  expect(() => store.get("token", "raw")).toThrow("refused");
  expect(store.list()).toMatchObject([{ level: "top_secret" }]);
  expect(JSON.parse(readFileSync(meta, "utf8")).level).toBe("top_secret");
});

it("refuses a linked key or record and shows a sidecar with no readable record as broken", () => {
  const { home, store } = world();
  store.put("token", sample, owner);
  const key = join(home, "secret-keys", "agent-secrets.key");
  rmSync(key);
  symlinkSync(join(store.directory, "token.enc"), key);
  expect(store.list()).toEqual([{ name: "token", state: "broken" }]);
  expect(() => store.use("token")).toThrow("folder");
  rmSync(key);
  const freshStore = new AgentSecretStore(home, "other");
  expect(() => freshStore.put("other", sample, owner)).toThrow("folder");
});

it("keeps raw after fail and re-split, records a pass, removes raw, and refuses a stale test result", () => {
  const { store } = world();
  store.put("token", sample, { ...owner, level: "secret" });
  store.split("token", "#1=first");
  const failed = store.admitTest("token", 1);
  expect(store.finishTest("token", failed.revision, ["fixture"], 1, 2)?.test.state).toBe("failed");
  expect(store.get("token", "raw")).toBe(sample);
  store.split("token", "#1=value");
  expect(store.finishTest("token", failed.revision, ["fixture"], 0, 2)).toBeNull();
  const passed = store.admitTest("token", 2);
  expect(store.finishTest("token", passed.revision, ["test", sample], 0, 3)?.test).toEqual({
    state: "passed", command: "[redacted]", exit: 0, at: 3,
  });
  expect(() => store.get("token", "raw")).toThrow("not_found");
  expect(store.get("token", "value")).toBe(sample);
  expect(() => store.split("token", "#1=again")).toThrow("refused");
});

it("counts a test before a child can start and enforces the hourly limit after reopening", () => {
  const { home, store } = world();
  store.put("token", sample, owner);
  for (let at = 0; at < 10; at++) store.admitTest("token", at);
  const after = new AgentSecretStore(home, "atlas");
  expect(() => after.admitTest("token", 9)).toThrow("limit");
  expect(after.admitTest("token", 3_600_000).fields.raw).toBe(sample);
});

it("only the original saver can explicitly lower the exact current revision", () => {
  const { store } = world();
  store.put("token", sample, owner);
  const first = store.use("token").revision;
  expect(() => store.changeLevel("token", first, "other", "secret", true)).toThrow("refused");
  expect(() => store.changeLevel("token", first, owner.savedBy, "secret", false)).toThrow("refused");
  store.put("token", sample, { ...owner, replace: true });
  expect(() => store.changeLevel("token", first, owner.savedBy, "secret", true)).toThrow("refused");
  expect(() => store.get("token", "raw")).toThrow("refused");
  store.changeLevel("token", store.use("token").revision, owner.savedBy, "secret", true);
  expect(store.get("token", "raw")).toBe(sample);
  store.changeLevel("token", store.use("token").revision, "other", "top_secret", false);
  expect(() => store.get("token", "raw")).toThrow("refused");
});

it("a Hub replacement can raise protection but even its confirmed saver cannot lower it locally", () => {
  const { store } = world();
  const hub = { ...owner, source: "hub" as const };
  store.put("token", sample, { ...hub, level: "secret" });
  const raised = store.put("token", sample, { ...hub, replace: true, level: "top_secret" });
  expect(raised).toMatchObject({ source: "hub", level: "top_secret", savedBy: owner.savedBy });
  const revision = store.use("token").revision;
  expect(() => store.changeLevel("token", revision, owner.savedBy, "secret", true)).toThrow("refused");
  expect(store.use("token")).toMatchObject({ revision, level: "top_secret" });
  expect(() => store.get("token", "raw")).toThrow("refused");
});

it("reports only a use count and safe executable name for the current value", () => {
  const { store } = world();
  store.put("token", sample, owner);
  store.recordUses([store.use("token")], "/private/path/node");
  expect(store.list(false, true)).toMatchObject([{ usage: { command: "node", count: 1 } }]);
  store.recordUses([store.use("token")], sample);
  expect(store.list(false, true)).toMatchObject([{ usage: { command: "[redacted]", count: 2 } }]);
  store.put("token", "new-value", { ...owner, replace: true });
  expect(store.list(false, true)).toMatchObject([{ usage: undefined }]);
});

it("keeps legacy paths and separates exact Unicode IDs even on normalizing filesystems", () => {
  const { home } = world();
  const legacy = "Atlas_1.2-test";
  expect(new AgentSecretStore(home, legacy).directory).toBe(join(home, "agent-secrets", legacy));
  const ids = ["研發", "研發-t123", "Équipe", "E\u0301quipe", "équipe", "測".repeat(100)];
  const stores = ids.map(id => new AgentSecretStore(home, id));
  expect(new Set(stores.map(store => store.directory)).size).toBe(ids.length);
  for (const store of stores) {
    expect(store.directory).toMatch(/[\\/]~[a-f0-9]{64}$/);
    store.put("token", store.instance, { ...owner, level: "secret" });
    expect(() => store.put("密碼", sample, owner)).toThrow("invalid_name");
    expect(() => store.use("a".repeat(65))).toThrow("invalid_name");
  }
  for (const id of ids) expect(new AgentSecretStore(home, id).get("token", "raw")).toBe(id);
  for (const id of ["", ".", "..", "../測", "測/試", "測\\試", "測\0試", "測\n", "測\ud800", "~" + "a".repeat(64)]) {
    expect(() => new AgentSecretStore(home, id)).toThrow("invalid_name");
  }
});
