/** One operation's owner-grant subject proof. No browser-session dependency in durable phases. Group facts are the asker's kept
 * ones (M-4150 B, HubCore.keptGroups: at most 13 h old), read from the directory when missing or older. */
import { personKeyString } from "./identity.js";
import { HubProtocolError, person, uuid, validated } from "./validation.js";
import type { HubGrant, PersonKey } from "./types.js";
import type { GroupCheckContext } from "./group-policy/store.js";
import { MAX_POLICY_MEMBERSHIPS, type PolicyGroupFacts } from "./directory/groups.js";
import type { HubCore, HubOperationPermit } from "./http/core.js";
import { grantOf, readDirectAccess } from "./catalog.js";
import { HUB_ELIGIBILITY_STALE_MS } from "./kept-age.js";

export interface HubGrantSubjectProof extends HubOperationPermit {
  readonly expiresAt: number;
  /** Data-only selection fence; does NOT authorize an action or extend this proof deadline. */
  assertSelectionCurrent(): void;
  allows(grant: HubGrant, asker: PersonKey): boolean;
  projectList?<T>(work: (subject: HubGrantSubjectProof) => T): T;
}
/** Only for synchronous, read-only list projection. No disclosure or write inside work. */
export function projectGrantList<T>(proof: HubGrantSubjectProof, work: (subject: HubGrantSubjectProof) => T): T {
  return proof.projectList ? proof.projectList(work) : work(proof);
}

const same = (a: PersonKey, b: PersonKey) => personKeyString(a) === personKeyString(b);
const bytes = (g: HubGrant) => JSON.stringify(g);
/** One bounded directory observation can prove several grant subjects for the SAME asker in one catalog operation. */
export async function prepareGrantAccess(core: HubCore, ids: readonly string[], input: PersonKey, incoming: GroupCheckContext): Promise<HubGrantSubjectProof> {
  const proof = prepareSubject(core, ids, input, incoming, false);
  if (!proof) throw new HubProtocolError("unavailable");
  return proof;
}

/** Return no proof when the selection needs an asynchronous directory read. */
export function localGrantAccess(core: HubCore, id: string, asker: PersonKey, ctx: GroupCheckContext) {
  const proof = prepareSubject(core, [id], asker, ctx, true);
  if (proof instanceof Promise) throw new HubProtocolError("unavailable");
  return proof;
}

function prepareSubject(core: HubCore, ids: readonly string[], input: PersonKey, incoming: GroupCheckContext, localOnly: boolean) {
  const time = () => { const at = core.now(); if (!Number.isSafeInteger(at) || at < 0) throw new HubProtocolError("unavailable"); return at; };
  const asker = Object.freeze({ ...validated(person, input) }), current = incoming.current.bind(incoming);
  const ctx = { requestId: incoming.requestId, current: () => core.live() && current() === true };
  const assertContext = () => { core.check(); if (!ctx.current()) throw new HubProtocolError("revoked"); };
  assertContext();
  const grants = !ids.length ? new Map<string, HubGrant | null>() : core.atomic(db => new Map([...new Set(ids.map(id => validated(uuid, id)))].map(id => {
    const row = readDirectAccess(db, id); return [id, row ? grantOf(row) : null] as const;
  })));
  const epoch = core.revocationVersion(), directory = core.deps.directory, read = directory.readPolicyGroups;
  const activeGroups = [...grants.values()].flatMap(g => g?.subject.kind === "group" && g.state === "active" && g.startsAt <= time() && time() < g.expiresAt ? [g.subject] : []);
  const groupNeeded = activeGroups.length > 0;
  const nestedIds = [...new Set(activeGroups.filter(s => s.includeNested && s.group.realm === asker.realm).map(s => s.group.objectId))];
  if (nestedIds.length > MAX_POLICY_MEMBERSHIPS) throw new HubProtocolError("unavailable");
  const teamReader = core.deps.roomTeams, teamMethod = teamReader?.isMember;
  const teamIds = [...new Set([...grants.values()].flatMap(g => g?.subject.kind === "team" ? [g.subject.teamId] : []))];
  if (teamIds.length && (!teamReader || !teamMethod)) throw new HubProtocolError("unavailable");
  const teamObservations = !teamIds.length ? new Map<string, never>() : core.atomic(db => new Map(teamIds.map(id => [id, teamMethod!.call(teamReader!, db, id, personKeyString(asker))] as const)));
  const assertTeams = () => {
    if (!teamIds.length) return;
    if (core.deps.roomTeams !== teamReader || teamReader!.isMember !== teamMethod) throw new HubProtocolError("unavailable");
    core.atomic(db => { for (const [id, observed] of teamObservations) {
      if (JSON.stringify(teamMethod!.call(teamReader!, db, id, personKeyString(asker))) !== JSON.stringify(observed)) throw new HubProtocolError("revoked");
    } });
  };
  let facts: PolicyGroupFacts = { kind: "unknown" }, physical: HubOperationPermit | undefined;
  if (groupNeeded && localOnly) return undefined;
  if (groupNeeded) return observeGroups();
  return finish();

  async function observeGroups() {
    if (directory.groupPolicy !== "ad-direct-guid" || !read || directory.realm !== asker.realm) throw new HubProtocolError("unavailable");
    const started = time();
    // M-4150 B: the asker's kept group facts (HubCore.keptGroups), read live only when missing or older than 13 h.
    const observed = await core.grantDirectoryRead(asker, ctx, () => core.keptGroups(asker, nestedIds), false);
    physical = observed.permit; const value = observed.value, finished = time();
    // Deliberate change (called out for review): a kept answer is accepted while younger than 13 h, not only when it was
    // observed during this operation.
    if (value.kind === "unknown" || !same(validated(person, value.person), asker) || !Number.isSafeInteger(value.observedAt)
      || value.observedAt < started - HUB_ELIGIBILITY_STALE_MS || value.observedAt > finished) throw new HubProtocolError("unavailable");
    if (value.kind === "ineligible") {
      if (value.reason !== "gone" && value.reason !== "disabled") throw new HubProtocolError("unavailable");
      throw new HubProtocolError("revoked");
    }
    if (!Array.isArray(value.groups) || value.groups.length > MAX_POLICY_MEMBERSHIPS || value.groups.some(id => !uuid.safeParse(id).success)) throw new HubProtocolError("unavailable");
    if (nestedIds.length && (!Array.isArray(value.nestedGroups) || value.nestedGroups.length > nestedIds.length
      || value.nestedGroups.some(id => !nestedIds.includes(id)) || new Set(value.nestedGroups).size !== value.nestedGroups.length)) throw new HubProtocolError("unavailable");
    facts = { kind: "complete", ...(nestedIds.length ? { nestedGroups: Object.freeze([...value.nestedGroups!]) } : {}), person: asker, groups: Object.freeze([...new Set(value.groups)]), observedAt: value.observedAt };
    return finish();
  }

  function finish(): HubGrantSubjectProof {
    // A finite operation proof, not a session grant. Each use is also bounded by THAT grant's own recorded expiry.
    const created = time();
    const subjectMatches = (g: HubGrant) => g.subject.kind === "person" ? same(g.subject.person, asker)
      : g.subject.kind === "team" ? teamObservations.get(g.subject.teamId)?.member === true
      : facts.kind === "complete" && g.subject.group.realm === asker.realm && (g.subject.includeNested ? facts.nestedGroups ?? [] : facts.groups).includes(g.subject.group.objectId);
    // M-4150 B: the proof lives 5 s from now, and never past the kept answer's 13-hour bound.
    let deadline = Math.min(created + 5_000, facts.kind === "complete" ? facts.observedAt + HUB_ELIGIBILITY_STALE_MS : Infinity);
    for (const g of grants.values()) if (g && g.state === "active" && g.startsAt <= created && created < g.expiresAt
      && subjectMatches(g)) deadline = Math.min(deadline, g.expiresAt);
    if (facts.kind === "complete" && facts.observedAt > created) throw new HubProtocolError("unavailable");
    const used = new Map<string, HubGrant>();
    let lastObserved = created, clockRetired = false, actionRetired = false;
    const proofTime = () => {
      if (clockRetired) throw new HubProtocolError("unavailable");
      let at: number;
      try { at = time(); }
      catch (error) { clockRetired = actionRetired = true; throw error; }
      if (at < lastObserved) { clockRetired = actionRetired = true; throw new HubProtocolError("unavailable"); }
      lastObserved = at; return at;
    };
    const assertSelectionCurrent = () => {
      proofTime();
      assertContext(); physical?.assertCurrent(); assertTeams();
      if (used.size) core.atomic(db => { for (const [id, g] of used) {
        const row = readDirectAccess(db, id);
        if (!row || bytes(grantOf(row)) !== bytes(g) || proofTime() < g.startsAt || proofTime() >= g.expiresAt) throw new HubProtocolError("revoked");
      } });
      if (proofTime() < created || core.revocationVersion() !== epoch || core.deps.directory !== directory
        || (groupNeeded && directory.readPolicyGroups !== read)) throw new HubProtocolError("unavailable");
    };
    const assertCurrent = () => {
      if (actionRetired) throw new HubProtocolError("unavailable");
      assertSelectionCurrent();
      if (proofTime() >= deadline) { actionRetired = true; throw new HubProtocolError("unavailable"); }
    };
    const matches = (g: HubGrant, who: PersonKey) => {
      const captured = grants.get(g.id), now = proofTime();
      if (!same(who, asker) || !captured || bytes(captured) !== bytes(g) || g.state !== "active" || now < g.startsAt || now >= g.expiresAt) return false;
      const match = subjectMatches(g);
      if (!match) return false;
      const fresh = core.atomic(db => readDirectAccess(db, g.id));
      if (!fresh || bytes(grantOf(fresh)) !== bytes(g)) return false;
      used.set(g.id, g); return true;
    };
    const proof: HubGrantSubjectProof = {
      expiresAt: deadline, assertCurrent, assertSelectionCurrent,
      allows(g, who) { assertCurrent(); return matches(g, who); },
      projectList(work) {
        // Rechecking every previous grant before each row made lists quadratic.
        // Still read each exact grant, and fence the full set on BOTH sides.
        assertCurrent();
        let open = true;
        try {
          const result = work({ expiresAt: deadline, assertCurrent, assertSelectionCurrent, allows(g, who) {
            if (!open) throw new HubProtocolError("unavailable");
            return matches(g, who);
          } });
          if (typeof (result as { then?: unknown } | null)?.then === "function") {
            void Promise.resolve(result).catch(() => {});
            throw new HubProtocolError("invalid");
          }
          assertCurrent();
          return result;
        } finally { open = false; }
      },
    };
    assertCurrent(); return Object.freeze(proof);
  }
}
