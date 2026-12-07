/**
 * M-4201: the impact of a policy change lists a person as losing Chat with agents only if they can chat now (allow, the
 * legacy open Hub, or an unknown answer said as a loss) and can't after. Someone already denied before (no role, or group
 * permissions switched off: evaluate.ts "suspended", model.ts the same) loses nothing, the administrator included. Found
 * in M-4187 R6: with group permissions switched off, the root-self review said "Avery Chen loses Chat with agents".
 */
import { expect, it } from "vitest";
import { BUILTIN_ROLE_IDS, builtinRoles, type HubRolePolicy } from "../src/hub/roles/model.js";
import { buildHubGroupImpact, buildHubRoleImpact } from "../src/hub/group-policy/admin-impact.js";
import { initialGroupPolicy, type HubGroupPolicy, type GroupPersonFacts } from "../src/hub/group-policy/model.js";
import type { GroupImpact } from "../src/hub/group-policy/admin-dto.js";

const root = { realm: "corp", objectId: "00000000-0000-4000-8000-000000000000" };
const user = { ...root, objectId: "11111111-1111-4111-8111-111111111111" };
const id = (k: typeof root) => `${k.realm}/${k.objectId}`;
const known = new Map<string, GroupPersonFacts>([
  [id(user), { kind: "eligible", person: user, observedAt: 100 }],
  [id(root), { kind: "eligible", person: root, observedAt: 100 }],
]);
const people = [{ key: user, name: "Riley Asker", login: "riley", hasAskGrant: true }, { key: root, name: "Avery Chen", login: "avery", hasAskGrant: false }];
const policy = (state: HubRolePolicy["state"], members: (typeof root)[] = []): HubRolePolicy => ({
  realm: "corp", generation: "g1", revision: 1, rolesActive: true, state, everEnabled: state !== "never-enabled", roles: builtinRoles(), denies: [],
  assignments: members.map((p, i) => ({ id: `m${i}`, roleId: BUILTIN_ROLE_IDS.member, subject: { kind: "person" as const, person: p }, scope: { kind: "hub" as const },
    maxFleets: null, startsAt: 0, expiresAt: null, assignedBy: root, assignedAt: 0 })),
});
const roles = (before: HubRolePolicy, next: HubRolePolicy, facts = known) =>
  buildHubRoleImpact({ before, next, resources: [], people, facts, administrator: root, at: 200 }).impact;
const chatLosers = (impact: Pick<GroupImpact, "losingActions">) =>
  impact.losingActions.filter((p) => p.capabilities?.includes("ask_agents")).map((p) => p.personId).sort();

it("a change while group permissions are switched off: nobody loses Chat, the administrator included", () => {
  const before = policy("suspended", [user, root]), next = structuredClone(before);
  next.assignments = [];                                                 // e.g. the root-self review's own change
  const impact = roles(before, next);
  expect(chatLosers(impact)).toEqual([]);
  expect(impact.adminLosesChat).toBe(false);
});

it("switching them back on, with no Chat role: still nothing lost (nobody could chat while they were off)", () => {
  const impact = roles(policy("suspended"), policy("enabled"));
  expect(chatLosers(impact)).toEqual([]);
  expect(impact.adminLosesChat).toBe(false);
});

it("switching them off: everyone who chats now loses it — a real loss, the administrator's flag too", () => {
  const impact = roles(policy("enabled", [user, root]), policy("suspended", [user, root]));
  expect(chatLosers(impact)).toEqual([id(root), id(user)].sort());
  expect(impact.adminLosesChat).toBe(true);
});

it("removing a Chat role is a loss for that person only; a grant holder already without one loses nothing", () => {
  const impact = roles(policy("enabled", [root]), policy("enabled", []));
  expect(chatLosers(impact)).toEqual([id(root)]);
  expect(impact.adminLosesChat).toBe(true);
  const none = roles(policy("enabled", []), policy("enabled", []));
  expect(chatLosers(none)).toEqual([]);
  expect(none.adminLosesChat).toBe(false);
});

it("unchanged: from the legacy open Hub, grant holders and the administrator are named; an unknown answer is said as a loss", () => {
  const legacy = roles(policy("never-enabled"), policy("enabled"));
  expect(chatLosers(legacy)).toEqual([id(root), id(user)].sort());
  expect(legacy.adminLosesChat).toBe(true);
  const unknown = new Map<string, GroupPersonFacts>([[id(user), { kind: "unknown" }], [id(root), { kind: "unknown" }]]);
  const maybe = roles(policy("enabled", [user, root]), policy("suspended", [user, root]), unknown);
  expect(chatLosers(maybe)).toEqual([id(root), id(user)].sort());
  expect(maybe.adminLosesChat).toBe(true);
});

it("the AD-group policy (S-89) follows the same rule while switched off", () => {
  const group = { realm: "corp", objectId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };
  const on: HubGroupPolicy = { ...initialGroupPolicy("corp", "g1"), state: "enabled", groups: [{ group, dn: "CN=Members,DC=example,DC=test", allow: ["ask_agents"], maxFleets: 0 }] };
  const off: HubGroupPolicy = { ...on, state: "suspended" };
  const facts = new Map<string, GroupPersonFacts>(people.map((p) => [id(p.key), { kind: "complete", person: p.key, groups: [group.objectId], observedAt: 100 }]));
  const group_ = (before: HubGroupPolicy, next: HubGroupPolicy) => buildHubGroupImpact({ before, next, resources: [], people, facts, administrator: root }).impact;
  const whileOff = group_(off, { ...off, groups: [] });
  expect(chatLosers(whileOff)).toEqual([]);
  expect(whileOff.adminLosesChat).toBe(false);
  const turningOff = group_(on, off);
  expect(chatLosers(turningOff)).toEqual([id(root), id(user)].sort());
  expect(turningOff.adminLosesChat).toBe(true);
});
