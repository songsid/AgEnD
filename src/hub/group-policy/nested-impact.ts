/** Enumerate selected groups only for the admin's confirmation. Never reuse a roster as an action permit. */
import { setImmediate as yieldToRequests } from "node:timers/promises";
import type { HubDirectory } from "../directory/types.js";
import { personKeyString } from "../identity.js";
import type { PersonKey } from "../types.js";
import { person, validated } from "../validation.js";
import { evaluateRolePolicy } from "../roles/evaluate.js";
import type { HubRolePolicy } from "../roles/model.js";
import { evaluateGroupPolicy, GROUP_CAPABILITIES, type HubGroupPolicy, type GroupCapability } from "./model.js";
import type { GroupImpactPerson } from "./admin-dto.js";
import { HubGroupPolicyError } from "./errors.js";

type Policy = HubGroupPolicy | HubRolePolicy;
function references(policy: Policy) {
  return "assignments" in policy ? policy.assignments.flatMap(a => a.subject.kind === "group" ? [a.subject] : []) : policy.groups;
}
export async function readNestedImpact(before: Policy, after: Policy, options: {
  directory?: HubDirectory; administrator: PersonKey; now(): number; deadline: number; assertCurrent(): void;
  teams?: ReadonlyMap<string, readonly string[]>; withDirectoryRead<T>(work: () => Promise<T>): Promise<T>;
}) {
  const old = references(before), next = references(after);
  if (![...old, ...next].some(row => row.includeNested) || JSON.stringify(before) === JSON.stringify(after)) return;
  const groups = new Map<string, {key: PersonKey; nested: boolean}>();
  for (const row of [...old, ...next]) {
    const nested = row.includeNested === true;
    groups.set(row.group.objectId + "/" + nested, {key: row.group, nested});
  }
  const fail = (): never => { throw new HubGroupPolicyError("unavailable"); };
  const people = new Map<string, {key: PersonKey; name: string; login: string; direct: string[]; nested: string[]}>();
  const start = options.now();
  function checkDeadline() {
    const at = options.now();
    if (at < start || at >= options.deadline) fail();
  }
  const directory = options.directory;
  if (!directory?.roomGroupMembers || groups.size > 128) return fail();
  let totalRows = 0;
  for (const {key, nested} of groups.values()) {
    options.assertCurrent(); checkDeadline();
    const roster = await options.withDirectoryRead(() => directory.roomGroupMembers!(key, nested));
    options.assertCurrent(); checkDeadline();
    if (!roster.ok || personKeyString(roster.group.key) !== personKeyString(key) || roster.people.length > 4096) return fail();
    totalRows += roster.people.length;
    if (totalRows > 20_000) return fail();
    for (const item of roster.people) {
      const subject = validated(person, item.key), id = personKeyString(subject);
      if (subject.realm !== key.realm) return fail();
      const entry = people.get(id) ?? {key: subject, name: item.displayName || item.login, login: item.login, direct: [], nested: []};
      (nested ? entry.nested : entry.direct).push(key.objectId);
      people.set(id, entry);
      if (people.size > 4096) return fail();
    }
  }
  const gained: GroupImpactPerson[] = [], lost: GroupImpactPerson[] = [];
  let evaluated = 0;
  for (const [personId, entry] of [...people].sort(([a],[b]) => a.localeCompare(b))) {
    if (++evaluated % 32 === 0) {
      await yieldToRequests();
      options.assertCurrent();
    }
    checkDeadline();
    const observedAt = options.now(), teams = options.teams?.get(personId) ?? [];
    const facts = {kind: "complete" as const, person: entry.key, groups: entry.direct, nestedGroups: entry.nested, observedAt};
    const allows = (p: Policy, cap: GroupCapability) => {
      const result = "assignments" in p ? evaluateRolePolicy(p, entry.key, cap, null, {subject: facts, teams}, observedAt, options.administrator)
        : evaluateGroupPolicy(p, entry.key, cap, facts, teams);
      if (result.outcome === "unknown") return fail();
      return result.outcome === "allow";
    };
    const add: GroupCapability[] = [], remove: GroupCapability[] = [];
    for (const cap of GROUP_CAPABILITIES) {
      const had = allows(before, cap), has = allows(after, cap);
      if (has && !had) add.push(cap);
      if (had && !has) remove.push(cap);
    }
    const display = {personId, name: entry.name, login: entry.login};
    if (add.length) gained.push({...display, capabilities: add});
    if (remove.length) lost.push({...display, capabilities: remove});
  }
  options.assertCurrent(); checkDeadline();
  return {gained, lost};
}
