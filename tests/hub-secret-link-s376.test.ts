import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { hubRig } from "./helpers/hub-rig.js";
import { SecretAuthority, type SecretSnapshot } from "../src/hub/secret-authority.js";
import { SecretReceiver, SecretTransfers, type SecretLink, type SecretPacket, type SecretTarget } from "../src/hub/secret-transfer.js";
import { receiveHubSecret } from "../src/hub/secret-receive.js";

it("sends over the current paired connection only, outside question handlers and audit bodies", async () => {
  const transfers = new SecretTransfers();
  const logs = vi.fn();
  const generation = randomUUID();
  let sender: SecretLink | undefined;
  let publish!: (snapshot: SecretSnapshot) => Promise<void>;
  const invalidate = vi.fn();
  const stopped = vi.fn();
  const endpointClosed = vi.fn();
  const invalidated = vi.spyOn(transfers, "invalidate");
  let home = "";
  const r = await hubRig({
    serverLog: logs, clientLog: logs,
    serverSecrets: { transfers, connected(link, sync) { sender = link; publish = sync; }, closed: stopped },
    clientSecrets(link) {
      const fleet = link.profile.fleetId;
      const authority = new SecretAuthority(fleet, () => ({ mode: "rooms", generation, version: 1, roomProof: true, directProof: true }), invalidate);
      const receiver = new SecretReceiver(fleet, Date.now(), t => link.current() && authority.current(t));
      return {
        generation: receiver.generation,
        sync: snapshot => authority.sync(snapshot),
        receive: (id, packet) => receiveHubSecret(receiver, id, packet, home, { atlas: {} }, () => "Example"),
        close() { endpointClosed(); receiver.close(); authority.close(); },
      };
    },
  });
  try {
    home = r.memberHome;
    const p = await r.pair();
    const generic = vi.fn();
    const client = r.client(generic);
    await client.value.start();
    await vi.waitFor(() => expect(sender).toBeDefined());
    const target: SecretTarget = { issuer: r.identity.hubId, realm: r.owner.realm, person: r.owner.objectId,
      fleet: p.fleetId, agent: "atlas", generation, exposure: randomUUID(), source: "room", conversation: randomUUID(),
      authorization: 1, membership: 1, setting: 1 };
    const value = "synthetic-hub-test-paste-123";
    const action = { kind: "add", level: "top_secret", value } as const;
    const bind = vi.fn();
    const send = () => transfers.submit(sender!, target, "token", action, () => true, bind)!;
    expect(await send().result).toEqual({ state: "refused" });
    await publish({ serial: 1, grants: [target] });
    const save = send();
    const stored = await save.result;
    expect(stored.state).toBe("stored");
    expect(await transfers.submit(sender!, target, "token", { kind: "status", operation: save.operation }, () => true, bind)!.result).toEqual(stored);
    await publish({ serial: 2, grants: [] });
    expect(await send().result).toEqual({ state: "refused" });
    expect(generic).not.toHaveBeenCalled();
    expect(JSON.stringify([logs.mock.calls, bind.mock.calls, r.received, stored, r.db.prepare("SELECT * FROM audit").all()])).not.toContain(value);
    await client.value.close();
    await vi.waitFor(() => expect(stopped).toHaveBeenCalled());
    expect(endpointClosed).toHaveBeenCalledTimes(1);
    expect(invalidated).toHaveBeenCalledWith(sender);
    expect(sender!.current()).toBe(false);
    expect(send()).toBeUndefined();
  } finally { await r.close(); }
}, 30_000);

async function probe(enabled = true, offset = 0) {
  const transfers = new SecretTransfers();
  const connected = vi.fn<(link: SecretLink, sync: (snapshot: SecretSnapshot) => Promise<void>) => void>();
  const sync = vi.fn(() => true);
  const receive = vi.fn((_id: string, _packet: SecretPacket) => ({ state: "absent" as const }));
  const r = await hubRig({
    serverSecrets: { transfers, connected, closed() {} },
    clientSecrets: enabled ? link => {
      // Offset only the Fleet's clock sample, leaving the Hub clock and TLS timers alone.
      const send = link.send;
      link.send = frame => {
        if (frame.type === "secret.ready") frame.payload.now += offset;
        return send(frame);
      };
      return { generation: randomUUID(), sync, receive, close() {} };
    } : undefined,
  });
  try {
    const p = await r.pair();
    const c = r.client();
    await c.value.start();
    if (enabled) await vi.waitFor(() => expect(connected).toHaveBeenCalledTimes(1));
    const view = c.state.link!;
    const target: SecretTarget = { issuer: r.identity.hubId, realm: r.owner.realm, person: r.owner.objectId,
      fleet: p.fleetId, agent: "atlas", generation: randomUUID(), exposure: randomUUID(), source: "direct",
      conversation: randomUUID(), authorization: 1, membership: 1, setting: 1 };
    const header = { v: 1 as const, requestId: randomUUID(), linkEpoch: view.linkEpoch };
    return { r, connected, sync, receive, transfers, view, target, header };
  } catch (err) { await r.close(); throw err; }
}

it.each([-5000, 5000])("stamps requests from the ready sample with Fleet offset %i", async offset => {
  const before = Date.now();
  const { r, connected, transfers, target, receive } = await probe(true, offset);
  try {
    const [link] = connected.mock.calls[0]!;
    const op = transfers.submit(link, target, "key", { kind: "revision" }, () => true, vi.fn())!;
    expect(await op.result).toEqual({ state: "absent" });
    expect(receive).toHaveBeenCalledWith(op.operation, expect.objectContaining({ issued: expect.any(Number) }));
    const issued = receive.mock.calls[0]![1].issued;
    expect(issued).toBeGreaterThanOrEqual(before + offset);
    expect(issued).toBeLessThanOrEqual(Date.now() + offset);
  } finally { await r.close(); }
});

it.each(["snapshot", "request"])("rejects a foreign issuer on the client before %s dispatch", async kind => {
  const { r, connected, target, receive, sync, view } = await probe();
  try {
    const [link, publish] = connected.mock.calls[0]!;
    const forged = { ...target, issuer: "other-hub" };
    if (kind === "snapshot") await publish({ serial: 1, grants: [forged] });
    else await link.send(randomUUID(), { issued: Date.now(), link: link.generation, target: forged, name: "key", action: { kind: "revision" } });
    await vi.waitFor(() => expect(view.current()).toBe(false));
    expect(sync).not.toHaveBeenCalled();
    expect(receive).not.toHaveBeenCalled();
  } finally { await r.close(); }
});

it.each([true, false])("refuses another ready or an unnegotiated ready (negotiated %s)", async enabled => {
  const { r, view, header, connected } = await probe(enabled);
  try {
    await view.send({ ...header, type: "secret.ready", payload: { generation: randomUUID(), now: Date.now() } });
    await vi.waitFor(() => expect(view.current()).toBe(false));
    expect(connected).toHaveBeenCalledTimes(enabled ? 1 : 0);
  } finally { await r.close(); }
});

it("refuses both secret frame types through ordinary server send on a negotiated link", async () => {
  const { r, connected, target, header } = await probe();
  try {
    const [link] = connected.mock.calls[0]!;
    await expect(r.server.send(link.fleet, { ...header, type: "secret.sync", payload: { serial: 1, grants: [] } }))
      .rejects.toMatchObject({ code: "incompatible" });
    await expect(r.server.send(link.fleet, { ...header, type: "secret.request", payload: {
      issued: Date.now(), link: link.generation, target, name: "key", action: { kind: "revision" },
    } })).rejects.toMatchObject({ code: "incompatible" });
  } finally { await r.close(); }
});
