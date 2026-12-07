/** Pure confirmation projection. Facts must be freshly acquired by the server control; this returns no action permit. */
import { z } from "zod";
import type { PersonKey } from "../types.js";
import { personKeyString } from "../identity.js";
import { person, validated } from "../validation.js";
import { evaluateGroupPolicy, GROUP_CAPABILITIES, parseGroupPolicy, type GroupPersonFacts, type GroupCapability, type HubGroupDecision, type HubGroupPolicy } from "./model.js";
import { parseHubGroupResource, type HubGroupResource, type HubGroupResourceView } from "./resources.js";
import { HubGroupPolicyError } from "./store.js";
import { parseRolePolicy, type HubRolePolicy } from "../roles/model.js";
import { evaluateRolePolicy, type RoleDecision } from "../roles/evaluate.js";
import type { GroupImpact, GroupImpactPerson, GroupImpactResource } from "./admin-dto.js";

const grantGroup = person.extend({ includeNested: z.boolean().optional() });

export interface HubGroupImpactPerson {
  readonly key: PersonKey; readonly name: string | null; readonly login: string | null; readonly hasAskGrant: boolean;
  /** Candidate immutable group subjects, evaluated only against this preview's fresh known-person facts. */
  readonly askGroups?: readonly (PersonKey & { includeNested?: boolean })[];
}
export interface HubGroupImpactResource {
  readonly resource: HubGroupResource; readonly display: GroupImpactResource;
  readonly lifecycle: Pick<HubGroupResourceView, "source" | "state" | "revision"> | null;
}
export interface HubGroupHeldImpact extends GroupImpactPerson { readonly reason: "membership-unknown"; readonly capabilities: readonly GroupCapability[] }
const capability = (r: HubGroupResource): GroupCapability => r.kind === "fleet" ? "pair_fleet" : r.kind === "exposure" ? "publish_agents" : "ask_agents";
const denied = (p: Pick<HubGroupPolicy,"state" | "denies">, key: PersonKey, cap: GroupCapability) => p.state !== "never-enabled"
  && p.denies.some(d => personKeyString(d.person) === personKeyString(key) && d.deny.includes(cap));
/** Explicit narrowing is confirmed independently of an uncertain directory observation. */
function decision(p: HubGroupPolicy, key: PersonKey, cap: GroupCapability, facts: GroupPersonFacts, teams: readonly string[] = []): HubGroupDecision {
  if (denied(p, key, cap)) return { outcome: "deny", reason: "person-denied", authoritative: true, groups: [], maxFleets: 0 };
  return evaluateGroupPolicy(p, key, cap, facts, teams);
}
interface ImpactInput<P> {
  before: P; next: P; administrator: PersonKey;
  people: readonly HubGroupImpactPerson[]; resources: readonly HubGroupImpactResource[];
  facts: ReadonlyMap<string, GroupPersonFacts>;
  teamMemberships?: ReadonlyMap<string, readonly string[]>;
  teamMembers?: number;
}
type ImpactPolicy = HubGroupPolicy | HubRolePolicy;
type Decide = (policy: ImpactPolicy, key: PersonKey, cap: GroupCapability, facts: GroupPersonFacts) => HubGroupDecision | RoleDecision;
export function buildHubGroupImpact(input: ImpactInput<HubGroupPolicy>) {
  return buildImpact({...input,before:parseGroupPolicy(input.before),next:parseGroupPolicy(input.next)},
    (p,key,cap,facts) => decision(p as HubGroupPolicy,key,cap,facts,input.teamMemberships?.get(personKeyString(key))));
}
/** Same resource/provenance rules, evaluated on the complete role graph without flattening scopes or per-cap quotas. */
export function buildHubRoleImpact(input: ImpactInput<HubRolePolicy> & { at: number }) {
  return buildImpact({...input,before:parseRolePolicy(input.before),next:parseRolePolicy(input.next)}, (p,key,cap,facts) => {
    if (denied(p,key,cap)) return {outcome:"deny",reason:"person-denied",authoritative:true,via:[],maxFleets:0,nextExpiry:null};
    return evaluateRolePolicy(p,key,cap,null,{subject:facts,teams:input.teamMemberships?.get(personKeyString(key))},input.at,input.administrator);
  });
}
function buildImpact(input: ImpactInput<ImpactPolicy>, decide: Decide) {
  const {before,next} = input, administrator = validated(person,input.administrator);
  if (next.realm !== before.realm || next.generation !== before.generation || next.revision !== before.revision || administrator.realm !== before.realm) throw new HubGroupPolicyError("invalid");
  if ((before.state !== "never-enabled" && next.state === "never-enabled") || (before.state === "never-enabled" && next.state === "suspended")) throw new HubGroupPolicyError("invalid");
  const people = new Map<string, HubGroupImpactPerson>(), owners = new Set<string>();
  const add = (value: HubGroupImpactPerson) => {
    const key = validated(person, value.key), id = personKeyString(key);
    if (key.realm !== before.realm || people.has(id)) throw new HubGroupPolicyError("invalid");
    const askGroups = value.askGroups?.map(g => validated(grantGroup, g));
    if (askGroups?.some(g => g.realm !== before.realm)) throw new HubGroupPolicyError("invalid");
    people.set(id, { key, name: value.name, login: value.login, hasAskGrant: value.hasAskGrant, ...(askGroups?.length ? { askGroups } : {}) });
  };
  for (const p of input.people) add(p);
  if (!people.has(personKeyString(administrator))) add({ key: administrator, name: null, login: null, hasAskGrant: false });
  const resources = input.resources.map(row => {
    const resource = parseHubGroupResource(row.resource), id = personKeyString(resource.owner);
    if (resource.owner.realm !== before.realm || (resource.kind === "asker" && row.lifecycle?.source === "manual")) throw new HubGroupPolicyError("invalid");
    if (!people.has(id)) add({ key: resource.owner, name: null, login: null, hasAskGrant: false });
    if (resource.kind !== "asker") owners.add(id);
    return { resource, lifecycle: row.lifecycle, display: { kind: resource.kind, id: resource.id, revision: resource.revision,
      label: row.display.label, owner: row.display.owner ? { name: row.display.owner.name } : null } };
  }).sort((a, b) => JSON.stringify(a.resource).localeCompare(JSON.stringify(b.resource)));
  const losingActions: GroupImpactPerson[] = [], losingPublication: GroupImpactPerson[] = [], held: HubGroupHeldImpact[] = [];
  for (const [id, p] of [...people].sort(([a], [b]) => a.localeCompare(b))) {
    const facts = input.facts.get(id) ?? { kind: "unknown" as const }, losing: GroupCapability[] = [], uncertain: GroupCapability[] = [];
    const groupGrant = !p.askGroups?.length ? false : facts.kind === "unknown" ? undefined
      : facts.kind === "complete" && personKeyString(facts.person) === id ? p.askGroups.some(g => (g.includeNested ? facts.nestedGroups : facts.groups)?.includes(g.objectId))
        || (p.askGroups.some(g => g.includeNested) && !facts.nestedGroups ? undefined : false)
      : facts.kind === "ineligible" && personKeyString(facts.person) === id ? false : undefined;
    for (const cap of GROUP_CAPABILITIES) {
      const current = decide(before, p.key, cap, facts), after = decide(next, p.key, cap, facts);
      if (after.outcome === "unknown") uncertain.push(cap);
      else if (after.outcome === "deny") {
        const grantOrAdmin = p.hasAskGrant || groupGrant === true || id === personKeyString(administrator);
        const legacyAction = current.outcome === "legacy" && (cap === "ask_agents" ? grantOrAdmin : cap === "publish_agents" && owners.has(id));
        // M-4201: a loss is something the person can do now. Chat is lost by a grant holder or the administrator who chats
        // now (allow, or the legacy open Hub) or may (an unknown answer, said as a loss rather than hidden); one already
        // denied before (no role, or group permissions switched off: evaluate.ts "suspended") loses nothing.
        if (current.outcome === "allow" || legacyAction || (cap === "ask_agents" && grantOrAdmin && current.outcome === "unknown")) losing.push(cap);
      }
      if (cap === "ask_agents" && groupGrant === undefined && !uncertain.includes(cap)) uncertain.push(cap);
    }
    const display = { personId: id, name: p.name, login: p.login };
    if (losing.length) losingActions.push({ ...display, capabilities: losing });
    if (uncertain.length) held.push({ ...display, capabilities: uncertain, reason: "membership-unknown" });
    if (owners.has(id) && decide(next, p.key, "publish_agents", facts).outcome === "deny") losingPublication.push(display);
  }
  const capture: HubGroupResource[] = [], suspend: HubGroupResource[] = [], grandfathered: GroupImpactResource[] = [], suspendedOnSave: GroupImpactResource[] = [];
  for (const row of resources) {
    const r = row.resource, firstEnable = before.state === "never-enabled" && next.state === "enabled" && r.kind !== "asker";
    if (firstEnable && row.lifecycle?.source === "group") throw new HubGroupPolicyError("conflict");
    const manual = row.lifecycle?.source === "manual" || row.lifecycle?.source === "code" || firstEnable, active = row.lifecycle?.state !== "suspended";
    if (firstEnable && !row.lifecycle) capture.push(r);
    const after = decide(next, r.owner, capability(r), input.facts.get(personKeyString(r.owner)) ?? { kind: "unknown" });
    const narrowing = row.lifecycle?.source === "code"
      ? next.denies.some(d => personKeyString(d.person) === personKeyString(r.owner) && d.deny.includes(capability(r)))
      : manual ? denied(next, r.owner, capability(r))
      // M-4227: switching group permissions off suspends no one's record; switching back on restores exactly what they had.
      : row.lifecycle?.source === "group" && after.outcome === "deny" && after.authoritative && after.reason !== "suspended";
    if (active && narrowing) { suspend.push(r); suspendedOnSave.push(row.display); }
    else if (active && manual) grandfathered.push(row.display);
  }
  const adminFacts = input.facts.get(personKeyString(administrator)) ?? { kind: "unknown" as const };
  const adminNow = decide(before, administrator, "ask_agents", adminFacts), adminAfter = decide(next, administrator, "ask_agents", adminFacts);
  // M-4201: the administrator loses Chat only if they have it now (or may: unknown), as for everyone above.
  const adminLosesChat = adminAfter.outcome === "deny" && adminNow.outcome !== "deny";
  const impact: GroupImpact & { readonly held: readonly HubGroupHeldImpact[] } = {
    losingActions, losingPublication, grandfathered, suspendedOnSave, adminLosesChat, held,
    ...(input.teamMembers !== undefined ? { teamMembers: input.teamMembers } : {}),
  };
  return { impact, capture, suspend };
}
