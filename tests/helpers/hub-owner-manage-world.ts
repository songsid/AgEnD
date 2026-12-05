// M-4183 S-317: the owner-manage-v1 world shared by the slice 1 tests (an s3b rig with two Fleets of one owner).
import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { person, s3bRig } from "./hub-s3b-rig.js";
import { personKeyString } from "../../src/hub/identity.js";
import { HUB_FLEET_UPDATE_CAPABILITY } from "../../src/hub/protocol.js";
import { HUB_OWNER_MANAGE_CAPABILITY, ownerResultSchema } from "../../src/hub/owner-manage-model.js";
import type { HubLinkContext } from "../../src/hub/server.js";
import type { PersonKey } from "../../src/hub/types.js";

export type Rig = Awaited<ReturnType<typeof s3bRig>>;
export const rigs: Rig[] = [];
export const DAY = 86_400_000;
export const FEATURES = ["welcome-caps-v1", HUB_FLEET_UPDATE_CAPABILITY, HUB_OWNER_MANAGE_CAPABILITY];

export async function world(o: { ownerAdmin?: boolean } = {}) {
  let now = 1_800_000_000_000;
  const ownerKey = person();
  const r = await s3bRig({ now: () => now, ...(o.ownerAdmin ? { administrator: ownerKey } : {}) }); rigs.push(r);
  const owner = r.addPerson("owner", "Owner", ownerKey); r.addPerson("reader", "Reader"); r.addPerson("second", "Second");
  for (const login of ["owner", "reader", "second"]) await r.signIn(login);   // a grant names people the Hub has seen
  const fleetId = randomUUID(), fleet2 = randomUUID();
  r.store.mutate({ requestId: randomUUID(), at: now, actor: { kind: "local-host" }, action: "fixture", result: "completed" }, state => {
    state.fleets.push({ id: fleetId, owner, generation: 1, credentialHash: "a".repeat(64), status: "active" },
      { id: fleet2, owner, generation: 1, credentialHash: "b".repeat(64), status: "active" });
  });
  const link = r.link(fleetId, owner, 1, FEATURES), link2 = r.link(fleet2, owner, 1, FEATURES);
  const e1 = randomUUID(), e2 = randomUUID();
  const exposure = (id: string, fleet: string, revision = 1) => ({ id, fleetId: fleet, owner, revision, displayName: "Documents", state: "published" as const,
    dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) });
  const snapshot = (revision: number, l: HubLinkContext, rows: ReturnType<typeof exposure>[]) => r.http.receive(r.frame("exposure.snapshot", { revision, exposures: rows }, l) as never, l);
  await snapshot(1, link, [exposure(e1, fleetId)]); await snapshot(1, link2, [exposure(e2, fleet2)]);
  const raw = (l: HubLinkContext, op: string, input: unknown, operationId?: string) => r.http.owner({ op, input, ...(operationId ? { operationId } : {}) } as never, l);
  const call = async (l: HubLinkContext, op: string, input: unknown, operationId?: string): Promise<any> => {
    const out = (await raw(l, op, input, operationId)).result;
    expect(ownerResultSchema.safeParse(out).success).toBe(true);
    return out.ok ? out.value : out;
  };
  const grant = (login = "reader", operationId = randomUUID(), extra: Record<string, unknown> = {}) =>
    call(link, "grant", { exposureId: e1, exposureRevision: 1, subject: { kind: "person", person: r.people.get(login)!.key }, login, days: 7, ...extra }, operationId);
  const refused = (code: string) => expect.objectContaining({ ok: false, code });
  return { r, owner, link, link2, fleetId, fleet2, e1, e2, exposure, snapshot, raw, call, grant, refused, now: () => now, advance: (ms: number) => { now += ms; } };
}
export type World = Awaited<ReturnType<typeof world>>;
/** A group grant, as M-4147's admin route leaves it (the person grant's row re-pointed at a GUID-bound group). */
export function asGroup(w: World, grantId: string): PersonKey {
  const group = { realm: "corp", objectId: randomUUID() };
  w.r.db.prepare("UPDATE hub_grants SET subject_kind='group', subject=?, subject_label='CN=Ops,DC=corp' WHERE id=?").run(personKeyString(group), grantId);
  return group;
}
export function groupRoom(w: World, name: string, exposureId = w.e1, owner = personKeyString(w.owner)) {
  const id = randomUUID(), db = w.r.db;
  db.prepare("INSERT INTO hub_group_rooms(id,name,created_by,created_at) VALUES(?,?,?,?)").run(id, name, owner, w.now());
  db.prepare("INSERT INTO hub_room_members(id,room_id,kind,subject,role,joined_sequence) VALUES(?,?,'person',?,'manager',0)").run(randomUUID(), id, personKeyString(w.r.people.get("reader")!.key));
  db.prepare("INSERT INTO hub_room_members(id,room_id,kind,subject,role,joined_sequence,owner_at_join) VALUES(?,?,'agent',?,'member',0,?)").run(randomUUID(), id, exposureId, owner);
  return id;
}

/** G6: the directory profile group grants need (GUID-bound AD groups the Hub resolves). */
export function groupProfile(w: World, on = true): void {
  Object.assign(w.r.directory, on ? { groupPolicy: "ad-direct-guid", resolvePolicyGroup: async () => ({ ok: false }) } : { groupPolicy: undefined, resolvePolicyGroup: undefined });
}
