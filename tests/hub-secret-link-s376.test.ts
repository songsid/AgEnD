import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { hubRig } from "./helpers/hub-rig.js";
import { SecretAuthority, type SecretSnapshot } from "../src/hub/secret-authority.js";
import { SecretReceiver, SecretTransfers, type SecretLink, type SecretTarget } from "../src/hub/secret-transfer.js";
import { receiveHubSecret } from "../src/hub/secret-receive.js";

it("sends over the current paired connection only, outside question handlers and audit bodies", async () => {
  const transfers = new SecretTransfers();
  const logs = vi.fn();
  const generation = randomUUID();
  let sender: SecretLink | undefined;
  let publish!: (snapshot: SecretSnapshot) => Promise<void>;
  const invalidate = vi.fn();
  const stopped = vi.fn();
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
        close() { receiver.close(); authority.close(); },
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
    expect(sender!.current()).toBe(false);
    expect(send()).toBeUndefined();
  } finally { await r.close(); }
}, 30_000);
