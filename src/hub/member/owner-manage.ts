/**
 * M-4183 S-322 (design docs/design/hub-owner-management-in-fleet.md §5 "Fleet side"): the member side of
 * `owner-manage-v1`. A Fleet admin manages this Fleet's shared agents on the Hub, acting as the Fleet's Hub owner (the
 * Hub reads the owner from the link, never from here).
 *
 * - `HubMemberOwnerManage` sends one `owner.request` per call over the current link and reads its `owner.result`. It
 *   sends nothing to a Hub that did not offer the capability (`hub-too-old`), and a write whose answer did not arrive is
 *   reported `uncertain` ("not confirmed"): the caller re-reads, and a retry with the same operation id is replay-safe (G10).
 * - `createHubMemberOwnerApi` is what the Settings routes call. Widening goes through one held change (`changes`, G2):
 *   up to 50 items, each with its own operation id carried in the held request, applied one by one in order. An item that
 *   fails does not stop the rest and nothing is retried behind the owner's back; the answer lists every item's outcome.
 *
 * Importing this file creates no state.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { HubMemberLink } from "../client.js";
import {
  HUB_OWNER_MANAGE_CAPABILITY, ownerRequestSchema, isOwnerWrite,
  type HubOwnerRequest, type HubOwnerResult, type OwnerErrorCode, type OwnerOp,
} from "../owner-manage-model.js";
import { settingsSummary, summaryLine, summaryMessage } from "../../settings-summary.js";
import { groupGrantName } from "../group-grant-name.js";
import { validPeopleQuery } from "../people-query.js";
import { GRANT_RESOLVE_MAX } from "../directory/types.js";
import { HUB_TEST_QUESTION_CAPABILITY } from "../test-question-model.js";
import type { SettingsSummaryPresentation } from "../../settings-summary.js";

export type HubOwnerState = "unavailable" | "hub-too-old" | "ready";
/** The Hub's own refusal codes, plus what the Fleet itself decides before or around a call. */
export type HubOwnerRefusalCode = OwnerErrorCode | "uncertain" | "hub-too-old";
type OkResult = Extract<HubOwnerResult, { ok: true }>;
export type HubOwnerValue<O extends OwnerOp> = Extract<OkResult, { op: O }>["value"];

export class HubOwnerRefusal extends Error {
  constructor(readonly code: HubOwnerRefusalCode, readonly retryable: boolean) { super(`Hub owner call refused: ${code}`); }
}

export class HubMemberOwnerManage {
  private link: HubMemberLink | null = null;
  constructor(private readonly options: { current(): boolean }) {}
  connected(link: HubMemberLink | null): void { this.link = link; }
  close(): void { this.link = null; }
  state(): HubOwnerState {
    const link = this.link;
    if (!link || !this.options.current() || !link.current()) return "unavailable";
    return link.features.has(HUB_OWNER_MANAGE_CAPABILITY) ? "ready" : "hub-too-old";
  }
  /**
   * One owner call. A write needs its operation id (the caller keeps it, so a retry replays); a read takes none. The
   * request is checked against the protocol's own schema before anything is sent.
   */
  async call<O extends OwnerOp>(op: O, input: unknown, operationId?: string): Promise<HubOwnerValue<O>> {
    const link = this.link;
    if (!link || !this.options.current() || !link.current()) throw new HubOwnerRefusal("unavailable", true);
    if (!link.features.has(HUB_OWNER_MANAGE_CAPABILITY)) throw new HubOwnerRefusal("hub-too-old", false);
    const write = isOwnerWrite(op);
    if (write !== (operationId !== undefined)) throw new HubOwnerRefusal("invalid", false);
    const parsed = ownerRequestSchema.safeParse({ op, input, ...(write ? { operationId } : {}) });
    if (!parsed.success) throw new HubOwnerRefusal("invalid", false);
    // #5946: an older Hub's strict reader would end the link over an operation it doesn't know.
    if (op === "test" && !link.features.has(HUB_TEST_QUESTION_CAPABILITY)) throw new HubOwnerRefusal("unsupported", false);
    const request: HubOwnerRequest = parsed.data;
    let frame;
    try {
      frame = await link.exchange({ v: 1, type: "owner.request", requestId: randomUUID(), linkEpoch: link.linkEpoch, payload: request }, "owner.result");
    } catch {
      // Timed out, or the link ended with the call in flight: a write may or may not have happened.
      throw new HubOwnerRefusal(write ? "uncertain" : "unavailable", true);
    }
    if (frame.type !== "owner.result") throw new HubOwnerRefusal(write ? "uncertain" : "unavailable", true);
    const result = frame.payload;
    if (!result.ok) throw new HubOwnerRefusal(result.code, result.retryable);
    if (result.op !== op) throw new HubOwnerRefusal(write ? "uncertain" : "unavailable", true);
    return result.value as HubOwnerValue<O>;
  }
}

// The held change (G2): the widening items, each with the operation id it keeps across a retried Apply.
const uuid = z.string().uuid();
const epoch = z.number().int().min(0);
export const OWNER_CHANGES_MAX = 50;
/** S-324: grant-list pages read to name one agent's extends (100 grants a page). */
const OWNER_LABEL_PAGES = 10;
/** S-333 (Prism #4898 P2): the optional people-name reads at proposal — how many (one per agent) and how long in all. */
export const OWNER_PERSON_LABEL_READS = 2, OWNER_PERSON_LABEL_MS = 3_000;
// S-324: two advisory hints, never authority. A team grant's `label` is the name the owner picked, which the Hub's own
// team search must confirm for that team id; an extend's `exposureId` says whose grant list names its subject. Both
// only feed the confirmation summary (`labels`), and a name the Hub does not confirm refuses the proposal.
const hint = z.string().trim().min(1).max(64);
const changeItem = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("grant"), operationId: uuid, input: z.unknown(), label: hint.optional() }),
  z.strictObject({ kind: z.literal("extend"), operationId: uuid, input: z.unknown(), exposureId: uuid.optional() }),
  z.strictObject({ kind: z.literal("resume"), operationId: uuid, input: z.strictObject({ exposureId: uuid, revision: epoch, sharingEpoch: epoch }) }),
  z.strictObject({ kind: z.literal("findable"), operationId: uuid, input: z.strictObject({ exposureId: uuid, exposureRevision: epoch.min(1), ifRevision: epoch }) }),
  z.strictObject({ kind: z.literal("previous"), operationId: uuid, input: z.unknown() }),
]);
const changesSchema = z.strictObject({ items: z.array(changeItem).min(1).max(OWNER_CHANGES_MAX) })
  .refine(v => new Set(v.items.map(i => i.operationId)).size === v.items.length);
export type HubOwnerChangeKind = z.infer<typeof changeItem>["kind"];
type Planned = { kind: HubOwnerChangeKind; operationId: string; request: Extract<HubOwnerRequest, { operationId: string }>; label?: string; exposureId?: string };
/** S-333: a person as the Hub names them — its display name and login, kept apart so each language brackets them its own way. */
export interface HubOwnerPersonLabel { name: string; login: string }
/** S-324: the names the Hub confirmed for a held change's summary, by operation id (team grants and extends; S-333: people). */
export type HubOwnerLabels = Readonly<Record<string, string | HubOwnerPersonLabel>>;

/** Each item as the owner call it becomes, checked against the protocol schema; anything else refuses the whole change. */
export function ownerChanges(raw: unknown): Planned[] {
  const parsed = changesSchema.safeParse(raw);
  if (!parsed.success) throw new HubOwnerRefusal("invalid", false);
  return parsed.data.items.map(item => {
    const call = item.kind === "grant" ? { op: "grant", input: item.input }
      : item.kind === "extend" ? { op: "extend", input: item.input }
      : item.kind === "resume" ? { op: "sharing", input: { ...item.input, paused: false } }
      : item.kind === "findable" ? { op: "room-discovery", input: { ...item.input, findable: true } }
      : { op: "previous-use", input: item.input };
    const request = ownerRequestSchema.safeParse({ ...call, operationId: item.operationId });
    if (!request.success || !("operationId" in request.data)) throw new HubOwnerRefusal("invalid", false);
    return { kind: item.kind, operationId: item.operationId, request: request.data as Planned["request"],
      ...("label" in item && item.label !== undefined ? { label: item.label } : {}),
      ...("exposureId" in item && item.exposureId !== undefined ? { exposureId: item.exposureId } : {}) };
  });
}

export type HubOwnerItemOutcome = { operationId: string; kind: HubOwnerChangeKind } & ({ ok: true; value: unknown } | { ok: false; error: HubOwnerRefusalCode; retryable: boolean });

export interface HubMemberOwnerApi {
  state(): HubOwnerState;
  /**
   * S-324: the realm a group grant names, the paired owner's own (the Hub's group search returns no realm, and the Hub
   * refuses a group outside its directory's realm). Null when this member has no paired owner.
   */
  groupRealm(): string | null;
  read<O extends "view" | "detail" | "grants" | "search" | "grant-preview" | "previous-view" | "activity" | "rooms">(op: O, input: unknown): Promise<HubOwnerValue<O>>;
  /** A narrowing or own-agent write that runs at once (G2 leaves it out of the held change). */
  write<O extends "revoke" | "sharing" | "intro" | "quota" | "room-discovery" | "room-remove" | "test">(op: O, input: unknown, operationId: string): Promise<HubOwnerValue<O>>;
  /**
   * The held change's confirmation summary, from the request and the names `labels` resolved (no Hub call here). A team
   * grant or an extend without its resolved name refuses (`conflict`): the summary never shows a short id or free text.
   */
  preview(raw: unknown, labels?: HubOwnerLabels): { summary: string[]; summary_i18n?: SettingsSummaryPresentation };
  /**
   * S-324: resolve those names from the Hub when the change is proposed. A team's name only when the Hub's team search
   * returns that very team id under it; an extend's subject from that agent's grant list (a person as "name (login)"); a
   * group's DN only in the paired owner's realm and when the Hub's group search returns that GUID under that DN.
   * Anything the Hub does not confirm refuses with `conflict`, and the page reloads.
   */
  labels(raw: unknown): Promise<HubOwnerLabels>;
  /**
   * Apply a confirmed held change: every item in order, each on its own. `current` is the Fleet's own authority for this
   * change (the Settings execution, its live administrator, the same member), asked again before each item is sent: the
   * Hub authenticates the paired owner and cannot see it. Once it fails, nothing more is sent; the items already answered
   * keep their outcomes and the rest are `stale` (not sent).
   */
  apply(raw: unknown, current?: () => boolean): Promise<{ partial: boolean; items: HubOwnerItemOutcome[] }>;
}

type GrantRequest = Extract<HubOwnerRequest, { op: "grant" }>["input"];
/**
 * A grant's summary line from what the Hub itself checks again, never a free-text name: a person's login; a group's CN
 * followed by its full DN as the Hub's group search returned it for that GUID (Prism #4894: the confirmer sees the card
 * without the search, and two groups may share a CN in different OUs), its realm (the paired owner's, checked in
 * `labels`) and whether members of nested groups are included; a team's name as the Hub's team search confirmed it.
 * `confirmed` is that name (`labels`): without it the summary refuses.
 */
function grantLine(r: GrantRequest, agent: string, label?: string | HubOwnerPersonLabel) {
  const s = r.subject;
  const confirmed = typeof label === "string" ? label : undefined;
  if (s.kind === "group") {
    if (confirmed === undefined || confirmed.toLowerCase() !== s.dn.toLowerCase()) throw new HubOwnerRefusal("conflict", false);
    const key = s.includeNested ? "hub.owner.summary.grantGroupNested" : "hub.owner.summary.grantGroupDirect";
    const scope = s.includeNested ? "including nested groups" : "direct members only";
    const cn = groupGrantName(confirmed);
    if (cn === confirmed) return summaryLine(`Allow the group ${confirmed} in ${s.group.realm} (${scope}) to ask "${agent}" for ${r.days}\u00a0days`, summaryMessage(key, confirmed, s.group.realm, agent, r.days));
    // S-333: the CN and its DN as separate arguments, so each language brackets the DN its own way (zh: full-width).
    return summaryLine(`Allow the group ${cn} (${confirmed}) in ${s.group.realm} (${scope}) to ask "${agent}" for ${r.days}\u00a0days`,
      summaryMessage(`${key}Dn`, cn, confirmed, s.group.realm, agent, r.days));
  }
  if (s.kind === "team") {
    const team = confirmed;
    if (team === undefined) throw new HubOwnerRefusal("conflict", false);
    return summaryLine(`Allow the team "${team}" to ask "${agent}" for ${r.days}\u00a0days`, summaryMessage("hub.owner.summary.grantTeam", team, agent, r.days));
  }
  const login = r.login ?? "";
  // S-333: the Hub's own name for this person and login, as every other line names a person; without it, the login alone.
  if (typeof label === "object" && label.login.toLowerCase() === login.toLowerCase())
    return summaryLine(`Allow ${label.name} (${label.login}) to ask "${agent}" for ${r.days}\u00a0days`, summaryMessage("hub.owner.summary.grantPerson", label.name, label.login, agent, r.days));
  return summaryLine(`Allow ${login} to ask "${agent}" for ${r.days}\u00a0days`, summaryMessage("hub.owner.summary.grant", login, agent, r.days));
}

export function createHubMemberOwnerApi(deps: {
  owner: HubMemberOwnerManage;
  /** This Fleet's shared agent behind an exposure id, for the summary (the Hub's G4 decides whose it really is). */
  exposureName(exposureId: string): string | undefined;
  /** S-324: the paired owner's realm (for a group grant's subject). */
  ownerRealm?(): string | undefined;
}): HubMemberOwnerApi {
  const name = (id: string) => deps.exposureName(id) ?? id.slice(0, 8);
  return {
    state: () => deps.owner.state(),
    groupRealm: () => deps.ownerRealm?.() || null,
    read: (op, input) => deps.owner.call(op, input),
    write: (op, input, operationId) => {
      // Findable on widens who can reach the agent: only through the held change.
      if (op === "room-discovery" && (input as { findable?: unknown } | null)?.findable !== false) return Promise.reject(new HubOwnerRefusal("denied", false));
      if (op === "sharing" && (input as { paused?: unknown } | null)?.paused !== true) return Promise.reject(new HubOwnerRefusal("denied", false));
      return deps.owner.call(op, input, operationId);
    },
    preview(raw, labels = {}) {
      const resolved = (id: string) => Object.prototype.hasOwnProperty.call(labels, id) ? labels[id] : undefined;
      const planned = ownerChanges(raw);
      const lines = planned.map(({ request: r, operationId, exposureId }) => {
        switch (r.op) {
          case "grant": return grantLine(r.input, name(r.input.exposureId), resolved(operationId));
          case "extend": {
            const who = resolved(operationId);
            if (who === undefined || exposureId === undefined) throw new HubOwnerRefusal("conflict", false);
            if (typeof who === "object") return summaryLine(`Extend access to "${name(exposureId)}" for ${who.name} (${who.login}), so it ends ${r.input.days}\u00a0days from now`,
              summaryMessage("hub.owner.summary.extendPerson", who.name, who.login, name(exposureId), r.input.days));
            return summaryLine(`Extend access to "${name(exposureId)}" for ${who}, so it ends ${r.input.days}\u00a0days from now`,
              summaryMessage("hub.owner.summary.extend", who, name(exposureId), r.input.days));
          }
          case "sharing": return summaryLine(`Resume sharing "${name(r.input.exposureId)}"`, summaryMessage("hub.owner.summary.resume", name(r.input.exposureId)));
          case "room-discovery": return summaryLine(`Let rooms find "${name(r.input.exposureId)}"`, summaryMessage("hub.owner.summary.findable", name(r.input.exposureId)));
          case "previous-use": return summaryLine(`Add back the people who could ask "${name(r.input.exposureId)}" before sharing stopped`, summaryMessage("hub.owner.summary.previous", name(r.input.exposureId)));
          default: throw new HubOwnerRefusal("invalid", false);
        }
      });
      return settingsSummary([...lines, summaryLine("These changes are made as this Fleet's Hub owner.", summaryMessage("hub.owner.summary.madeAs"))]);
    },
    async labels(raw) {
      const personLabels = async (people: { operationId: string; exposureId: string; exposureRevision: number; person: { realm: string; objectId: string }; login: string }[],
        out: Record<string, string | HubOwnerPersonLabel>) => {
        const byAgent = new Map<string, typeof people>();
        for (const p of people) {
          if (!validPeopleQuery(p.login.slice(0, 64).trim())) continue;
          const key = `${p.exposureId}:${p.exposureRevision}`;
          byAgent.set(key, [...byAgent.get(key) ?? [], p]);
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<"late">(resolve => { timer = setTimeout(() => resolve("late"), OWNER_PERSON_LABEL_MS); timer.unref?.(); });
        try {
          for (const group of [...byAgent.values()].slice(0, OWNER_PERSON_LABEL_READS)) {
            const entries = [...new Map(group.map(p => [p.login.toLowerCase(), p.login.slice(0, 64).trim()])).values()].slice(0, GRANT_RESOLVE_MAX);
            const read = deps.owner.call("search", { exposureId: group[0]!.exposureId, exposureRevision: group[0]!.exposureRevision, kind: "person", entries });
            read.catch(() => {});
            const found = await Promise.race([read, late]).catch(() => null);
            if (found === "late") return;
            const rows = found && found.ok && "resolved" in found && found.resolved ? found.resolved.flatMap(r => r.candidates) : [];
            for (const p of group) {
              const row = rows.find(c => c.person.realm === p.person.realm && c.person.objectId === p.person.objectId && c.login.toLowerCase() === p.login.toLowerCase());
              if (row) out[p.operationId] = { name: row.displayName, login: row.login };
            }
          }
        } finally { clearTimeout(timer); }
      };
      const out: Record<string, string | HubOwnerPersonLabel> = {};
      const grantLists = new Map<string, Map<string, string | HubOwnerPersonLabel>>();
      // An extend's subject, from its agent's grant list (paged, bounded): the name the Hub stores, never the page's.
      const grantNames = async (exposureId: string) => {
        let names = grantLists.get(exposureId);
        if (names) return names;
        names = new Map();
        let cursor: string | undefined;
        for (let page = 0; page < OWNER_LABEL_PAGES; page++) {
          const v = await deps.owner.call("grants", { exposureId, ...(cursor ? { cursor } : {}) });
          for (const g of v.grants) names.set(g.id, g.subject.kind === "person" ? { name: g.subject.name, login: g.subject.login } : g.subject.name);
          if (!v.cursor) break;
          cursor = v.cursor;
        }
        grantLists.set(exposureId, names);
        return names;
      };
      const people: { operationId: string; exposureId: string; exposureRevision: number; person: { realm: string; objectId: string }; login: string }[] = [];
      for (const { request: r, operationId, label, exposureId } of ownerChanges(raw)) {
        if (r.op === "grant" && r.input.subject.kind === "team") {
          if (label === undefined) throw new HubOwnerRefusal("conflict", false);
          const found = await deps.owner.call("search", { exposureId: r.input.exposureId, exposureRevision: r.input.exposureRevision, kind: "team", q: label });
          const teamId = r.input.subject.teamId;
          const team = found.ok && "teams" in found ? found.teams.find(t => t.id === teamId) : undefined;
          if (!team) throw new HubOwnerRefusal("conflict", false);
          out[operationId] = team.name;
        } else if (r.op === "grant" && r.input.subject.kind === "group") {
          // Prism #4894 (security): a group's realm must be the paired owner's, and the Hub's own group search must return
          // this GUID under this DN, before a card shows them as fact. The Hub checks all of it again when it writes.
          const s = r.input.subject, realm = deps.ownerRealm?.();
          if (!realm || s.group.realm !== realm) throw new HubOwnerRefusal("conflict", false);
          const q = groupGrantName(s.dn).slice(0, 64).trim();
          if (!validPeopleQuery(q)) throw new HubOwnerRefusal("conflict", false);
          const found = await deps.owner.call("search", { exposureId: r.input.exposureId, exposureRevision: r.input.exposureRevision, kind: "group", q });
          const row = found.ok && "groups" in found ? found.groups.find(g => g.objectId === s.group.objectId && g.dn.toLowerCase() === s.dn.toLowerCase()) : undefined;
          if (!row) throw new HubOwnerRefusal("conflict", false);
          out[operationId] = row.dn;
        } else if (r.op === "grant" && r.input.subject.kind === "person") {
          people.push({ operationId, exposureId: r.input.exposureId, exposureRevision: r.input.exposureRevision, person: r.input.subject.person, login: r.input.login ?? "" });
        } else if (r.op === "extend") {
          if (exposureId === undefined) throw new HubOwnerRefusal("conflict", false);
          const who = (await grantNames(exposureId)).get(r.input.grantId);
          if (who === undefined) throw new HubOwnerRefusal("conflict", false);
          out[operationId] = who;
        }
      }
      // S-333: the people's names, after every required check above (Prism #4898 P2: optional reads never spend the search
      // budget those need). Presentation only, never a new refusal: one pasted-list read per agent (10 logins a unit),
      // at most OWNER_PERSON_LABEL_READS of them within OWNER_PERSON_LABEL_MS in all; a row counts only for this person and
      // login. Anything else — not found, refused, slow — leaves the login alone on its line.
      await personLabels(people, out);
      return out;
    },
    async apply(raw, current = () => true) {
      const items: HubOwnerItemOutcome[] = [];
      let fenced = false;
      for (const { kind, operationId, request } of ownerChanges(raw)) {
        if (fenced || !current()) { fenced = true; items.push({ operationId, kind, ok: false, error: "stale", retryable: false }); continue; }
        try { items.push({ operationId, kind, ok: true, value: await deps.owner.call(request.op, request.input, operationId) }); }
        catch (err) {
          const r = err instanceof HubOwnerRefusal ? err : new HubOwnerRefusal("uncertain", true);
          items.push({ operationId, kind, ok: false, error: r.code, retryable: r.retryable });
        }
      }
      return { partial: items.some(i => !i.ok), items };
    },
  };
}
