import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { z } from "zod";
import { REPLY_BUTTON_TTL_MS } from "../reply-button-format.js";
import { pollCounts, type PollBallot } from "../reply-polls.js";
import type { HubAnswerButtons } from "./types.js";
import { HubProtocolError, uuid, validated } from "./validation.js";

export interface HubButtonSetRow {
  id: string;
  state: "open" | "chosen" | "closed" | "expired";
  revision: number;
  expires_at: number;
  closed_at: number | null;
  chosen_index: number | null;
}

export interface HubButtonSetView {
  id: string;
  labels: string[];
  state: HubButtonSetRow["state"];
  chosen?: number;
  by?: string;
  poll?: {
    deadline: number; answered: number; multi: boolean; reveal: "close" | "live"; rev: number;
    counts?: number[]; voters?: string[][];
  };
}

/** Browser-only outcome codes. These are never sent to the member as Hub protocol errors. */
export class HubButtonRefusal extends Error {
  readonly status: number;
  constructor(readonly code: "already-answered" | "not-asker" | "expired", expiryStatus: 409 | 410 = 410) {
    super(code);
    this.status = code === "not-asker" ? 403 : code === "expired" ? expiryStatus : 409;
  }
}

const clickSchema = z.strictObject({
  setId: z.string().regex(/^[a-f0-9]{32}$/),
  index: z.number().int().min(0).max(9).optional(),
  options: z.array(z.number().int().min(0).max(9)).max(10).optional(),
  idempotencyKey: uuid,
});

export function parseHubButtonPress(input: unknown) {
  return validated(clickSchema, input);
}

/**
 * The button lifecycle shared by both Hub surfaces. The existing tables and each caller's transaction, visibility
 * proof, vote storage and delivery effects stay in place, so an upgrade can open old sets and replay old receipts.
 */
export class HubAnswerButtonSet<Row extends HubButtonSetRow> {
  private readonly table: "hub_answer_buttons" | "hub_room_buttons";
  constructor(private readonly surface: "direct" | "room", private readonly now: () => number) {
    this.table = surface === "direct" ? "hub_answer_buttons" : "hub_room_buttons";
  }

  deadlineAt(buttons: HubAnswerButtons, openedAt: number): number {
    return openedAt + (buttons.poll ? buttons.poll.seconds * 1000 : REPLY_BUTTON_TTL_MS);
  }
  due(db: Database.Database, limit = 32): Row[] {
    return db.prepare(`SELECT * FROM ${this.table} WHERE state='open' AND expires_at<=? ORDER BY expires_at,id LIMIT ?`).all(this.now(), limit) as Row[];
  }
  nextDeadline(db: Database.Database): number | null {
    return (db.prepare(`SELECT MIN(expires_at) AS deadline FROM ${this.table} WHERE state='open'`).get() as { deadline: number | null }).deadline;
  }

  selection(buttons: HubAnswerButtons, body: ReturnType<typeof parseHubButtonPress>): { picked: number[]; digest: string } {
    const { index, options } = body;
    let picked: number[];
    if (buttons.poll) {
      if (index !== undefined || !options || options.some(i => i >= buttons.labels.length)
        || new Set(options).size !== options.length || !buttons.poll.multi && options.length !== 1) throw new HubProtocolError("invalid");
      picked = [...options].sort((a, b) => a - b);
    } else {
      if (options !== undefined || index === undefined || index >= buttons.labels.length) throw new HubProtocolError("invalid");
      picked = [index];
    }
    // Existing idempotency receipts use this exact digest.
    const digest = createHash("sha256").update(JSON.stringify([body.setId, !!buttons.poll, picked])).digest("hex");
    return { picked, digest };
  }

  assertOpen(row: Row): void {
    if (row.state === "chosen" || row.state === "closed" && row.closed_at !== null && row.closed_at < row.expires_at) {
      throw new HubButtonRefusal("already-answered");
    }
    if (row.state !== "open" || this.now() >= row.expires_at) throw new HubButtonRefusal("expired", this.surface === "room" ? 409 : 410);
  }

  choose(db: Database.Database, row: Row, index: number, at: number, memberId?: string): void {
    const chosenMember = this.surface === "room" ? ",chosen_member=@memberId" : "";
    db.prepare(`UPDATE ${this.table} SET state='chosen',chosen_index=@index,closed_at=@at,revision=revision+1${chosenMember} WHERE id=@id AND state='open'`)
      .run({ index, at, id: row.id, memberId: memberId ?? null });
  }

  voted(db: Database.Database, row: Row, ballotRef?: string): void {
    const ballot = this.surface === "direct" ? ",ballot_ref=@ballotRef" : "";
    db.prepare(`UPDATE ${this.table} SET revision=revision+1${ballot} WHERE id=@id`)
      .run({ id: row.id, ballotRef: ballotRef ?? null });
  }

  close(db: Database.Database, row: Row, at: number, state: "closed" | "expired", result: "owed" | "none" | "cancelled" = "none"): boolean {
    const resultColumn = this.surface === "direct" ? ",result_state=@result" : "";
    return db.prepare(`UPDATE ${this.table} SET state=@state,closed_at=@at,revision=revision+1${resultColumn} WHERE id=@id AND state='open'`)
      .run({ id: row.id, at, state, result }).changes > 0;
  }

  project(row: Row, buttons: HubAnswerButtons, readBallots: () => PollBallot[], chosenBy: () => string, voterName = (v: string, stored: string) => stored): HubButtonSetView {
    const base = { id: buttons.id, labels: [...buttons.labels] };
    const expired = row.state === "open" && this.now() >= row.expires_at;
    if (!buttons.poll) {
      return { ...base, state: expired ? "expired" : row.state,
        ...(row.chosen_index !== null ? { chosen: row.chosen_index, by: chosenBy() } : {}) };
    }
    const closed = row.state !== "open" || this.surface === "room" && expired, ballots = readBallots();
    return { ...base, state: closed ? "closed" : "open", poll: {
      deadline: row.expires_at, answered: ballots.length, multi: buttons.poll.multi, reveal: buttons.poll.reveal, rev: row.revision,
      ...(closed || buttons.poll.reveal === "live" ? { counts: pollCounts(buttons.labels.length, ballots) } : {}),
      ...(closed && buttons.poll.showVoters ? { voters: buttons.labels.map((_, i) => ballots.filter(v => v.options.includes(i)).map(v => voterName(v.voter, v.name))) } : {}),
    } };
  }
}
