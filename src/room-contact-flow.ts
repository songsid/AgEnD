import type { ContactAuthHost } from "./contact-auth-service.js";
import type Database from "better-sqlite3";
import type { ContactAuthStore, ContactRequest } from "./contact-auth-store.js";
import type { ContactPerson, ContactTicket, ContactTicketDecision } from "./contact-auth-types.js";
import { RoomContactRules, type RoomAdmissionAuthority, type RoomRoute } from "./room-contact-rules.js";
import { RoomContactTurns, type RoomFence, type RoomLaunch } from "./room-contact-turns.js";

export interface RoomContactContext {
  flow: RoomContactFlow;
  policyRoom?: { source: string; sourceGeneration: string };
  authority: RoomAdmissionAuthority;
  generation(name: string): string | undefined;
}

/** Keep migration, ticket snapshot, any quota debit and outbox admission on one connection. */
export class RoomContactFlow {
  // Ephemeral by design. After eviction or restart only a manual decision can release the ticket.
  private readonly waiting = new Map<string, { turn: RoomFence; receipts: Set<string>; revision: number; hash: string }>();
  readonly turns: RoomContactTurns;
  readonly rules: RoomContactRules;
  constructor(private readonly db: Database.Database, private readonly store: ContactAuthStore, now = Date.now) {
    this.turns = new RoomContactTurns(db);
    this.rules = new RoomContactRules(db, now);
    db.exec("CREATE TABLE IF NOT EXISTS room_contact_consumed_v1 (receipt TEXT PRIMARY KEY)");
  }

  /** Only the live manager may attach the current launch. */
  attach(key: RoomLaunch): RoomFence {
    const prior = this.db.prepare("SELECT launch FROM room_contact_turns_v1 WHERE instance=? AND generation=?")
      .get(key.instance, key.generation) as { launch: string } | undefined;
    return this.turns.open(key, prior?.launch);
  }

  consumed(receipt: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM room_contact_consumed_v1 WHERE receipt=?").get(receipt);
  }

  private approvalActor(route: RoomRoute, ids: string[], first: ContactPerson): ContactPerson {
    if (!ids.length) return first; // All writers were verified administrators.
    const actor = this.rules.read(route).terms.find(term => term.id === ids[0])?.createdBy;
    if (!actor) throw Error("invalid-grant");
    return actor;
  }

  recordConsumption(key: RoomLaunch, receipt: string, context: RoomContactContext, host: ContactAuthHost): void {
    const fence = this.turns.fence(key);
    const inserted = this.db.prepare(`INSERT OR IGNORE INTO room_contact_consumed_v1
      SELECT receipt FROM room_contact_inputs_v1 WHERE instance=? AND generation=? AND turn=? AND receipt=?`)
      .run(key.instance, key.generation, fence.turn, receipt);
    if (!inserted.changes) return;
    for (const [id, pending] of this.waiting) {
      if (!pending.receipts.delete(receipt) || pending.receipts.size) continue;
      this.waiting.delete(id);
      const { turn, revision, hash } = pending;
      if (turn.instance !== key.instance || turn.generation !== key.generation || turn.launch !== key.launch) continue;
      try {
        const approved = this.db.transaction(() => {
          const snapshot = this.store.requestSnapshot(id);
          if (!snapshot || snapshot.imageSha256 !== hash || this.store.retired(id)) return;
          const { ticket } = snapshot;
          if (ticket.state !== "pending" || ticket.revision !== revision || ticket.room?.participants !== null) return;
          const parent = ticket.room.policyRoom;
          if (parent?.source !== context.policyRoom?.source ||
              parent?.sourceGeneration !== context.policyRoom?.sourceGeneration) return;
          const auth = context.authority;
          const writers = this.turns.writers(turn, auth);
          if (!writers?.length) return;
          return this.rules.admit({ ...ticket, turn }, auth, ids => {
            const actor = this.approvalActor({ ...ticket, ...parent }, ids, writers[0].person);
            return this.store.decide(id, { decision: "approve-once", revision }, actor, {
              canDecide: () => true, current: route => auth.current(route), automaticRoomTerms: ids,
              automaticRoomParticipants: writers.map(({ person, receivedAt }) => ({ person, receivedAt })),
              admit: (req, ticketId, room) => host.admit(req, ticketId, room),
            }, true);
          }, parent);
        })();
        if (approved) host.changed(approved.source, id);
      } catch {
        // Isolate failures per ticket. Admission and quota roll back together, never retry the send.
      }
    }
  }

  submit(request: ContactRequest, turn: RoomFence | undefined, context: RoomContactContext,
    admit: (request: ContactRequest, id: string, room?: ContactTicket["room"]) => string): ContactTicket {
    return this.db.transaction(() => {
      // Even an old reader must not see the retained administrator or match a partial list.
      const safe = { ...request, origin: { kind: "unknown" as const, people: [], receiptIds: [], chain: [request.source] } };
      if (this.store.operationTicket(request.source, request.operationId, request.target, request.verb))
        return this.store.hold(safe); // validates payload and never re-evaluates a retry
      this.rules.migrate(request.source, request.sourceGeneration, context.generation);
      const auth = context.authority;
      const route = { ...request, ...context.policyRoom };
      if (context.policyRoom) this.rules.migrate(route.source, route.sourceGeneration, context.generation);
      const bound = turn && turn.instance === request.source && turn.generation === request.sourceGeneration ? turn : undefined;
      const writers = bound && this.turns.writers(bound, auth);
      const room = { policyRoom: context.policyRoom, participants: writers?.map(({ person, receivedAt }) => ({ person, receivedAt })) ?? null,
        ruleRevision: this.rules.read(route).revision };
      if (!bound || !writers?.length) {
        const ticket = this.store.hold(safe, room);
        const receipts = bound && this.turns.awaitingConsumption(bound, auth);
        if (bound && receipts) {
          const hash = this.store.requestSnapshot(ticket.id)?.imageSha256;
          if (hash) {
            if (this.waiting.size >= 512) this.waiting.delete(this.waiting.keys().next().value!);
            this.waiting.set(ticket.id, { turn: { ...bound }, receipts, revision: ticket.revision, hash });
          }
        }
        return ticket;
      }
      return this.rules.admit({ ...request, turn: bound }, auth, ids => {
        const actor = this.approvalActor(route, ids, writers[0].person);
        return this.store.approveCoveredRoom(safe, room, actor, {
          canDecide: () => true, current: route => auth.current(route), admit, automaticRoomTerms: ids,
        });
      }, context.policyRoom) ?? this.store.hold(safe, room);
    })();
  }

  allow(ticket: ContactTicket, choice: NonNullable<ContactTicketDecision["roomGrant"]>, actor: ContactPerson,
    auth: RoomAdmissionAuthority): string {
    if (!ticket.room?.participants?.length) throw Error("invalid-grant-origin");
    const updated = this.rules.allow({ ...ticket, ...ticket.room.policyRoom, people: ticket.room.participants.map(p => p.person) },
      choice.ruleRevision, choice.audience, actor, auth);
    return updated.terms[updated.terms.length - 1].id;
  }
}
