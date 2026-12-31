import type Database from "better-sqlite3";
import { receiptAuthority, type HumanAuthority } from "./authority/web-authority.js";
import { getHumanReceipt, type HumanOrigin, type HumanReceiptRow } from "./human-delivery-receipts.js";
import { contactPersonKey } from "./contact-auth-store.js";
import type { ContactPerson } from "./contact-auth-types.js";

/** A child topic has its own instance and generation even when it shares a room policy. */
export interface RoomLaunch {
  instance: string;
  generation: string;
  launch: string;
}
export interface RoomFence extends RoomLaunch {
  turn: number;
  revision: number;
}
interface State {
  turn: number;
  revision: number;
  launch: string;
  worked: number;
  uncertain: number;
}
export interface RoomEvidence {
  /** Resolve from stored transport evidence, including the recorded authority, never message text. */
  author(row: HumanReceiptRow): ContactPerson | undefined;
  /** Check the transcript record for this exact handoff, on the same connection. */
  consumed(row: HumanReceiptRow): boolean;
}

/** Validate before calling an author resolver, which may itself parse the stored origin. */
function storedOrigin(row: HumanReceiptRow): HumanOrigin | undefined {
  let origin: HumanOrigin;
  try { origin = JSON.parse(row.origin_json); } catch { return; }
  if (!origin || typeof origin !== "object") return;
  if (origin.platform === "web") {
    return origin.adapter_id === null && origin.user_id === null && origin.ingress === "web" ? origin : undefined;
  }
  if ((origin.platform === "discord" || origin.platform === "telegram") &&
      (origin.ingress === "message" || origin.ingress === "action") &&
      typeof origin.user_id === "string" && origin.user_id && typeof origin.adapter_id === "string" && origin.adapter_id)
    return origin;
}

/** Only the trusted delivery writer and the backend's confirmed work/idle observer may advance this ledger.
 * Intake alone never adds a speaker. A tool call carries its original fence all the way to admission. */
export class RoomContactTurns {
  constructor(private readonly db: Database.Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS room_contact_turns_v1 (
        instance TEXT NOT NULL, generation TEXT NOT NULL, launch TEXT NOT NULL,
        turn INTEGER NOT NULL, revision INTEGER NOT NULL, worked INTEGER NOT NULL, uncertain INTEGER NOT NULL,
        PRIMARY KEY(instance,generation)
      );
      CREATE TABLE IF NOT EXISTS room_contact_inputs_v1 (
        receipt TEXT PRIMARY KEY, instance TEXT NOT NULL, generation TEXT NOT NULL, turn INTEGER NOT NULL, owner TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS room_contact_by_turn_v1 ON room_contact_inputs_v1(instance,generation,turn);
    `);
  }

  /** Pass the previous launch for a replacement. Delayed startup messages cannot reclaim the writer. */
  open(key: RoomLaunch, previous?: string): RoomFence {
    return this.db.transaction(() => {
      if (!key.instance || !key.generation || !key.launch) throw Error("invalid-launch");
      const state = this.state(key);
      if (!state) {
        if (previous !== undefined) throw Error("stale-launch");
        this.db.prepare("INSERT INTO room_contact_turns_v1 VALUES (?,?,?,1,1,0,0)").run(key.instance, key.generation, key.launch);
      } else if (state.launch !== key.launch) {
        if (previous !== state.launch) throw Error("stale-launch");
        this.db.prepare(`UPDATE room_contact_turns_v1 SET launch=?, revision=revision+1, worked=0, uncertain=1
          WHERE instance=? AND generation=?`).run(key.launch, key.instance, key.generation);
      }
      return this.fence(key);
    })();
  }

  private state(key: RoomLaunch): State | undefined {
    return this.db.prepare("SELECT * FROM room_contact_turns_v1 WHERE instance=? AND generation=?")
      .get(key.instance, key.generation) as State | undefined;
  }

  fence(key: RoomLaunch): RoomFence {
    const state = this.state(key);
    if (!state || key.launch !== state.launch) throw Error("stale-launch");
    return { instance: key.instance, generation: key.generation, launch: key.launch, turn: state.turn, revision: state.revision };
  }

  /** Before the write. A non-human or unbound input poisons this turn, even if it follows a known admin. */
  submit(key: RoomLaunch, receipt?: string): RoomFence {
    return this.db.transaction(() => {
      const current = this.fence(key);
      const row = receipt && getHumanReceipt(this.db, receipt);
      const valid = row && row.target_instance === key.instance && row.owner_key && row.state === "queued"
        && this.db.prepare("INSERT OR IGNORE INTO room_contact_inputs_v1 VALUES (?,?,?,?,?)")
          .run(row.receipt_id, key.instance, key.generation, current.turn, row.owner_key).changes === 1;
      this.db.prepare(`UPDATE room_contact_turns_v1 SET revision=revision+1, worked=0, uncertain=max(uncertain,?)
        WHERE instance=? AND generation=?`).run(valid ? 0 : 1, key.instance, key.generation);
      return this.fence(key);
    })();
  }

  /** Only after the CLI has restored and visibly cleared this exact draft. */
  dropped(key: RoomFence, receipt: string): void {
    this.db.transaction(() => {
      if (!this.matches(key)) return;
      if (this.db.prepare("DELETE FROM room_contact_inputs_v1 WHERE instance=? AND generation=? AND turn=? AND receipt=?")
        .run(key.instance, key.generation, key.turn, receipt).changes)
        this.db.prepare("UPDATE room_contact_turns_v1 SET revision=revision+1, uncertain=1 WHERE instance=? AND generation=?")
          .run(key.instance, key.generation);
    })();
  }

  private matches(key: RoomFence): State | undefined {
    const state = this.state(key);
    return state && state.launch === key.launch && state.turn === key.turn && state.revision === key.revision ? state : undefined;
  }

  worked(key: RoomFence): boolean {
    return !!this.db.prepare(`UPDATE room_contact_turns_v1 SET worked=1
      WHERE instance=? AND generation=? AND launch=? AND turn=? AND revision=?`)
      .run(key.instance, key.generation, key.launch, key.turn, key.revision).changes;
  }

  private inputs(key: RoomFence) {
    return this.db.prepare("SELECT receipt,owner FROM room_contact_inputs_v1 WHERE instance=? AND generation=? AND turn=? ORDER BY rowid")
      .all(key.instance, key.generation, key.turn) as { receipt: string; owner: string }[];
  }

  private readInputs(key: RoomFence, evidence: RoomEvidence, emptyAfterWork?: () => boolean, waiting?: Set<string>): HumanReceiptRow[] | null {
    const result: HumanReceiptRow[] = [];
    let empty: boolean | undefined;
    for (const { receipt, owner } of this.inputs(key)) {
      const row = getHumanReceipt(this.db, receipt);
      if (!row || row.owner_key !== owner || row.target_instance !== key.instance) return null;
      // No writer can be inferred from a missing acknowledgement. Only the close path
      // supplies this fresh empty-composer check, after work and a stable idle edge.
      if (row.state === "uncertain" || row.state === "queued") {
        if (!(empty ??= emptyAfterWork?.() === true)) return null;
        continue;
      }
      if (row.state !== "delivered" ||
          !row.proof_tag || !row.proof_mode || row.proof_mode === "raw_paste") return null;
      if (row.proof_mode === "native_queue_handoff" && !evidence.consumed(row)) {
        if (!waiting) return null;
        waiting.add(receipt);
      }
      result.push(row);
    }
    return result;
  }

  people(key: RoomFence, evidence: RoomEvidence): ContactPerson[] | null {
    return this.writers(key, evidence)?.map(writer => writer.person) ?? null;
  }

  /** Keep the exemption separate from the serializable contact identity. Every input by that
   * account must prove the same privilege. A later admin message cannot upgrade earlier input. A forward with nothing typed
   * (M-5992) neither gives the privilege nor takes it away: its comment is a message of its own, and that one counts. */
  writers(key: RoomFence, evidence: RoomEvidence, currentAdmin?: (authority: HumanAuthority, person: ContactPerson) => boolean) {
    return this.readWriters(key, evidence, currentAdmin);
  }

  /** Only expose receipt IDs, never speculative writers, while consumption is outstanding. */
  awaitingConsumption(key: RoomFence, evidence: RoomEvidence): Set<string> | undefined {
    const waiting = new Set<string>();
    if (this.readWriters(key, evidence, undefined, waiting)?.length && waiting.size) return waiting;
  }

  private readWriters(key: RoomFence, evidence: RoomEvidence,
    currentAdmin?: (authority: HumanAuthority, person: ContactPerson) => boolean, waiting?: Set<string>) {
    return this.db.transaction(() => {
      const state = this.matches(key);
      if (!state || state.uncertain) return null;
      const rows = this.readInputs(key, evidence, undefined, waiting);
      if (!rows?.length) return null;
      const people = new Map<string, { person: ContactPerson; admin: boolean; receivedAt?: string }>(), typed = new Set<string>();
      for (const row of rows) {
        const origin = storedOrigin(row);
        if (!origin) return null;
        let person: ContactPerson | undefined;
        try { person = evidence.author(row); } catch { return null; }
        if (!person?.userId || typeof person.label !== "string") return null;
        const id = contactPersonKey(person);
        if (origin.platform !== "web" && (origin.platform !== person.platform ||
            origin.user_id !== person.userId || origin.adapter_id !== person.adapterId)) return null;
        const proof = receiptAuthority(origin, row.authority_json);
        const said = origin.forward !== "bare", before = typed.has(id) ? people.get(id)!.admin : undefined;
        const admin = !said ? before === true : before !== false && proof.tier === "admin"
          && (origin.platform === "web" ? proof.kind === "web-verified"
            : proof.kind === "platform" && origin.platform === person.platform)
          && proof.actor !== null && proof.actor.user_id === person.userId && proof.actor.adapter_id === person.adapterId
          && currentAdmin?.(proof, person) === true;
        const first = people.get(id)?.receivedAt;
        const receivedAt = Number.isFinite(Date.parse(row.created_at)) && (!first || Date.parse(row.created_at) < Date.parse(first))
          ? row.created_at : first;
        if (said) typed.add(id);
        people.set(id, { person, admin, receivedAt });
      }
      return [...people.values()];
    })();
  }

  /** Only call on a stable idle after work, with no dialog, pending write, handoff or tool. */
  confirmedIdle(key: RoomFence, evidence: RoomEvidence, emptyAfterWork?: () => boolean): boolean {
    return this.db.transaction(() => {
      if (!this.matches(key)?.worked || !this.readInputs(key, evidence, emptyAfterWork)) return false;
      return !!this.db.prepare(`UPDATE room_contact_turns_v1 SET turn=turn+1, revision=revision+1, worked=0, uncertain=0
        WHERE instance=? AND generation=? AND launch=? AND turn=? AND revision=?`)
        .run(key.instance, key.generation, key.launch, key.turn, key.revision).changes;
    })();
  }
}
