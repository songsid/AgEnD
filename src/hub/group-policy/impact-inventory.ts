/** Server-local confirmation inventory. Directory identities never come from display labels or a browser list. */
import { exposureSharedSql } from "../exposure-state.js";
import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import type { HubTransportStore } from "../store.js";
import type { PersonKey } from "../types.js";
import { grantApplies, grantOf, readExposure, exposureOf } from "../catalog.js";
import { personFromString } from "../http/core.js";
import { personKeyString } from "../identity.js";
import { parseStrictJson, person, validated } from "../validation.js";
import { parseStoredHubGroupResource } from "./resources.js";
import { HubGroupPolicyError } from "./store.js";
import type { HubGroupAdminInventory } from "./admin-inventory.js";
import type { HubGroupImpactPerson, HubGroupImpactResource } from "./admin-impact.js";
import { hubTeamReader } from "../teams/store.js";
import type { HubGroupPolicy } from "./model.js";
import { readAllowedListTeams } from "./team-subjects.js";

export function createHubGroupImpactInventory(options: {
  db: Database.Database; transport: Pick<HubTransportStore, "read">; administrator: PersonKey;
  inventory: HubGroupAdminInventory; current(): boolean; now(): number;
}) {
  const { db, transport, inventory, current, now } = options, administrator = validated(person, options.administrator);
  return { snapshot(policies: readonly Pick<HubGroupPolicy,"realm" | "teams" | "people">[] = []) {
    if (current() !== true) throw new HubGroupPolicyError("unavailable");
    const people = new Map<string, HubGroupImpactPerson>(), resources = new Map<string, HubGroupImpactResource>(), ordinary: unknown[] = [];
    const labels = new Map((db.prepare("SELECT person,display_name,login_label FROM hub_people").all() as { person: string; display_name: string; login_label: string }[])
      .map(row => [row.person, row]));
    const addPerson = (input: PersonKey, hasAskGrant = false) => {
      const key = validated(person, input), id = personKeyString(key);
      if (key.realm !== administrator.realm) throw new HubGroupPolicyError("unavailable");
      const before = people.get(id), label = labels.get(id);
      people.set(id, { key, name: label?.display_name ?? null, login: label?.login_label ?? null, hasAskGrant: before?.hasAskGrant === true || hasAskGrant });
    };
    // Known Hub people only: never enumerate or export the directory.
    for (const id of labels.keys()) addPerson(personFromString(id));
    addPerson(administrator);
    const addResource = (input: Parameters<HubGroupAdminInventory["current"]>[0]) => {
      const item = inventory.current(input); if (!item) return;
      const row = inventory.ledger(input);
      if (row && JSON.stringify(row.resource) !== JSON.stringify(item.resource)) throw new HubGroupPolicyError("unavailable");
      const key = JSON.stringify([input.kind, input.id, input.revision]);
      if (resources.has(key)) return;
      addPerson(item.resource.owner); ordinary.push([key, item.fingerprint]);
      resources.set(key, { resource: item.resource, display: item.display,
        lifecycle: row ? { source: row.source, state: row.state, revision: row.revision } : null });
    };
    for (const fleet of transport.read().fleets) if (fleet.status === "active" && fleet.credentialHash) addResource({ kind: "fleet", id: fleet.id, revision: fleet.generation });
    for (const row of db.prepare(`SELECT id,revision FROM hub_exposures WHERE ${exposureSharedSql()} ORDER BY id`).all() as { id: string; revision: number }[]) addResource({ kind: "exposure", ...row });
    for (const row of db.prepare("SELECT body,source FROM hub_group_resources ORDER BY resource_key").all() as { body: string; source: string }[]) {
      const { resource } = parseStoredHubGroupResource(parseStrictJson(row.body), row.source);
      if (resource.kind === "asker") addResource(resource);
    }
    const grants: unknown[] = [], teamObservations: unknown[] = [], groupSubjects = new Map<string, PersonKey & { includeNested?: boolean }>(), at = now();
    const allowedTeams = new Map<string, ReturnType<typeof hubTeamReader.read>>(), teamMembers = new Set<string>();
    for (const policy of policies) for (const row of readAllowedListTeams(db, policy).snapshots) allowedTeams.set(row.id, row.team);
    for (const [id, team] of [...allowedTeams].sort(([a], [b]) => a.localeCompare(b))) {
      teamObservations.push(["allowed-list", id, team]);
      if (team) for (const member of team.members) { teamMembers.add(member); addPerson(personFromString(member)); }
    }
    for (const policy of policies) for (const row of policy.people ?? []) addPerson(row.person);
    for (const row of db.prepare("SELECT * FROM hub_grants WHERE state='active' AND starts_at<=? AND expires_at>? ORDER BY id").all(at, at) as Parameters<typeof grantOf>[0][]) {
      const grant = grantOf(row), exposure = readExposure(db, grant.exposureId); if (!exposure) continue;
      const currentExposure = exposureOf(exposure);
      if (grant.subject.kind === "team") {
        if (!["published", "paused"].includes(currentExposure.state) || grant.exposureRevision !== currentExposure.revision
          || personKeyString(grant.owner) !== personKeyString(currentExposure.owner) || !grant.permissions.includes("ask")
          || !inventory.current({ kind: "exposure", id: exposure.id, revision: exposure.revision })) continue;
        const team = hubTeamReader.read(db, grant.subject.teamId);
        teamObservations.push([grant.subject.teamId, team]); grants.push(grant);
        // Explicit local rosters, never AD enumeration. Only known Hub people enter the policy preview.
        if (team) for (const id of team.members) if (labels.has(id)) addPerson(personFromString(id), true);
        continue;
      }
      if (grant.subject.kind === "group") {
        if (!["published", "paused"].includes(currentExposure.state) || grant.exposureRevision !== currentExposure.revision
          || personKeyString(grant.owner) !== personKeyString(currentExposure.owner) || !grant.permissions.includes("ask")
          || !inventory.current({ kind: "exposure", id: exposure.id, revision: exposure.revision })) continue;
        const group = validated(person, grant.subject.group);
        if (group.realm !== administrator.realm) throw new HubGroupPolicyError("unavailable");
        groupSubjects.set(JSON.stringify([personKeyString(group), !!grant.subject.includeNested]),
          { ...group, ...(grant.subject.includeNested ? { includeNested: true } : {}) });
        grants.push(grant); continue;
      }
      const subject = validated(person, grant.subject.person);
      if (!["published", "paused"].includes(currentExposure.state) || !inventory.current({ kind: "exposure", id: exposure.id, revision: exposure.revision })
        || !grantApplies(grant, currentExposure, subject, at)) continue;
      addPerson(subject, true); grants.push(grant);
    }
    if (current() !== true) throw new HubGroupPolicyError("unavailable");
    const groups = [...groupSubjects].sort(([a], [b]) => a.localeCompare(b)).map(([, g]) => g);
    // No directory enumeration. The preview later evaluates these candidate groups with fresh facts for known Hub people;
    // missing/partial facts remain explicitly unknown and cannot become a false personal-grant/removal claim.
    const persons = [...people].sort(([a], [b]) => a.localeCompare(b)).map(([, p]) => groups.length ? { ...p, askGroups: groups } : p);
    const entries = [...resources].sort(([a], [b]) => a.localeCompare(b)).map(([, r]) => r);
    ordinary.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
    const ordinaryFingerprint = digest({ people: persons, resources: ordinary, grants, teamObservations });
    const teamMemberships = new Map(persons.map(p => {
      const id = personKeyString(p.key); return [id, [...allowedTeams].filter(([, team]) => team?.members.includes(id)).map(([teamId]) => teamId)];
    }));
    return { people: persons, resources: entries, ordinaryFingerprint, teamMemberships,
      nestedAskGroupIds: groups.filter(group => group.includeNested).map(group => group.objectId),
      ...(allowedTeams.size ? { teamMembers: teamMembers.size } : {}),
      fingerprint: digest({ ordinaryFingerprint, lifecycle: entries.map(e => [e.resource, e.lifecycle]) }) };
  } };
}
