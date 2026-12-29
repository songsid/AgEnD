/** Restricted ClassicBot rooms only. The caller owns the outbox connection and resolves identities. */
import type Database from "better-sqlite3";
import { RoomContactTurns, type RoomEvidence, type RoomFence } from "./room-contact-turns.js";
import type { HumanAuthority } from "./authority/web-authority.js";
import { randomUUID } from "node:crypto";
import { contactPersonKey, type ContactStoredPolicy } from "./contact-auth-store.js";
import type { ContactGrant, ContactPerson, ContactVerb } from "./contact-auth-types.js";

export interface RoomRoute {
  source: string;
  sourceGeneration: string;
  target: string;
  targetGeneration: string;
}
export interface RoomTerm {
  id: string;
  audience: { kind: "everyone" } | { kind: "people"; people: ContactPerson[] };
  verbs: ContactVerb[];
  expiresAt: string;
  remainingUses: number | null;
  createdBy: ContactPerson;
  createdAt: string;
}
export interface RoomEntry extends RoomRoute {
  revision: number;
  terms: RoomTerm[];
}
export interface RoomRequest extends RoomRoute {
  verb: ContactVerb;
  /** null if any participant lacks proof. Never use a subset. */
  people: ContactPerson[] | null;
}
export interface RoomAuthority {
  current(route: RoomRoute): boolean;
  managesTarget(target: string, actor: ContactPerson): boolean;
}
export interface RoomAdmissionAuthority extends RoomAuthority, RoomEvidence {
  /** Check current fleet membership and revocation of the exact receipt (including its web session). */
  fleetAdmin(source: string, actor: ContactPerson, proof: HumanAuthority): boolean;
}
export const ROOM_RULE_MS = 30 * 86_400_000;
const routeKey = (r: RoomRoute) => JSON.stringify([r.source, r.sourceGeneration, r.target, r.targetGeneration]);
const peopleOf = (r: RoomRequest) => [...new Map((r.people ?? []).map(p => [contactPersonKey(p), p])).values()];
const live = (term: Pick<RoomTerm, "expiresAt" | "remainingUses">, now: number) =>
  Date.parse(term.expiresAt) > now && (term.remainingUses === null || (Number.isSafeInteger(term.remainingUses) && term.remainingUses > 0));

/** An entry has independent terms. Combining expiry, quota or verb sets would widen a migrated rule. */
export class RoomContactRules {
  private readonly turns: RoomContactTurns;
  constructor(private readonly db: Database.Database, private readonly now: () => number = Date.now) {
    this.turns = new RoomContactTurns(db);
    db.exec(`
      CREATE TABLE IF NOT EXISTS room_contact_entries_v1 (
        route TEXT PRIMARY KEY, source TEXT NOT NULL, target TEXT NOT NULL, revision INTEGER NOT NULL, terms TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS room_contact_history_v1 (
        seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, source TEXT NOT NULL, action TEXT NOT NULL, image TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS room_contact_imports_v1 (
        legacy_id TEXT PRIMARY KEY, source TEXT NOT NULL, original TEXT NOT NULL
      );
    `);
  }

  read(route: RoomRoute): RoomEntry {
    const row = this.db.prepare("SELECT revision,terms FROM room_contact_entries_v1 WHERE route=?")
      .get(routeKey(route)) as { revision: number; terms: string } | undefined;
    const { source, sourceGeneration, target, targetGeneration } = route;
    return { source, sourceGeneration, target, targetGeneration, revision: row?.revision ?? 0,
      terms: row ? JSON.parse(row.terms) as RoomTerm[] : [] };
  }

  list(instance: string): RoomEntry[] {
    return RoomContactRules.listStored(this.db, instance);
  }

  static listStored(db: Database.Database, instance: string): RoomEntry[] {
    const rows = db.prepare("SELECT route, revision, terms FROM room_contact_entries_v1 WHERE source=? OR target=? ORDER BY route")
      .all(instance, instance) as { route: string; revision: number; terms: string }[];
    return rows.map(({ route, revision, terms }) => {
      const [source, sourceGeneration, target, targetGeneration] = JSON.parse(route) as string[];
      return { source, sourceGeneration, target, targetGeneration, revision, terms: JSON.parse(terms) as RoomTerm[] };
    }).filter(entry => entry.terms.length > 0);
  }

  private history(source: string, action: string, image: unknown): void {
    this.db.prepare("INSERT INTO room_contact_history_v1(at,source,action,image) VALUES (?,?,?,?)")
      .run(this.now(), source, action, JSON.stringify(image));
  }

  private save(entry: RoomEntry, terms: RoomTerm[], action: string, actor?: ContactPerson): RoomEntry {
    const key = routeKey(entry);
    const result = this.db.prepare(`INSERT INTO room_contact_entries_v1 VALUES (?,?,?,?,?)
      ON CONFLICT(route) DO UPDATE SET revision=excluded.revision, terms=excluded.terms
      WHERE revision=excluded.revision-1`).run(key, entry.source, entry.target, entry.revision + 1, JSON.stringify(terms));
    if (!result.changes) throw Error("conflict");
    this.history(entry.source, action, { key, revision: entry.revision + 1, actor, terms });
    if (action === "use") this.db.prepare("DELETE FROM room_contact_history_v1 WHERE action='use' AND at<?")
      .run(this.now() - 90 * 86_400_000);
    return this.read(entry);
  }

  /** Called only after the source is identified as a restricted room. Leave old pending ticket images intact.
   * Recheck after downgrade too. A removed rule must never reappear through a repeated import. */
  migrate(source: string, generation: string, targetGeneration: (target: string) => string | undefined): void {
    this.db.transaction(() => {
      const sentinel = JSON.stringify({ kind: "unknown", people: [], receiptIds: [], chain: [source] });
      const old = this.db.prepare("SELECT origin_json FROM contact_auth_origins WHERE instance=?").get(source) as { origin_json: string } | undefined;
      if (old?.origin_json !== sentinel) {
        this.history(source, "archive-origin", { generation, origin: old ? JSON.parse(old.origin_json) : null });
        this.db.prepare("INSERT INTO contact_auth_origins VALUES (?,?) ON CONFLICT(instance) DO UPDATE SET origin_json=excluded.origin_json")
          .run(source, sentinel);
        this.db.prepare("INSERT INTO contact_auth_origin_revisions VALUES (?,1) ON CONFLICT(instance) DO UPDATE SET revision=revision+1").run(source);
      }
      const rows = this.db.prepare(`SELECT instance,policy_json FROM contact_auth_policies
        WHERE EXISTS (SELECT 1 FROM json_each(policy_json,'$.grants') WHERE json_extract(value,'$.source')=?)`)
        .all(source) as { instance: string; policy_json: string }[];
      for (const row of rows) {
        const policy = JSON.parse(row.policy_json) as ContactStoredPolicy;
        for (const grant of policy.grants.filter(g => g.source === source)) {
          const fresh = this.db.prepare("INSERT INTO room_contact_imports_v1 VALUES (?,?,?) ON CONFLICT(legacy_id) DO NOTHING")
            .run(grant.id, source, JSON.stringify(grant)).changes;
          if (!fresh || grant.sourceGeneration !== generation || grant.target !== row.instance ||
              !grant.targetGeneration || grant.targetGeneration !== policy.generation ||
              grant.targetGeneration !== targetGeneration(row.instance) || !live(grant, this.now())) continue;
          this.importGrant(grant, generation, grant.targetGeneration);
        }
        policy.grants = policy.grants.filter(g => g.source !== source);
        policy.revision++;
        this.db.prepare("UPDATE contact_auth_policies SET revision=?,policy_json=? WHERE instance=?")
          .run(policy.revision, JSON.stringify(policy), row.instance);
      }
    })();
  }

  private importGrant(grant: ContactGrant, sourceGeneration: string, targetGeneration: string): void {
    const { source, target, person, id, verbs, expiresAt, remainingUses, createdAt, createdBy } = grant;
    const entry = this.read({ source, target, sourceGeneration, targetGeneration });
    this.save(entry, [...entry.terms, { id, verbs, expiresAt, remainingUses, createdAt, createdBy,
      audience: { kind: "people", people: [person] } }], "import");
  }

  /** Call inside the ticket decision transaction with the frozen request, never with client-supplied people. */
  allow(request: RoomRequest, revision: number, choice: "people" | "everyone", actor: ContactPerson, auth: RoomAuthority): RoomEntry {
    return this.db.transaction(() => {
      this.manage(request, actor, auth);
      const people = peopleOf(request);
      if (!people.length || (choice !== "people" && choice !== "everyone")) throw Error("invalid-grant-origin");
      const entry = this.read(request);
      if (entry.revision !== revision) throw Error("conflict");
      const now = this.now();
      const term: RoomTerm = { id: randomUUID(), verbs: [request.verb], remainingUses: null,
        createdBy: actor, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + ROOM_RULE_MS).toISOString(),
        audience: choice === "everyone" ? { kind: choice } : { kind: choice, people } };
      return this.save(entry, [...entry.terms.filter(t => live(t, now)), term], "allow", actor);
    })();
  }

  private manage(route: RoomRoute, actor: ContactPerson, auth: RoomAuthority): void {
    if (!auth.current(route) || !auth.managesTarget(route.target, actor)) throw Error("forbidden");
  }

  /** Editing may change expiry and remove listed writers. Adding anyone requires a new proven request. */
  adjust(route: RoomRoute, revision: number, actor: ContactPerson, auth: RoomAuthority, id: string,
    expiresAt: string, keys?: string[]): RoomEntry {
    return this.db.transaction(() => {
      this.manage(route, actor, auth);
      const entry = this.read(route);
      const term = entry.terms.find(t => t.id === id);
      if (revision !== entry.revision || !term || !live(term, this.now())) throw Error("conflict");
      const expiry = Date.parse(expiresAt);
      if (!(expiry > this.now() && expiry <= this.now() + ROOM_RULE_MS)) throw Error("invalid-grant");
      if (keys) {
        if (term.audience.kind !== "people") throw Error("invalid-grant");
        const people = term.audience.people.filter(p => keys.includes(contactPersonKey(p)));
        if (!people.length || people.length !== keys.length) throw Error("invalid-grant");
        term.audience = { kind: "people", people };
      }
      term.expiresAt = expiresAt;
      term.createdBy = actor;
      term.createdAt = new Date(this.now()).toISOString();
      return this.save(entry, entry.terms, "adjust", actor);
    })();
  }

  /** Deleting the final term keeps a revision tombstone so a stale card cannot recreate the route. */
  withdraw(route: RoomRoute, revision: number, actor: ContactPerson, auth: RoomAuthority, termId?: string): RoomEntry {
    return this.db.transaction(() => {
      this.manage(route, actor, auth);
      const entry = this.read(route);
      if (entry.revision !== revision || !entry.terms.length || (termId !== undefined && !entry.terms.some(t => t.id === termId)))
        throw Error("conflict");
      return this.save(entry, termId === undefined ? [] : entry.terms.filter(t => t.id !== termId), "withdraw", actor);
    })();
  }

  /** The callback admits exactly one new operation on this connection. Exceptions roll back every debit. */
  admit<T>(request: RoomRoute & { verb: ContactVerb; turn: RoomFence }, auth: RoomAdmissionAuthority,
    deliver: (ids: string[]) => T, parent?: Pick<RoomRoute, "source" | "sourceGeneration">): T | undefined {
    return this.db.transaction(() => {
      if (!auth.current(request) || request.turn.instance !== request.source ||
          request.turn.generation !== request.sourceGeneration) return undefined;
      const route = { ...request, ...parent };
      if (parent && !auth.current(route)) return undefined;
      const writers = this.turns.writers(request.turn, auth, (proof, person) => auth.fleetAdmin(request.source, person, proof));
      if (!writers?.length) return undefined;
      const people = writers.filter(writer => !writer.admin).map(writer => writer.person);
      if (!people.length) return deliver([]);
      const entry = this.read(route), now = this.now();
      const eligible = entry.terms.filter(t => live(t, now) && t.verbs.includes(request.verb)
        && auth.managesTarget(request.target, t.createdBy));
      const everyone = eligible.find(t => t.audience.kind === "everyone");
      const used = new Set<string>();
      for (const person of people) {
        const match = everyone ?? eligible.find(t => t.audience.kind === "people" &&
          t.audience.people.some(p => contactPersonKey(p) === contactPersonKey(person)));
        if (!match) return undefined;
        used.add(match.id);
      }
      if (entry.terms.some(t => used.has(t.id) && t.remainingUses !== null)) {
        this.save(entry, entry.terms.map(t => used.has(t.id) && t.remainingUses !== null
          ? { ...t, remainingUses: t.remainingUses - 1 } : t), "use");
      }
      return deliver([...used]);
    })();
  }
}
