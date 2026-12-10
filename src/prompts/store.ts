import Database from "better-sqlite3";
import {
  checkedPromptOutcome,
  durablePromptSchema,
  promptClaimSchema,
  type DurablePrompt,
  type DurablePromptKind,
  type PromptActor,
  type PromptClaim,
  type PromptOutcome,
  type SafePromptFields,
} from "./durable-spec.js";

type CreatePrompt = Pick<DurablePrompt, "id" | "kind" | "deadline" | "place" | "owner"> & {
  display: SafePromptFields;
};

type ClaimResult =
  | { ok: true; claim: PromptClaim }
  | { ok: false; reason: "missing" | "ended" | "expired" | "busy" | "wrong-action" };

interface AttemptRow {
  claim: string;
  outcome: string | null;
}

/** The store has no write API for a prompt body, an action's input or arbitrary outcome text. */
export class PromptStore {
  private readonly db: Database.Database;

  constructor(path: string, private readonly kinds: ReadonlyMap<string, DurablePromptKind>) {
    this.db = new Database(path);
    try {
      this.db.pragma("busy_timeout = 5000");
      this.db.pragma("journal_mode = WAL");
      this.db.pragma("synchronous = FULL");
      this.db.pragma("foreign_keys = ON");
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS prompts (
          id TEXT PRIMARY KEY,
          row TEXT NOT NULL,
          ended_at INTEGER,
          settled_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS prompts_settlement ON prompts(settled_at, ended_at);
        CREATE TABLE IF NOT EXISTS prompt_attempts (
          prompt_id TEXT NOT NULL REFERENCES prompts(id) ON DELETE CASCADE,
          attempt INTEGER NOT NULL,
          claim TEXT NOT NULL,
          outcome TEXT,
          PRIMARY KEY (prompt_id, attempt)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS prompt_one_unsettled_attempt
          ON prompt_attempts(prompt_id) WHERE outcome IS NULL;
      `);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  create(input: CreatePrompt): DurablePrompt {
    const declaration = this.requireKind(input.kind);
    if (input.owner.service !== declaration.ownerService) throw new Error("Wrong prompt owner");
    const fields = declaration.displayFields.parse(input.display);
    const row = durablePromptSchema.parse({
      id: input.id,
      kind: input.kind,
      state: "open",
      deadline: input.deadline,
      place: input.place,
      press: declaration.press,
      view: declaration.view,
      title: declaration.title(fields),
      summary: declaration.summary?.(fields),
      owner: input.owner,
    });
    this.db.prepare("INSERT INTO prompts (id, row) VALUES (?, ?)").run(row.id, JSON.stringify(row));
    return row;
  }

  get(id: string): DurablePrompt | null {
    const stored = this.db.prepare("SELECT row FROM prompts WHERE id = ?").get(id) as { row: string } | undefined;
    return stored ? durablePromptSchema.parse(JSON.parse(stored.row)) : null;
  }

  latestClaim(id: string): { claim: PromptClaim; unsettled: boolean } | null {
    const latest = this.latestAttempt(id);
    return latest ? { claim: promptClaimSchema.parse(JSON.parse(latest.claim)), unsettled: latest.outcome === null } : null;
  }

  /** Called only after the view rule, platform message and press rule were checked by the caller. */
  claim(id: string, action: string, actor: PromptActor, now: number): ClaimResult {
    return this.db.transaction((): ClaimResult => {
      const row = this.get(id);
      if (!row) return { ok: false, reason: "missing" };
      if (row.state !== "open") return { ok: false, reason: "ended" };
      if (!this.requireKind(row.kind).actions.has(action)) return { ok: false, reason: "wrong-action" };
      const latest = this.latestClaim(id);
      if (latest?.unsettled) return { ok: false, reason: "busy" };
      if (row.deadline <= now) return { ok: false, reason: "expired" };
      const attempt = (latest?.claim.attempt ?? 0) + 1;
      const claim = promptClaimSchema.parse({ actor, action, attempt, executionKey: `${row.id}:${attempt}`, time: now });
      this.db.prepare("INSERT INTO prompt_attempts (prompt_id, attempt, claim) VALUES (?, ?, ?)")
        .run(id, attempt, JSON.stringify(claim));
      return { ok: true, claim };
    }).immediate();
  }

  record(id: string, executionKey: string, outcome: PromptOutcome): boolean {
    return this.db.transaction(() => {
      const row = this.get(id);
      const latest = this.latestClaim(id);
      if (!row || row.state !== "open" || !latest?.unsettled || latest.claim.executionKey !== executionKey) return false;
      const checked = checkedPromptOutcome(this.requireKind(row.kind), outcome);
      this.db.prepare("UPDATE prompt_attempts SET outcome = ? WHERE prompt_id = ? AND attempt = ?")
        .run(JSON.stringify(checked), id, latest.claim.attempt);
      if (checked.state !== "open") this.writeEnded({ ...row, state: checked.state }, checked.time);
      return true;
    }).immediate();
  }

  /** The framework can end an idle prompt but cannot overwrite a claim already running. */
  endOpen(id: string, state: "expired" | "ended-restart", time: number): boolean {
    return this.db.transaction(() => {
      const row = this.get(id);
      if (!row || row.state !== "open" || this.latestClaim(id)?.unsettled) return false;
      if (state === "expired" && time < row.deadline) return false;
      this.writeEnded({ ...row, state }, time);
      return true;
    }).immediate();
  }

  openRows(): DurablePrompt[] {
    const rows = this.db.prepare("SELECT row FROM prompts WHERE ended_at IS NULL ORDER BY id").pluck().all() as string[];
    return rows.map(row => durablePromptSchema.parse(JSON.parse(row)));
  }

  unsettledClaims(): { row: DurablePrompt; claim: PromptClaim }[] {
    const rows = this.db.prepare(`
      SELECT prompts.row, prompt_attempts.claim
      FROM prompt_attempts JOIN prompts ON prompts.id = prompt_attempts.prompt_id
      WHERE prompt_attempts.outcome IS NULL ORDER BY prompts.id
    `).all() as { row: string; claim: string }[];
    return rows.map(row => ({
      row: durablePromptSchema.parse(JSON.parse(row.row)),
      claim: promptClaimSchema.parse(JSON.parse(row.claim)),
    }));
  }

  pendingSettlements(): { row: DurablePrompt; time: number; claim: PromptClaim | null; outcome: PromptOutcome | null }[] {
    const rows = this.db.prepare(
      "SELECT row, ended_at FROM prompts WHERE ended_at IS NOT NULL AND settled_at IS NULL ORDER BY id",
    ).all() as { row: string; ended_at: number }[];
    return rows.map(({ row, ended_at }) => {
      const prompt = durablePromptSchema.parse(JSON.parse(row));
      const latest = this.latestAttempt(prompt.id);
      return {
        row: prompt,
        time: ended_at,
        claim: latest ? promptClaimSchema.parse(JSON.parse(latest.claim)) : null,
        outcome: latest?.outcome ? checkedPromptOutcome(this.requireKind(prompt.kind), JSON.parse(latest.outcome)) : null,
      };
    });
  }

  markSettled(id: string, time: number): void {
    this.db.prepare("UPDATE prompts SET settled_at = ? WHERE id = ? AND ended_at IS NOT NULL AND settled_at IS NULL")
      .run(time, id);
  }

  pruneEnded(before: number): void {
    this.db.prepare("DELETE FROM prompts WHERE ended_at < ?").run(before);
  }

  private requireKind(kind: string): DurablePromptKind {
    const declaration = this.kinds.get(kind);
    if (!declaration) throw new Error("Undeclared prompt kind");
    return declaration;
  }

  private latestAttempt(id: string): AttemptRow | undefined {
    return this.db.prepare("SELECT claim, outcome FROM prompt_attempts WHERE prompt_id = ? ORDER BY attempt DESC LIMIT 1")
      .get(id) as AttemptRow | undefined;
  }

  private writeEnded(row: DurablePrompt, time: number): void {
    this.db.prepare("UPDATE prompts SET row = ?, ended_at = ? WHERE id = ?").run(JSON.stringify(row), time, row.id);
  }
}
