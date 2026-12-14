/**
 * M-4540 (Neon audit M-4538 #3–5):
 *  - #3: a first write that died between making a secret folder (or its marker) and writing the key / `.sender.json`
 *    is finished by the next write — never a store bricked for good. A key missing while sealed records are kept stays
 *    an error (a new key would only hide them), and a marker-less folder holding anything is never adopted.
 *  - #4: an unreadable `.usage.json` (cut short, corrupt, too long, another build's shape) is no usage: the list and
 *    a use go on, and the next use writes it again.
 *  - #5: a Hub secret packet stamped a little ahead of the Fleet's clock (a long-lived link drifts) is admitted within
 *    CLOCK_SKEW_MS, and its replay window still ends ttl after the earlier clock.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { existsSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { AgentSecretStore } from "../src/agent-secret-store.js";
import { HubSecretPartition } from "../src/hub-secret-partition.js";
import { hubSecretManagement } from "../src/hub-secret-store.js";
import { CLOCK_SKEW_MS, SecretReceiver, SecretTransfers, type SecretLink, type SecretPacket } from "../src/hub/secret-transfer.js";

const homes: string[] = [];
const owner = { savedBy: "fixture-owner" };
const sample = "fixture-only-123456789";
function home() { const h = mkdtempSync(join(tmpdir(), "agend-m4540-")); homes.push(h); return h; }
afterEach(() => { vi.useRealTimers(); for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });
/** A folder as a create that died left it: made (owner-only), with or without its marker, nothing else. */
function leftover(path: string, marker: boolean) {
  mkdirSync(path, { mode: 0o700 });
  if (marker) writeFileSync(join(path, ".agend-folder"), "", { mode: 0o600 });
}

it("#3: the key folder made (with its marker) but no key — the next write makes the key and stores", () => {
  const h = home();
  leftover(join(h, "secret-keys"), true);
  const store = new AgentSecretStore(h, "atlas");
  expect(store.put("token", sample, owner)).toMatchObject({ name: "token" });
  expect(readFileSync(join(h, "secret-keys", "agent-secrets.key"))).toHaveLength(32);
  expect(store.use("token").fields.raw).toBe(sample);
});

it("#3: a folder made but its marker never written (the key's, the root's) is finished by the next write", () => {
  const h = home();
  leftover(join(h, "secret-keys"), false);
  leftover(join(h, "agent-secrets"), false);
  writeFileSync(join(h, "agent-secrets", "..agend-folder.0123456789abcdef01234567.tmp"), "", { mode: 0o600 });   // the marker's own temp
  const store = new AgentSecretStore(h, "atlas");
  expect(store.list()).toEqual([]);
  store.put("token", sample, owner);
  expect(store.use("token").fields.raw).toBe(sample);
});

it("#3: the root made with the key missing after a crash (no records yet): the next write recovers", () => {
  const h = home();
  const first = new AgentSecretStore(h, "atlas");
  first.put("token", sample, owner);
  // As a first write that died after the root but before its key: no records, no key.
  rmSync(join(h, "agent-secrets", "atlas"), { recursive: true });
  unlinkSync(join(h, "secret-keys", "agent-secrets.key"));
  const store = new AgentSecretStore(h, "atlas");
  store.put("token", sample, owner);
  expect(store.use("token").fields.raw).toBe(sample);
});

it("#3: a key gone while sealed records are kept stays an error — no new key over them", () => {
  const h = home();
  const store = new AgentSecretStore(h, "atlas");
  store.put("token", sample, owner);
  const key = join(h, "secret-keys", "agent-secrets.key");
  unlinkSync(key);
  expect(() => new AgentSecretStore(h, "other").put("next", sample, owner)).toThrow("folder");
  expect(() => readFileSync(key)).toThrow();
});

it("#3: the key is made under the store's write lock — a write that can't take it makes no key", () => {
  const h = home();
  new AgentSecretStore(h, "atlas").ownerSettings(true, () => {});            // the root and its lock exist; then no key:
  unlinkSync(join(h, "secret-keys", "agent-secrets.key"));
  const held = new Database(join(h, "agent-secrets", ".write-lock.sqlite"));
  held.prepare("BEGIN IMMEDIATE").run();
  try {
    expect(() => new AgentSecretStore(h, "other").put("token", sample, owner)).toThrow();
    expect(existsSync(join(h, "secret-keys", "agent-secrets.key"))).toBe(false);
  } finally { held.prepare("ROLLBACK").run(); held.close(); }
  new AgentSecretStore(h, "other").put("token", sample, owner);
  expect(readFileSync(join(h, "secret-keys", "agent-secrets.key"))).toHaveLength(32);
});

it("#3 (Fable on #5296): a key gone while the only record sits in a Hub sender's partition (deepest level) stays an error", () => {
  const h = home();
  const scope = new HubSecretPartition({ issuer: "issuer", realm: "realm", person: "a", membership: 1, generation: randomUUID() }, () => {}, "A");
  hubSecretManagement(h, { atlas: {} }, "atlas", scope).save("token", sample, randomUUID());
  expect(new AgentSecretStore(h, "atlas").list()).toEqual([]);                  // the owner's own partition holds none
  unlinkSync(join(h, "secret-keys", "agent-secrets.key"));
  expect(() => new AgentSecretStore(h, "other").put("next", sample, owner)).toThrow("folder");
  expect(() => readFileSync(join(h, "secret-keys", "agent-secrets.key"))).toThrow();
});

it("#3 (Fable on #5296): records only in a retired partition (.removed-*) don't hold the key back — the next write makes one", () => {
  const h = home();
  new AgentSecretStore(h, "atlas").put("token", sample, owner);
  renameSync(join(h, "agent-secrets", "atlas"), join(h, "agent-secrets", `.removed-${randomUUID()}`));   // as removePartition leaves one it couldn't reclaim
  unlinkSync(join(h, "secret-keys", "agent-secrets.key"));
  const store = new AgentSecretStore(h, "other");
  store.put("next", sample, owner);
  expect(store.use("next").fields.raw).toBe(sample);
});

it("#3 (Fable on #5296): a read never adopts a leftover folder — only a write gives it its marker", () => {
  const h = home();
  leftover(join(h, "agent-secrets"), false);
  expect(new AgentSecretStore(h, "atlas").list()).toEqual([]);
  expect(() => readFileSync(join(h, "agent-secrets", ".agend-folder"))).toThrow();
  new AgentSecretStore(h, "atlas").put("token", sample, owner);
  expect(readFileSync(join(h, "agent-secrets", ".agend-folder"))).toHaveLength(0);
});

it("#3: a marker-less folder holding anything else is never adopted", () => {
  const h = home();
  leftover(join(h, "secret-keys"), false);
  writeFileSync(join(h, "secret-keys", "someone-else"), "x", { mode: 0o600 });
  expect(() => new AgentSecretStore(h, "atlas").put("token", sample, owner)).toThrow("folder");
});

it("#3: a Hub sender folder without its .sender.json: a read finds nothing, the next write finishes it", () => {
  const h = home();
  const identity = { issuer: "issuer", realm: "realm", person: "a", membership: 1, generation: randomUUID() };
  const scope = new HubSecretPartition(identity, () => {}, "A");
  const store = new AgentSecretStore(h, "atlas", [], scope);
  const manage = hubSecretManagement(h, { atlas: {} }, "atlas", scope);
  manage.save("token", sample, randomUUID());
  const sender = join(store.directory, ".sender.json");
  unlinkSync(sender);
  expect(store.list(false)).toEqual([]);
  manage.save("other", sample, randomUUID());
  expect(JSON.parse(readFileSync(sender, "utf8"))).toMatchObject({ issuer: "issuer", realm: "realm", person: "a", generation: identity.generation });
  expect(store.use("token").fields.raw).toBe(sample);
});

it.each([["cut short", "{\"savedAt\":"], ["another build's shape", null], ["too long", "x".repeat(4096)]])("#4: a .usage.json %s is no usage: the list and a use go on, and the use writes it again", (_label, body) => {
  const h = home();
  const store = new AgentSecretStore(h, "atlas");
  store.put("token", sample, owner);
  store.recordUses([store.use("token")], "/usr/bin/curl");
  const path = join(store.directory, "token.usage.json");
  const savedAt = JSON.parse(readFileSync(path, "utf8")).savedAt;
  writeFileSync(path, body ?? JSON.stringify({ savedAt, count: 3, command: "curl", future: true }), { mode: 0o600 });
  const row = store.list(false, true)[0] as any;
  expect(row).toMatchObject({ name: "token", level: "top_secret" });
  expect(row.usage).toBeUndefined();
  store.recordUses([store.use("token")], "/usr/bin/curl");
  expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({ count: 1, command: "curl" });
});

const target = { issuer: "i", realm: "r", person: "A", membership: 1, fleet: "f", agent: "atlas",
  generation: randomUUID(), exposure: "e", source: "room" as const, conversation: "room-one", authorization: 1, setting: 1 };
const add = { kind: "add", value: "synthetic-fixture-12345", level: "top_secret" } as const;
function link(receiver: SecretReceiver, clockOffsetMs: number) {
  const send = vi.fn(async (_id: string, _packet: SecretPacket) => {});
  const l: SecretLink = { clockOffsetMs, fleet: "f", generation: receiver.generation, current: () => true, send };
  const p = new SecretTransfers().submit(l, target, "key", add, () => true, () => {})!;
  return { operation: p.operation, packet: send.mock.calls[0]![1] };
}

it("#5: a packet stamped up to CLOCK_SKEW_MS ahead of the Fleet's clock is admitted; further ahead, refused", () => {
  vi.useFakeTimers();
  const receiver = new SecretReceiver("f", Date.now(), t => t.authorization === 1);
  const apply = vi.fn(() => ({ state: "deleted" as const }));
  const near = link(receiver, CLOCK_SKEW_MS - 50), far = link(receiver, CLOCK_SKEW_MS + 50);
  expect(receiver.receive(near.operation, near.packet, apply)).toEqual({ state: "deleted" });
  expect(receiver.receive(far.operation, far.packet, apply)).toEqual({ state: "refused" });
  expect(apply).toHaveBeenCalledTimes(1);
});

it("#5: a packet from ahead still expires ttl after the Fleet's own clock (never later), and is never replayed", () => {
  vi.useFakeTimers();
  const receiver = new SecretReceiver("f", Date.now(), t => t.authorization === 1);
  let still: (() => boolean) | null = null;
  const apply = vi.fn((_p: SecretPacket, current: () => boolean) => { still = current; return { state: "deleted" as const }; });
  const ahead = link(receiver, CLOCK_SKEW_MS - 50);
  expect(receiver.receive(ahead.operation, ahead.packet, apply)).toEqual({ state: "deleted" });
  vi.advanceTimersByTime(15_000 - 1);
  expect(still!()).toBe(true);
  vi.advanceTimersByTime(1);
  expect(still!(), "ends at now + ttl, not issued + ttl").toBe(false);
  expect(receiver.receive(ahead.operation, ahead.packet, apply)).toEqual({ state: "refused" });
});
