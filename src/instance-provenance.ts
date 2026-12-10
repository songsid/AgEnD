/**
 * M-4372: which agent created which. Kept out of fleet.yaml, so Settings and an agent's config tools can't reach it.
 * Only the Fleet writes it.
 *
 * Each agent that is someone's creator, or was created by an agent, has a record with its own random nonce. A child
 * records its creator's name and the creator's nonce at creation. An agent is a child's creator only while its own
 * nonce is the one the child recorded. Authority is bound to nonces, never to names: a later agent given a removed or
 * replaced agent's name has no record, or a fresh nonce, so nothing the old one made or was made by carries over.
 *
 * Fails closed (#5104 review):
 * - A name a fleet.yaml save adds loses any record it may have, in memory or in the file, durably BEFORE the save is
 *   written (`beforeSave`, the #3147 pattern); if the file can't be written, the save is refused. `replace_instance`
 *   drops the name's record the same way before its save (`drop`). So no restart, however the writes failed, gives a
 *   new agent an old record. A save adding no name that may have one never fails here, however broken the file. A
 *   removed name's drop is best effort; the names whose drop isn't written yet are kept (`undurable`) until it is.
 * - A create pins its caller's nonce at admission (`pin`), and records the child at its commit only while that nonce
 *   is still the caller's (`recordChild`): a caller replaced or re-created meanwhile is credited with nothing.
 * - A creator delete carries a grant (`grant`) that the removal asks again before every destructive step.
 * - Every other change (the reconcile at startup, a reload's hand edits, a rollback's restore) is best effort, memory
 *   first: memory is never less restrictive than the file, and a failed write is retried at the next change.
 * An unreadable file reads as empty: nobody is anyone's creator. Records hold the three fields below: no labels, no
 * person data.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { atomicWriteFileSync } from "./atomic-write.js";

export const INSTANCE_PROVENANCE_FILE = "instance-provenance.json";

export interface ProvenanceRecord {
  /** This agent's own nonce: what its children record as `creator_nonce`. */
  nonce: string;
  /** The agent that created it, when an agent did. */
  created_by?: string;
  /** That creator's nonce at the time. */
  creator_nonce?: string;
}

type Records = Map<string, ProvenanceRecord>;
interface Logger { warn(obj: unknown, msg: string): void }

const NONCE = /^[0-9a-f]{32}$/;
const newNonce = (): string => randomBytes(16).toString("hex");

/** One record as read from the file, or null when it isn't one. */
function readRecord(value: unknown): ProvenanceRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { nonce, created_by, creator_nonce } = value as Record<string, unknown>;
  if (typeof nonce !== "string" || !NONCE.test(nonce)) return null;
  const record: ProvenanceRecord = { nonce };
  if (typeof created_by === "string" && created_by && typeof creator_nonce === "string" && NONCE.test(creator_nonce)) {
    record.created_by = created_by;
    record.creator_nonce = creator_nonce;
  }
  return record;
}

export class InstanceProvenance {
  private records: Records | null = null;
  /** The last write failed: the file may still hold what memory has dropped. Any later change writes it again. */
  private readonly undurable = new Set<string>();
  /** The file exists but couldn't be read: any name may have a record in it. */
  private unreadable = false;

  constructor(private readonly path: string, private readonly logger?: Logger, private readonly write = atomicWriteFileSync) {}

  /** The in-memory copy, read from the file once. An unreadable file reads as empty: nobody is anyone's creator. */
  private load(): Records {
    if (this.records) return this.records;
    const records: Records = new Map();
    try {
      if (existsSync(this.path)) {
        const parsed = JSON.parse(readFileSync(this.path, "utf8")) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
            const record = readRecord(value);
            if (record) records.set(name, record);
          }
        }
      }
    } catch (err) {
      this.unreadable = true;
      this.logger?.warn({ err, path: this.path }, "instance provenance unreadable; no agent counts as another's creator");
    }
    this.records = records;
    return records;
  }

  /** Whether the file now holds what memory does. */
  private save(): boolean {
    const out = Object.create(null) as Record<string, ProvenanceRecord>;   // agent names are keys: no prototype
    for (const [name, record] of [...this.load()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) out[name] = record;
    try { this.write(this.path, JSON.stringify(out, null, 2) + "\n", { mode: 0o600 }); this.undurable.clear(); this.unreadable = false; return true; }
    catch (err) { this.logger?.warn({ err, path: this.path }, "instance provenance not saved"); return false; }
  }

  /** Drops `names` from memory. A name dropped there may still be in the file until a write succeeds (#5104 review A). */
  private dropInMemory(names: Iterable<string>): boolean {
    const records = this.load();
    let changed = false;
    for (const name of names) if (records.delete(name)) { changed = true; this.undurable.add(name); }
    return changed;
  }

  /** Whether the file may hold a record for `name`: memory has one, a drop of it isn't written yet, or the file is unreadable. */
  private mayHold(name: string): boolean {
    return this.load().has(name) || this.undurable.has(name) || this.unreadable;
  }

  get(name: string): ProvenanceRecord | undefined {
    const record = this.load().get(name);
    return record ? { ...record } : undefined;
  }

  /**
   * At a create's admission: the calling agent's nonce, minted (and written) if it has none. Null when it can't be
   * written: the child then gets no creator.
   */
  pin(creator: string): string | null {
    const records = this.load(), existing = records.get(creator);
    if (existing) return existing.nonce;
    const nonce = newNonce();
    records.set(creator, { nonce });
    if (this.save()) return nonce;
    records.delete(creator);
    return null;
  }

  /**
   * At a create's commit, after the config save: `child` was created by `creator`, whose nonce at admission was
   * `creatorNonce`. Recorded only while that is still the creator's nonce (a creator replaced or re-created since has
   * another, or none). If the file can't be written, the child keeps no record: it has no creator (only itself or
   * General may delete it), and the create still stands. Whether the child was recorded.
   */
  recordChild(child: string, creator: string, creatorNonce: string): boolean {
    const records = this.load();
    if (child === creator || records.get(creator)?.nonce !== creatorNonce) {
      this.logger?.warn({ child, creator }, "instance provenance: the creator changed during the create; the child has no creator");
      return false;
    }
    const previous = records.get(child);
    records.set(child, { nonce: newNonce(), created_by: creator, creator_nonce: creatorNonce });
    if (this.save()) return true;
    if (previous) records.set(child, previous); else records.delete(child);
    return false;
  }

  /** Whether `caller` is the agent that created `target`: the target's recorded creator nonce is the caller's own. */
  isCreator(caller: string, target: string): boolean {
    if (caller === target) return false;
    const records = this.load(), child = records.get(target), parent = records.get(caller);
    return !!child?.creator_nonce && !!parent && child.created_by === caller && child.creator_nonce === parent.nonce;
  }

  /**
   * A creator delete's grant: asked again before every destructive step of the removal. It holds only while `caller`
   * is still `target`'s creator by the same two nonces it was granted on. Null when there is no grant to begin with.
   */
  grant(caller: string, target: string): (() => boolean) | null {
    if (!this.isCreator(caller, target)) return null;
    const callerNonce = this.load().get(caller)!.nonce, targetNonce = this.load().get(target)!.nonce;
    return () => this.isCreator(caller, target) && this.load().get(caller)?.nonce === callerNonce && this.load().get(target)?.nonce === targetNonce;
  }

  /**
   * Before a fleet.yaml save is written: every name it adds or removes (against the last committed config) loses its
   * record. For an added name that may have one, memory or file, the drop must be durable: if the file can't be
   * written, this throws and the save must not be written. A save adding no such name never fails here, however broken
   * the file (#5104 review B). A removed name's drop is best effort: a later re-add makes it durable first.
   */
  beforeSave(before: { instances?: Record<string, unknown> } | null | undefined, after: { instances?: Record<string, unknown> } | null | undefined): void {
    const { added, removed } = changedNames(before, after);
    if (added.some(name => this.mayHold(name))) this.dropDurably([...added, ...removed], "the change is not saved");
    else this.forget(...removed);
  }

  /** `replace_instance`, before its save: the replacement is a new agent. Throws when that can't be made durable. */
  drop(name: string): void {
    if (this.mayHold(name)) this.dropDurably([name], "the agent is not replaced");
  }

  /** Drops `names` and writes the file, or throws with memory as it was (the step it refuses changes nothing). */
  private dropDurably(names: string[], refusal: string): void {
    const records = this.load();
    const kept = names.flatMap(name => { const record = records.get(name); return record ? [[name, record] as const] : []; });
    const wasUndurable = new Set(names.filter(name => this.undurable.has(name)));
    this.dropInMemory(names);
    if (this.save()) return;
    for (const [name, record] of kept) records.set(name, record);
    for (const name of names) if (!wasUndurable.has(name)) this.undurable.delete(name);
    throw new Error(`instance provenance could not be updated durably; ${refusal}`);
  }

  /** Best effort: drops `names`' records (memory first; a failed write is retried at the next write). */
  forget(...names: string[]): void {
    if (this.dropInMemory(names) || this.undurable.size > 0) this.save();
  }

  /** A record dropped by a step that rolled back, put back as it was (only while the name has none since). */
  restore(name: string, record: ProvenanceRecord | undefined): void {
    if (!record) return;
    const records = this.load();
    if (records.has(name)) return;
    records.set(name, { ...record });
    this.undurable.delete(name);
    if (!this.save()) { records.delete(name); this.undurable.add(name); }
  }

  /** A reload (fleet.yaml edited by hand): every name added or taken out loses its record, best effort. */
  configChanged(before: { instances?: Record<string, unknown> } | null | undefined, after: { instances?: Record<string, unknown> } | null | undefined): void {
    const { added, removed } = changedNames(before, after);
    this.forget(...added, ...removed);
  }

  /** At startup and reload: a record whose name isn't in the config goes. */
  reconcile(config: { instances?: Record<string, unknown> } | null | undefined): void {
    const live = config?.instances ?? {};
    this.forget(...[...this.load().keys()].filter(name => !Object.hasOwn(live, name)));
  }
}

/** The names one config has and the other doesn't. */
function changedNames(before: { instances?: Record<string, unknown> } | null | undefined, after: { instances?: Record<string, unknown> } | null | undefined): { added: string[]; removed: string[] } {
  const was = new Set(Object.keys(before?.instances ?? {})), now = new Set(Object.keys(after?.instances ?? {}));
  return { added: [...now].filter(name => !was.has(name)), removed: [...was].filter(name => !now.has(name)) };
}
