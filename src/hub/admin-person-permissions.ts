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
import type { HubCore } from "./http/core.js";
import type { HubGroupPolicyStore } from "./group-policy/store.js";
import type { HubMcpPolicy } from "./mcp/policy.js";
import type { HubPersonalOwnerHost } from "./personal/owner-host.js";
import { aiAppSources } from "./mcp/policy.js";
import { roomCreatorSources } from "./rooms/admin.js";
import { personKeyString } from "./identity.js";
import { GROUP_CAPABILITIES } from "./group-policy/model.js";
import { evaluateRolePolicy, type RolePersonFacts } from "./roles/evaluate.js";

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

/**
 * S-300: rooms.create through roles, as the management authority decides it (roles/authority.ts): only while roles are on;
 * a Hub-administrator assignment allows it, or an assignment of a role with rooms.create. Same evaluateRolePolicy calls.
 */
export function roomRoleSources(policy: unknown, who: PersonKey, facts: RolePersonFacts, now: number, root: PersonKey): PersonAbility | null {
  const p = policy as PolicyLike & { rolesActive?: boolean };
  if (!p || p.rolesActive !== true) return null;
  const admin = evaluateRolePolicy(policy, who, "hub.admin", null, { subject: facts }, now, root);
  const create = evaluateRolePolicy(policy, who, "rooms.create", null, { subject: facts }, now, root);
  const roleOf = (decision: typeof admin) => selfSources(p, who, "ask_agents", { ...decision, outcome: decision.outcome as PersonAbility["outcome"] }).sources.filter((x) => x.kind === "role");
  const sources = [...(admin.outcome === "allow" ? roleOf(admin) : []), ...(create.outcome === "allow" ? roleOf(create) : [])];
  const outcome = sources.length ? "allow" : admin.outcome === "unknown" || create.outcome === "unknown" ? "unknown" : "deny";
  return Object.freeze({ outcome, sources: Object.freeze(sources), maxFleets: 0 });
}

/**
 * S-300: the whole read-only view for one person. Kept directory answers only (peek*), no write, no session change.
 * `facts` says how much the Hub knew: "unknown" = no recent directory answer for this person (they need to sign in once,
 * or an administrator runs Check with the directory), so group-based sources can't be told.
 */
export function explainPersonPermissions(o: { core: HubCore; who: PersonKey; store?: HubGroupPolicyStore; mcp?: HubMcpPolicy; personal?: HubPersonalOwnerHost; roomsOffered: boolean }) {
  const { core, who } = o, key = personKeyString(who), peek = { groups: (p: PersonKey, nested: readonly string[]) => core.peekKeptGroups(p, nested), eligibility: (p: PersonKey) => core.peekKeptEligibility(p) };
  const described = o.store?.describeKept(who, peek) ?? null;
  const self = described ? Object.fromEntries(GROUP_CAPABILITIES.map((cap) => [cap, selfSources(described.policy as unknown as PolicyLike, who, cap, described.decisions[cap] as unknown as DecisionLike, described.teams)])) : null;
  const member = (teamId: string) => core.atomic((db) => core.deps.roomTeams?.isMember(db, teamId, key)?.member === true);
  const kept = core.peekKeptGroups(who), eligible = core.peekKeptEligibility(who);
  const facts: RolePersonFacts = kept.kind === "complete" ? kept : eligible.eligible ? { kind: "eligible", person: who, observedAt: core.now() } : { kind: "unknown" };
  const rooms = o.roomsOffered ? core.atomic((db) => ({
    sources: roomCreatorSources(core, db, key),
    everyone: !!db.prepare("SELECT 1 FROM hub_room_creation_everyone WHERE enabled=1").get(),
    roles: described ? roomRoleSources(described.policy, who, facts, core.now(), core.deps.config.administrator) : null,
  })) : null;
  let apps: (ReturnType<typeof aiAppSources> & { enabled: boolean }) | null = null;
  if (o.mcp) {
    const s = o.mcp.read(), facts = s.subjects.some((x) => x.kind === "group") ? core.peekKeptGroups(who) : null;
    apps = { ...aiAppSources(s, s.subjects, key, member, facts?.kind === "complete" ? facts.groups : null), enabled: s.enabled };
  }
  const personal = o.personal ? core.atomic((db) => o.personal!.creatorSources(db, key)) : null;
  return { facts: described?.facts ?? "unknown", chat: self?.ask_agents ?? null, share: self?.publish_agents ?? null, connect: self?.pair_fleet ?? null, rooms, apps, personal };
}
