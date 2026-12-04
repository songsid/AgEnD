/**
 * S-300 (S-293 §3, batch D): for one person, each self-service ability (chat, share, connect a Fleet) and every source the
 * server's own decision used. Pure: it reads a decision that evaluateRolePolicy / evaluateGroupPolicy already made (via the
 * group-policy store's describe()) and names its sources from the same policy; it never decides anything itself.
 *  - roles on:  RoleDecision.via — assignment ids (an allowed-list AD group is "legacy:group:<objectId>"), "legacy:person:*",
 *               "legacy:team:*".
 *  - roles off: HubGroupDecision.groups — matched allowed-list groups; its team and person entries are not listed by the
 *               decision, so they are named from the person's team memberships the same way evaluateGroupPolicy matches them.
 * Exclusions (denies) are display-only (user 12/5, design §8 Q5).
 */
import type { PersonKey } from "./types.js";
import type { GroupCapability } from "./group-policy/model.js";

export type PersonSource =
  | { readonly kind: "role"; readonly roleId: string; readonly roleName: string; readonly via: "person" | "group"; readonly group?: { readonly objectId: string; readonly dn?: string }; readonly expiresAt: number | null }
  | { readonly kind: "list-group"; readonly objectId: string; readonly dn?: string }
  | { readonly kind: "list-team"; readonly teamId: string; readonly name?: string }
  | { readonly kind: "list-person" }
  | { readonly kind: "excluded" }
  | { readonly kind: "paused" }
  | { readonly kind: "legacy" }
  | { readonly kind: "ineligible" }
  | { readonly kind: "explicit-connect" };

export interface PersonAbility {
  readonly outcome: "allow" | "deny" | "unknown" | "legacy";
  readonly sources: readonly PersonSource[];
  readonly maxFleets: number;
}

interface DecisionLike { readonly outcome: PersonAbility["outcome"]; readonly reason: string; readonly via?: readonly string[]; readonly groups?: readonly string[]; readonly maxFleets: number }
interface PolicyLike {
  readonly state: string;
  readonly rolesActive?: boolean;
  readonly roles?: readonly { readonly id: string; readonly name: string }[];
  readonly assignments?: readonly { readonly id: string; readonly roleId: string; readonly expiresAt: number | null; readonly subject: { readonly kind: string; readonly group?: { readonly objectId: string }; readonly dn?: string } }[];
  readonly groups?: readonly { readonly group: { readonly objectId: string }; readonly dn?: string; readonly allow: readonly string[] }[];
  readonly teams?: readonly { readonly teamId: string; readonly name?: string; readonly allow: readonly string[] }[];
  readonly people?: readonly { readonly person: PersonKey; readonly allow: readonly string[] }[];
}

const LEGACY_GROUP = "legacy:group:", LEGACY_PERSON = "legacy:person:", LEGACY_TEAM = "legacy:team:";

/** The sources behind one self-service decision. `teams` are the person's own team ids (the store's roster snapshot). */
export function selfSources(policy: PolicyLike, who: PersonKey, cap: GroupCapability, decision: DecisionLike, teams: readonly string[] = []): PersonAbility {
  const out: PersonSource[] = [];
  const explicit = cap === "pair_fleet" ? [{ kind: "explicit-connect" } as const] : [];
  if (decision.reason === "legacy") out.push({ kind: "legacy" });
  else if (decision.reason === "suspended") out.push({ kind: "paused" }, ...explicit);
  else if (decision.reason === "person-denied") out.push({ kind: "excluded" });
  else if (decision.reason === "ineligible") out.push({ kind: "ineligible" });
  else if (Array.isArray(decision.via)) {
    const roles = new Map((policy.roles ?? []).map((r) => [r.id, r])), assignments = new Map((policy.assignments ?? []).map((a) => [a.id, a]));
    const listGroups = new Map((policy.groups ?? []).map((g) => [g.group.objectId, g]));
    for (const id of decision.via) {
      if (id.startsWith(LEGACY_PERSON)) { out.push({ kind: "list-person" }); continue; }
      if (id.startsWith(LEGACY_TEAM)) { const teamId = id.slice(LEGACY_TEAM.length), t = (policy.teams ?? []).find((x) => x.teamId === teamId); out.push({ kind: "list-team", teamId, ...(t?.name ? { name: t.name } : {}) }); continue; }
      const a = assignments.get(id); if (!a) continue;
      if (id.startsWith(LEGACY_GROUP)) { const objectId = id.slice(LEGACY_GROUP.length), g = listGroups.get(objectId); out.push({ kind: "list-group", objectId, ...(g?.dn ?? a.subject.dn ? { dn: g?.dn ?? a.subject.dn } : {}) }); continue; }
      const role = roles.get(a.roleId);
      out.push({ kind: "role", roleId: a.roleId, roleName: role?.name ?? a.roleId, via: a.subject.kind === "group" ? "group" : "person",
        ...(a.subject.kind === "group" && a.subject.group ? { group: { objectId: a.subject.group.objectId, ...(a.subject.dn ? { dn: a.subject.dn } : {}) } } : {}), expiresAt: a.expiresAt });
    }
  } else if (decision.outcome === "allow") {
    const mine = new Set(teams);
    for (const objectId of decision.groups ?? []) { const g = (policy.groups ?? []).find((x) => x.group.objectId === objectId); out.push({ kind: "list-group", objectId, ...(g?.dn ? { dn: g.dn } : {}) }); }
    for (const t of policy.teams ?? []) if (mine.has(t.teamId) && t.allow.includes(cap)) out.push({ kind: "list-team", teamId: t.teamId, ...(t.name ? { name: t.name } : {}) });
    if ((policy.people ?? []).some((r) => r.person.objectId === who.objectId && r.allow.includes(cap))) out.push({ kind: "list-person" });
  }
  return Object.freeze({ outcome: decision.outcome, sources: Object.freeze(out), maxFleets: decision.maxFleets });
}
