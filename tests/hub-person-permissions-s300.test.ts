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
