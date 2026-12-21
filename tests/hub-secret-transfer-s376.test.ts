import { SecretAuthority, type SecretPolicy } from "../src/hub/secret-authority.js";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { secretPacket, SecretReceiver, SecretTransfers, type SecretLink, type SecretPacket } from "../src/hub/secret-transfer.js";
import { receiveHubSecret } from "../src/hub/secret-receive.js";

const target = { issuer: "i", realm: "r", person: "A", membership: 1, fleet: "f", agent: "atlas",
  generation: randomUUID(), exposure: "e", source: "room" as const, conversation: "room-one", authorization: 1, setting: 1 };
const add = { kind: "add", value: "synthetic-fixture-12345", level: "top_secret" } as const;
function fixture() {
  const transfers = new SecretTransfers();
  const receiver = new SecretReceiver("f", Date.now(), t => t.authorization === 1);
  const send = vi.fn(async (_id: string, _packet: SecretPacket) => {});
  const link: SecretLink = { clockOffsetMs: 0, fleet: "f", generation: receiver.generation, current: () => true, send };
  const bind = vi.fn();
  const submit = (person = "A", agent = "atlas") => transfers.submit(link, { ...target, person, agent }, "key", add, () => true, bind);
  return { transfers, receiver, send, link, bind, submit };
}
afterEach(() => { vi.useRealTimers(); });

it("binds metadata only, correlates by the exact link and drops unrecognized response fields", async () => {
  const f = fixture();
  const p = f.submit()!;
  expect(f.bind).toHaveBeenCalledWith(p.operation, target);
  expect(JSON.stringify(f.bind.mock.calls)).not.toContain(add.value);
  f.transfers.acknowledge({ ...f.link }, p.operation, { state: "deleted" });
  expect(f.submit()).toBeUndefined();
  f.transfers.acknowledge(f.link, p.operation, { state: "deleted", error: add.value });
  expect(await p.result).toEqual({ state: "unknown" });
  expect(JSON.stringify(f.transfers)).not.toContain(add.value);
});

it("caps one per recipient, four per sender and 32 overall, releasing on revoke and close", async () => {
  const f = fixture();
  const first = f.submit()!;
  expect(f.submit()).toBeUndefined();
  for (let i = 1; i <= 3; i++) expect(f.submit("A", "agent" + i)).toBeDefined();
  expect(f.submit("A", "agent4")).toBeUndefined();
  for (let i = 0; i < 28; i++) expect(f.submit("user" + i)).toBeDefined();
  expect(f.submit("another")).toBeUndefined();
  f.transfers.invalidate(f.link, t => t.person === "A");
  expect(await first.result).toEqual({ state: "unknown" });
  expect(f.submit("another")).toBeDefined();
  expect(f.submit("user0")).toBeUndefined();
  f.transfers.invalidate(f.link);
  expect(f.submit("user0")).toBeDefined();
  f.transfers.invalidate(f.link);
});

it("does not retry failed or timed-out sends or send if permission changes during binding", async () => {
  vi.useFakeTimers();
  const f = fixture();
  const pending = f.submit()!;
  await vi.advanceTimersByTimeAsync(15000);
  expect(await pending.result).toEqual({ state: "unknown" });
  f.send.mockRejectedValueOnce(new Error(add.value));
  expect(await f.submit()!.result).toEqual({ state: "unknown" });
  let allowed = true;
  expect(f.transfers.submit(f.link, target, "key", add, () => allowed, () => { allowed = false; })).toBeUndefined();
  expect(f.send).toHaveBeenCalledTimes(2);
});

it("rejects replay, stale authorization, the wrong fleet or handshake, pre-boot packets and expiry", () => {
  vi.useFakeTimers();
  const f = fixture();
  const p = f.submit()!;
  const packet = f.send.mock.calls[0]![1];
  const apply = vi.fn(() => ({ state: "deleted" as const }));
  const refused = { state: "refused" };
  for (const bad of [{ link: randomUUID() }, { issued: Date.now() - 1 }, { target: { ...target, fleet: "g" } },
    { target: { ...target, authorization: 2 } }, { action: { ...add, level: "secret" } }, { name: "../key" }]) {
    expect(f.receiver.receive(randomUUID(), { ...packet, ...bad }, apply)).toEqual(refused);
  }
  expect(f.receiver.receive(p.operation, packet, apply)).toEqual({ state: "deleted" });
  expect(f.receiver.receive(p.operation, packet, apply)).toEqual(refused);
  vi.advanceTimersByTime(15000);
  expect(f.receiver.receive(randomUUID(), packet, apply)).toEqual(refused);
  f.receiver.close();
  expect(f.receiver.receive(randomUUID(), { ...packet, issued: Date.now() }, apply)).toEqual(refused);
  expect(apply).toHaveBeenCalledTimes(1);
});

it("confirms a write with a read-only operation lookup and checks revocation inside the write", async () => {
  const home = mkdtempSync(join(tmpdir(), "secret-transfer-"));
  try {
    const f = fixture();
    const p = f.submit()!;
    const packet = f.send.mock.calls[0]![1];
    const apply = (id: string, input: unknown) => receiveHubSecret(f.receiver, id, input, home, { atlas: {} }, () => "A");
    const ack = apply(p.operation, packet);
    expect(ack.state).toBe("stored");
    f.transfers.acknowledge(f.link, p.operation, ack);
    expect(await p.result).toEqual(ack);
    const lookup = { ...packet, action: { kind: "status", operation: p.operation } };
    expect(apply(randomUUID(), lookup)).toEqual(ack);
    expect(apply(randomUUID(), { ...lookup, target: { ...target, person: "B" } })).toEqual({ state: "absent" });
    const denied = receiveHubSecret(f.receiver, randomUUID(), { ...packet, name: "other" }, home,
      { atlas: {} }, () => { f.receiver.close(); return "A"; });
    expect(denied.state).not.toBe("stored");
    expect(JSON.stringify([ack, denied])).not.toContain(add.value);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

it("requires a full handshake snapshot and an uninterrupted series of live authorizations", () => {
  const invalidate = vi.fn();
  const policy: SecretPolicy = { generation: target.generation, version: 1, mode: "off", directProof: true, roomProof: true };
  const authority = new SecretAuthority("f", () => policy, invalidate);
  const direct = { ...target, source: "direct" as const };
  expect(authority.current(target)).toBe(false);
  expect(authority.sync({ serial: 1, grants: [target, direct] })).toBe(true);
  expect(authority.current(direct)).toBe(false);
  policy.mode = "direct";
  expect(authority.current(direct)).toBe(true);
  expect(authority.current(target)).toBe(false);
  policy.mode = "rooms";
  expect(authority.current(target)).toBe(true);
  policy.roomProof = false;
  expect(authority.current(target)).toBe(false);
  expect(authority.current(direct)).toBe(true);
  policy.roomProof = true;
  policy.version++;
  expect(authority.current(target)).toBe(false);
  const next = { ...target, authorization: 2, setting: 2 };
  expect(authority.sync({ serial: 2, grants: [next] })).toBe(true);
  expect(authority.current(target)).toBe(false);
  expect(authority.current(next)).toBe(true);
  expect(authority.current({ ...next, authorization: 1 })).toBe(false);
  policy.generation = randomUUID();
  expect(authority.current(next)).toBe(false);
  policy.generation = next.generation;
  for (const delta of [{ person: "B" }, { membership: 2 }, { generation: randomUUID() }, { source: "direct" as const },
    { conversation: "other" }, { ask: "fake" }, { exposure: "other" }, { agent: "other" }]) {
    expect(authority.current({ ...next, ...delta })).toBe(false);
  }
  expect(authority.sync({ serial: 4, grants: [] })).toBe(false);
  expect(authority.current(next)).toBe(false);
  expect(authority.sync({ serial: 3, grants: [] })).toBe(false);
  expect(invalidate).toHaveBeenCalledTimes(3);
});

it.each([-5000, -100, 100, 5000])("uses Fleet time at boot with a %i ms skew without extending either deadline", async offset => {
  vi.useFakeTimers();
  const f = fixture();
  const now = () => Date.now() + offset;
  const receiver = new SecretReceiver("f", now(), () => true, now);
  const link = { ...f.link, generation: receiver.generation, clockOffsetMs: offset };
  const p = f.transfers.submit(link, target, "key", add, () => true, f.bind)!;
  const packet = f.send.mock.calls[0]![1];
  const apply = () => ({ state: "deleted" as const });
  expect(receiver.receive(p.operation, packet, apply).state).toBe("deleted");
  await vi.advanceTimersByTimeAsync(14999);
  expect(receiver.receive(p.operation, packet, apply).state).toBe("refused");
  expect(receiver.receive(randomUUID(), packet, apply).state).toBe("deleted");
  expect(f.transfers.submit(link, target, "key", add, () => true, f.bind)).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1);
  expect(receiver.receive(randomUUID(), packet, apply).state).toBe("refused");
  expect(await p.result).toEqual({ state: "unknown" });
});

it("refuses a different destination before binding or handing off any value", () => {
  const f = fixture();
  expect(f.transfers.submit(f.link, { ...target, fleet: "other" }, "key", add, () => true, f.bind)).toBeUndefined();
  expect(f.bind).not.toHaveBeenCalled();
  expect(f.send).not.toHaveBeenCalled();
});

it("refuses new operations at 4096 live replay entries and frees space only on expiry", () => {
  vi.useFakeTimers();
  const f = fixture();
  const p = f.submit()!;
  const packet = f.send.mock.calls[0]![1];
  const apply = () => ({ state: "deleted" as const });
  for (let i = 0; i < 4096; i++) {
    if (f.receiver.receive(i ? randomUUID() : p.operation, packet, apply).state !== "deleted") throw Error("early refusal");
  }
  expect(f.receiver.receive(randomUUID(), packet, apply).state).toBe("refused");
  vi.advanceTimersByTime(15000);
  expect(f.receiver.receive(randomUUID(), { ...packet, issued: Date.now() }, apply).state).toBe("deleted");
});

it("accepts Unicode agent IDs without widening the packet's secret names", () => {
  const packet = { link: randomUUID(), issued: Date.now(), target: { ...target, agent: "開發-t123" }, name: "token", action: add };
  expect(secretPacket.parse(packet)).toEqual(packet);
  expect(secretPacket.safeParse({ ...packet, name: "密碼" }).success).toBe(false);
  expect(secretPacket.safeParse({ ...packet, target: { ...target, agent: "../開發" } }).success).toBe(false);
});
