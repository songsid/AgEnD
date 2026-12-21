import { randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AgentSecretStore } from "../src/agent-secret-store.js";
import { AgentSecretError } from "../src/agent-secrets.js";
import { HubSecretPartition, type HubSecretIdentity } from "../src/hub-secret-partition.js";
import { hubSecretManagement, hubSecretNotice } from "../src/hub-secret-store.js";

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "hub-secret-")); });
afterEach(() => rmSync(home, { recursive: true, force: true }));
const base = { issuer: "issuer", realm: "realm", person: "a", membership: 1, generation: randomUUID() };
const canary = "only-a-test-value\n第二行";
function setup(change: Partial<HubSecretIdentity> = {}, check = () => {}, display = "A") {
  const scope = new HubSecretPartition({ ...base, ...change }, check, display);
  const store = new AgentSecretStore(home, "atlas", [], scope);
  const manage = hubSecretManagement(home, { atlas: {} }, "atlas", scope);
  const op = randomUUID();
  return { scope, store, manage, op, save: () => manage.save("token", canary, op)! };
}

it("keeps owner and sender records independent in both replacement directions", () => {
  const owner = new AgentSecretStore(home, "atlas");
  const a = setup(), b = setup({ person: "b" });
  const first = a.save();
  expect(owner.list()).toEqual([]);
  expect(() => owner.use("token")).toThrow("not_found");
  owner.put("token", "local", { savedBy: "owner" });
  b.manage.save("token", "from B", b.op);
  expect(() => b.manage.remove("token", first.revision)).toThrow("refused");
  expect(() => a.save()).toThrow("exists");
  expect(() => a.manage.save("token", "replacement", randomUUID(), { confirmed: true, revision: b.manage.revision("token")! })).toThrow("refused");
  owner.put("token", "local2", { savedBy: "owner", replace: true });
  expect(a.store.use("token").fields.raw).toBe(canary);
  a.manage.save("token", "replacement", randomUUID(), { confirmed: true, revision: first.revision });
  expect(a.manage.status("token", a.op)).toBeNull();
  expect(() => a.manage.remove("token", first.revision)).toThrow("refused");
  expect(b.store.use("token").fields.raw).toBe("from B");
  expect(owner.use("token").fields.raw).toBe("local2");
  expect(owner.removePartition(() => {}, () => {})).toBe(true);
  expect(a.store.list()).toEqual([]);
  expect(b.store.list()).toEqual([]);
});

it("binds all identifiers and the membership header, even with the same encryption key", () => {
  const a = setup();
  a.save();
  const file = join(a.store.directory, "token.enc");
  for (const change of [{ person: "other" }, { issuer: "other" }, { realm: "other" }]) {
    const b = setup(change);
    b.save();
    copyFileSync(file, join(b.store.directory, "token.enc"));
    expect(() => b.store.use("token")).toThrow();
  }
  const fresh = setup({ generation: randomUUID() });
  expect(fresh.store.directory).not.toBe(a.store.directory);
  expect(fresh.scope.aad("atlas", "token", 1)).not.toEqual(a.scope.aad("atlas", "token", 1));
  expect(fresh.manage.revision("token")).toBeUndefined();
  expect(fresh.store.list()).toEqual([]);
  fresh.manage.save("token", "new generation", fresh.op);
  expect(fresh.store.use("token").fields.raw).toBe("new generation");
  copyFileSync(file, join(fresh.store.directory, "token.enc"));
  expect(() => fresh.store.use("token")).toThrow();
  expect(a.store.use("token").fields.raw).toBe(canary);
  const forged = readFileSync(file);
  forged.writeBigUInt64BE(2n);
  writeFileSync(file, forged);
  expect(() => setup({ membership: 2 }).store.use("token")).toThrow();
});

it("allows blind replacement and deletion after rejoin, without inheriting use", () => {
  const old = setup(), current = setup({ membership: 2 });
  old.save();
  old.manage.save("other", canary, randomUUID());
  expect(current.store.list()).toEqual([]);
  expect(() => current.store.use("token")).toThrow("refused");
  expect(() => current.store.inspect("token")).toThrow("refused");
  expect(() => current.save()).toThrow("exists");
  current.manage.remove("other", current.manage.revision("other")!);
  current.manage.save("token", "new", current.op, { confirmed: true, revision: current.manage.revision("token")! });
  expect(current.store.use("token").fields.raw).toBe("new");
  expect(() => old.manage.revision("token")).toThrow("refused");
  expect(current.store.list()).toHaveLength(1);
});

it("checks authority inside the write and again on use", () => {
  let allowed = true;
  const a = setup({}, () => { if (!allowed) throw new AgentSecretError("refused"); });
  a.save();
  allowed = false;
  expect(() => a.store.use("token")).toThrow("refused");
  expect(() => a.manage.status("token", a.op)).toThrow("refused");
  expect(() => a.manage.save("second", canary, randomUUID())).toThrow("refused");
  expect(setup().store.list()).toHaveLength(1);
});

it("exposes only a receipt, never get or a lower level, including to the saver", () => {
  const a = setup();
  const receipt = a.save();
  expect(a.manage.status("token", a.op)).toEqual({ revision: receipt.revision, savedAt: receipt.savedAt, level: "top_secret" });
  expect(() => a.store.get("token", "raw")).toThrow("refused");
  expect(() => a.store.changeLevel("token", receipt.revision, a.scope.segment, "secret", true)).toThrow("refused");
  expect(() => a.store.put("other", canary, { savedBy: a.scope.segment, source: "hub", level: "secret", operation: randomUUID() })).toThrow("refused");
  for (const name of [".sender.json", "token.enc", "token.meta.json"]) {
    const path = join(a.store.directory, name);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path).includes(canary)).toBe(false);
  }
});

it("refuses traversal, mismatched sender indexes, symlinks and overlapping workspaces", () => {
  const a = setup();
  expect(() => a.manage.save("../token", canary, a.op)).toThrow("invalid_name");
  expect(() => setup({ person: ".." })).toThrow();
  expect(() => hubSecretManagement(home, { atlas: { working_directory: home } }, "atlas", a.scope)).toThrow("folder");
  a.save();
  writeFileSync(join(a.store.directory, ".sender.json"), "{}");
  expect(() => a.store.use("token")).toThrow("folder");
  const hub = join(home, "agent-secrets", "atlas", "hub");
  renameSync(hub, hub + "-real");
  symlinkSync(hub + "-real", hub);
  expect(() => setup({ person: "b" }).save()).toThrow("folder");
});

it("bounds the path and removes markup and control characters from the private notice", () => {
  const a = setup({ person: "x".repeat(512) }, undefined, "A\n<>\u202e" + "人".repeat(80));
  const name = "n".repeat(64);
  a.manage.save(name, canary, a.op);
  expect(a.scope.segment).toMatch(/^[a-f0-9]{32}$/);
  expect(win32.join("C:\\Users\\person\\.agend", "agent-secrets", "a".repeat(64), "hub", a.scope.segment, name + ".meta.json").length).toBeLessThan(260);
  const notice = hubSecretNotice("atlas", a.scope, name);
  expect(notice.display).toBe("A " + "人".repeat(46));
  expect(notice.reference).toBe("agent-secrets/atlas/hub/realm/" + notice.sender + "/" + name);
});

it("requires a revision even below management, explicit confirmation above it, and refuses partition removal", () => {
  const a = setup();
  const { revision } = a.save();
  expect(() => a.store.put("token", "changed", { source: "hub", savedBy: a.scope.segment,
    level: "top_secret", operation: randomUUID(), replace: true })).toThrow("refused");
  const unconfirmed = JSON.parse(JSON.stringify({ revision, confirmed: false }));
  expect(() => a.manage.save("token", "changed", randomUUID(), unconfirmed)).toThrow("refused");
  expect(() => a.store.ownerSettings(false, () => true)).toThrow("refused");
  expect(() => a.store.ownerSettings(true, () => true)).toThrow("refused");
  expect(() => a.store.removePartition(() => {}, () => {})).toThrow("refused");
  expect(a.store.use("token").fields.raw).toBe(canary);
});

it("keeps a Chinese agent's Hub records in its own partition with the original notice identity", () => {
  const agent = "測試-qa", { scope, op } = setup();
  const owner = new AgentSecretStore(home, agent);
  const sender = new AgentSecretStore(home, agent, [], scope);
  expect(sender.directory).toBe(join(owner.directory, "hub", scope.segment));
  hubSecretManagement(home, { [agent]: {} }, agent, scope).save("token", canary, op);
  expect(sender.use("token").fields.raw).toBe(canary);
  expect(owner.list()).toEqual([]);
  expect(hubSecretNotice(agent, scope, "token")).toMatchObject({ agent, reference: `agent-secrets/${agent}/${scope.reference}/token` });
  expect(() => hubSecretNotice(agent, scope, "密碼")).toThrow("invalid_name");
  owner.removePartition(() => {}, () => {});
  expect(sender.list()).toEqual([]);
});
