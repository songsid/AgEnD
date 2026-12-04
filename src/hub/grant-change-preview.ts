/** Owner-only impact of a group grant. People reached by another current grant or by ownership are counted once. */
import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { exposureOf, readExposure } from "./catalog.js";
import { personKeyString } from "./identity.js";
import { personFromString, type HubCore } from "./http/core.js";
import type { HubRequestContext, PersonKey } from "./types.js";
import { HubProtocolError, person, validated } from "./validation.js";

interface GroupSelection { group: PersonKey; dn: string; includeNested?: boolean }
interface GrantRow { id: string; revision: number; subject: string; subject_kind: string; include_nested: number }
export function replacingNested(db: Database.Database, exposure: string, revision: number, key: string, now: number) {
  return !!db.prepare("SELECT 1 FROM hub_grants WHERE exposure_id=? AND exposure_revision=? AND subject_kind='group' AND subject=? AND state='active' AND starts_at<=? AND expires_at>? AND include_nested=1").get(exposure, revision, key, now, now);
}

export async function prepareGroupGrantChange(core: HubCore, ctx: HubRequestContext, owner: PersonKey,
  exposureId: string, revision: number, days: number, selected: GroupSelection) {
  const directory = core.deps.directory, roster = directory.roomGroupMembers, resolve = directory.resolvePolicyGroup;
  if (directory.realm !== selected.group.realm || !roster || !resolve || directory.groupPolicy !== "ad-direct-guid") throw new HubProtocolError("unavailable");
  const ownerId = personKeyString(owner), selectedId = personKeyString(selected.group), teams = core.deps.roomTeams;
  const snapshot = () => core.atomic(db => {
    const exposure = readExposure(db, exposureId);
    if (!exposure || exposure.owner !== ownerId) throw new HubProtocolError("not-found");
    if (exposure.revision !== revision || exposureOf(exposure).state !== "published") throw new HubProtocolError("conflict");
    const now = core.now();
    const rows = db.prepare(`SELECT id,revision,subject,subject_kind,include_nested FROM hub_grants WHERE exposure_id=? AND exposure_revision=?
      AND state='active' AND EXISTS(SELECT 1 FROM json_each(permissions) WHERE value='ask') AND starts_at<=? AND expires_at>? ORDER BY id LIMIT 4097`).all(exposureId, revision, now, now) as GrantRow[];
    if (rows.length > 4096) throw new HubProtocolError("unavailable");
    const teamIds = rows.filter(row => row.subject_kind === "team").map(row => row.subject);
    const team = teamIds.length ? teams?.expand(db, teamIds) : null;
    if ((teamIds.length && !team) || (team?.people.length ?? 0) > 4096) throw new HubProtocolError("unavailable");
    return { rows, team };
  });
  const state = snapshot(), image = JSON.stringify(state), started = core.now();
  const assertCurrent = () => {
    if (ctx.isCurrent?.() !== true || core.now() < started || core.now() - started >= 5000 ||
        core.deps.directory !== directory || directory.roomGroupMembers !== roster || directory.resolvePolicyGroup !== resolve ||
        core.deps.roomTeams !== teams || image !== JSON.stringify(snapshot())) throw new HubProtocolError("conflict");
  };

  const selections = new Map<string, { id: string; nested: boolean; before: boolean; after: boolean }>();
  const add = (id: string, nested: boolean, before: boolean, after: boolean) => {
    const k = JSON.stringify([id, nested]), prior = selections.get(k);
    selections.set(k, { id, nested, before: before || !!prior?.before, after: after || !!prior?.after });
  };
  const before = new Set([ownerId, ...(state.team?.people ?? [])]), after = new Set(before);
  for (const row of state.rows) {
    if (row.subject_kind === "group") add(row.subject, row.include_nested === 1, true, row.subject !== selectedId);
    if (row.subject_kind === "person") { before.add(row.subject); after.add(row.subject); }
  }
  add(selectedId, !!selected.includeNested, false, true);
  if (selections.size > 64) throw new HubProtocolError("unavailable");
  const names = new Map<string, string>();
  const read = await core.grantDirectoryRead(owner, core.groupContext(ctx), async () => {
    const checkSelected = async () => {
      const binding = await resolve.call(directory, selected.dn);
      if (!binding.ok || personKeyString(binding.group.key) !== selectedId || binding.group.dn.toLowerCase() !== selected.dn.toLowerCase()) throw new HubProtocolError("conflict");
    };
    await checkSelected();
    let total = 0;
    for (const s of selections.values()) {
      assertCurrent();
      const group = personFromString(s.id), result = await roster.call(directory, group, s.nested);
      if (!result.ok || personKeyString(result.group.key) !== s.id || group.realm !== owner.realm ||
        !Array.isArray(result.people) || result.people.length > 4096 || (total += result.people.length) > 20_000) throw new HubProtocolError("unavailable");
      const seen = new Set<string>();
      for (const member of result.people) {
        const who = validated(person, member.key), key = personKeyString(who);
        if (who.realm !== group.realm || seen.has(key)) throw new HubProtocolError("unavailable");
        seen.add(key); names.set(key, member.displayName || member.login);
        if (names.size > 4096) throw new HubProtocolError("unavailable");
        if (s.before) before.add(key);
        if (s.after) after.add(key);
      }
    }
    assertCurrent();
    await checkSelected();
  });
  const fence = () => { read.permit.assertCurrent(); assertCurrent(); };
  await ctx.current(); fence();
  const b = [...before].sort(), a = [...after].sort();
  const people = (ids: readonly string[]) => ids.map(id => ({ id, name: names.get(id) ?? id }));
  const digest = createHash("sha256").update(JSON.stringify([exposureId, revision, ownerId, days, selectedId, selected.dn, !!selected.includeNested, state, b, a])).digest("hex");
  return { assertCurrent: fence, view: { digest, gained: people(a.filter(id => !before.has(id))), lost: people(b.filter(id => !after.has(id))) } };
}
