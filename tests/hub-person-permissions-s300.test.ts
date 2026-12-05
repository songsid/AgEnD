/** S-300: one person's sources come from the server's own decision (evaluateRolePolicy / evaluateGroupPolicy), never re-decided. */
import { describe, expect, it } from "vitest";
import { selfSources } from "../src/hub/admin-person-permissions.js";
import { evaluateGroupPolicy } from "../src/hub/group-policy/model.js";

const P = (n: number) => ({ realm: "example", objectId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}` });
const G = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`, T = "11111111-1111-4111-8111-111111111111";
const who = P(9), now = 1_800_000_000_000;
const facts = (groups: string[]) => ({ kind: "complete" as const, person: who, observedAt: now - 1000, groups, nestedGroups: groups });
const groupPolicy = (o: any = {}) => ({ realm: "example", generation: "g", revision: 2, state: "enabled",
  groups: [{ group: { realm: "example", objectId: G(1) }, dn: "CN=All,DC=example", allow: ["ask_agents", "pair_fleet"], maxFleets: 1, includeNested: false }],
  teams: [{ teamId: T, name: "Design", allow: ["ask_agents"], maxFleets: 0 }], people: [{ person: who, name: "Ada", allow: ["ask_agents"], maxFleets: 0 }], denies: [], ...o });

describe("S-300 roles off: sources from evaluateGroupPolicy's own decision", () => {
  it("a group, a team and the person's own entry, each as the decision matched them", () => {
    const p = groupPolicy(), d = evaluateGroupPolicy(p, who, "ask_agents", facts([G(1)]), [T]);
    expect(d.outcome).toBe("allow");
    expect(selfSources(p, who, "ask_agents", d, [T]).sources).toEqual([{ kind: "list-group", objectId: G(1), dn: "CN=All,DC=example" }, { kind: "list-team", teamId: T, name: "Design" }, { kind: "list-person" }]);
  });
  it("not a member of anything: denied with no sources", () => {
    const p = groupPolicy({ teams: [], people: [] }), d = evaluateGroupPolicy(p, who, "ask_agents", facts([]), []);
    expect(selfSources(p, who, "ask_agents", d)).toMatchObject({ outcome: "deny", sources: [] });
  });
  it("excluded, paused (connect still by code or approval) and never on", () => {
    const ex = groupPolicy({ denies: [{ person: who, deny: ["ask_agents"] }] });
    expect(selfSources(ex, who, "ask_agents", evaluateGroupPolicy(ex, who, "ask_agents", facts([G(1)]), [T])).sources).toEqual([{ kind: "excluded" }]);
    const paused = groupPolicy({ state: "suspended" });
    expect(selfSources(paused, who, "pair_fleet", evaluateGroupPolicy(paused, who, "pair_fleet", facts([G(1)]))).sources).toEqual([{ kind: "paused" }, { kind: "explicit-connect" }]);
    expect(selfSources(paused, who, "ask_agents", evaluateGroupPolicy(paused, who, "ask_agents", facts([G(1)]))).sources).toEqual([{ kind: "paused" }]);
    const never = groupPolicy({ state: "never-enabled" });
    expect(selfSources(never, who, "ask_agents", evaluateGroupPolicy(never, who, "ask_agents", facts([])))).toMatchObject({ outcome: "legacy", sources: [{ kind: "legacy" }] });
  });
});

import { roomRoleSources } from "../src/hub/admin-person-permissions.js";
import { evaluateRolePolicy } from "../src/hub/roles/evaluate.js";
import { builtinRoles } from "../src/hub/roles/model.js";

describe("S-300 rooms.create through roles: the same evaluateRolePolicy calls the management authority makes", () => {
  const root = P(1), eligible = { kind: "eligible" as const, person: who, observedAt: now - 1000 };
  const grant = (id: string, roleId: string, subject: any = { kind: "person", person: who }, o: any = {}) => ({ id, roleId, subject, scope: { kind: "hub" }, maxFleets: null, startsAt: 0, expiresAt: null, assignedBy: root, assignedAt: 0, ...o });
  const roles = (assignments: any[], rolesActive = true) => ({ realm: "example", generation: "g", revision: 2, rolesActive, state: "enabled", everEnabled: true,
    roles: [...builtinRoles(), { id: "starters", name: "Room starters", kind: "custom", permissions: ["rooms.create"], defaultMaxFleets: 0 }], assignments, denies: [] });
  it("a rooms.create role, a Hub administrator assignment, an ended one, a group one without kept groups, and roles off", () => {
    const p = roles([grant("a1", "starters"), grant("a2", "builtin:admin"), grant("a3", "starters", undefined, { expiresAt: now - 1 })]);
    const out = roomRoleSources(p, who, eligible, now, root)!;
    expect(out.outcome).toBe("allow");
    expect(out.sources.map((x: any) => x.roleName).sort()).toEqual(["Administrator", "Room starters"]);
    // Drift: allowed here exactly when the authority's two calls allow.
    const authority = evaluateRolePolicy(p, who, "hub.admin", null, { subject: eligible }, now, root).outcome === "allow" || evaluateRolePolicy(p, who, "rooms.create", null, { subject: eligible }, now, root).outcome === "allow";
    expect(out.outcome === "allow").toBe(authority);
    const byGroup = roles([grant("g1", "starters", { kind: "group", group: { realm: "example", objectId: G(1) }, dn: "CN=All,DC=example" })]);
    expect(roomRoleSources(byGroup, who, eligible, now, root)!.outcome).toBe("unknown");
    expect(roomRoleSources(byGroup, who, facts([G(1)]), now, root)).toMatchObject({ outcome: "allow", sources: [{ kind: "role", roleName: "Room starters", via: "group" }] });
    expect(roomRoleSources(byGroup, who, facts([]), now, root)).toMatchObject({ outcome: "deny", sources: [] });
    expect(roomRoleSources(roles([grant("a1", "starters")], false), who, eligible, now, root)).toBeNull();
  });
});

import { aiAppSources } from "../src/hub/mcp/policy.js";
describe("S-300 AI apps: aiAppSources is the rule authorize() decides with", () => {
  const key = `${who.realm}/${who.objectId}`, rules = [{ kind: "person" as const, id: key, name: "Ada" }, { kind: "team" as const, id: T, name: "Design" }, { kind: "group" as const, id: G(1), name: "All" }];
  it("off: denied with no sources; everyone; named person, team and group; a group rule with no kept groups can't be told", () => {
    expect(aiAppSources({ enabled: false, everyone: true }, rules, key, () => true, [G(1)])).toEqual({ outcome: "deny", sources: [] });
    expect(aiAppSources({ enabled: true, everyone: true }, [], key, () => false, null)).toEqual({ outcome: "allow", sources: [{ kind: "everyone" }] });
    expect(aiAppSources({ enabled: true, everyone: false }, rules, key, (id) => id === T, [G(1)]).sources).toEqual([{ kind: "person" }, { kind: "team", id: T, name: "Design" }, { kind: "group", id: G(1), name: "All" }]);
    expect(aiAppSources({ enabled: true, everyone: false }, rules.slice(2), "corp/other", () => false, null)).toEqual({ outcome: "unknown", sources: [] });
    expect(aiAppSources({ enabled: true, everyone: false }, rules.slice(2), "corp/other", () => false, [])).toEqual({ outcome: "deny", sources: [] });
    expect(aiAppSources({ enabled: true, everyone: false }, rules.slice(0, 2), "corp/other", () => false, null)).toEqual({ outcome: "deny", sources: [] });
  });
});

import { personalAbility } from "../src/hub/admin-person-permissions.js";
describe("S-300 personal agents (Fable R1): prepareCreator's rule — feature on, and a named source or a hub.admin decision", () => {
  const role = { kind: "role", roleId: "builtin:admin", roleName: "Administrator", via: "person", expiresAt: null } as const;
  const admin = (outcome: any, sources: any[] = []) => ({ outcome, sources, maxFleets: 0 });
  it("off: denied even for the first administrator; on: named, or a Hub administrator role; unknown only when nothing else allows", () => {
    expect(personalAbility({ enabled: false, sources: [{ kind: "administrator" }] }, admin("allow", [role]))).toMatchObject({ outcome: "deny" });
    expect(personalAbility({ enabled: true, sources: [{ kind: "team" }] }, admin("unknown"))).toMatchObject({ outcome: "allow", sources: [{ kind: "team" }] });
    expect(personalAbility({ enabled: true, sources: [] }, admin("allow", [role]))).toMatchObject({ outcome: "allow", sources: [role] });
    expect(personalAbility({ enabled: true, sources: [] }, admin("unknown"))).toMatchObject({ outcome: "unknown", sources: [] });
    expect(personalAbility({ enabled: true, sources: [] }, admin("deny"))).toMatchObject({ outcome: "deny", sources: [] });
    expect(personalAbility({ enabled: true, sources: [] }, null)).toMatchObject({ outcome: "deny" });
  });
});

describe("S-300 role sources carry the role's kind (Lumen: the UI translates built-in roles)", () => {
  it("built-in and custom roles", () => {
    const now = 1_000_000, who = { realm: "example", objectId: "00000000-0000-4000-8000-0000000000a1" }, root = { realm: "example", objectId: "00000000-0000-4000-8000-0000000000ff" };
    const grant = (id: string, roleId: string) => ({ id, roleId, subject: { kind: "person", person: who }, scope: { kind: "hub" }, maxFleets: null, startsAt: 0, expiresAt: null, assignedBy: root, assignedAt: 0 });
    const p = { realm: "example", generation: "g", revision: 2, rolesActive: true, state: "enabled", everEnabled: true,
      roles: [...builtinRoles(), { id: "starters", name: "Room starters", kind: "custom", permissions: ["rooms.create"], defaultMaxFleets: 0 }], assignments: [grant("a1", "builtin:admin"), grant("a2", "starters")], denies: [] };
    const out = roomRoleSources(p, who, { kind: "eligible", person: who, observedAt: now }, now, root)!;
    expect(out.sources.map((x: any) => [x.roleId, x.roleKind]).sort()).toEqual([["builtin:admin", "admin"], ["starters", "custom"]]);
  });
});
