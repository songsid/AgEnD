/**
 * M-4372: which agent created which. Kept out of fleet.yaml, so Settings and an agent's config tools can't reach it.
 * Only the Fleet writes it, at a create's commit.
 *
 * Each agent that is someone's creator, or was created by an agent, has a record with its own random nonce. A child
 * records its creator's name and the creator's nonce at creation. An agent is a child's creator only while its own
 * nonce is the one the child recorded. So a later agent given a removed creator's name gets a fresh nonce, and no
 * authority over what the old one made.
 *
 * Fails closed. The in-memory copy is the authority while the Fleet runs, and every change applies there first. The
 * file is written after it, atomically. A failed write is logged, never thrown, and the file is written again at the
 * next change, so a record memory has dropped doesn't come back at the next start. A record the file never got only
 * means an agent loses a creator (only itself or General may delete it), never gains one.
 *
 * A record goes whenever its name is added to the config or taken out of it (configChanged), at startup and reload
 * for any name not in the config (reconcile), and on replace_instance (forget). Records hold the three fields below:
 * no labels, no person data.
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
  private dirty = false;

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
      this.logger?.warn({ err, path: this.path }, "instance provenance unreadable; no agent counts as another's creator");
    }
    this.records = records;
    return records;
  }

  /** Whether the file now holds what memory does. */
  private save(): boolean {
    const out = Object.create(null) as Record<string, ProvenanceRecord>;   // agent names are keys: no prototype
    for (const [name, record] of [...this.load()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) out[name] = record;
    try { this.write(this.path, JSON.stringify(out, null, 2) + "\n", { mode: 0o600 }); this.dirty = false; return true; }
    catch (err) { this.dirty = true; this.logger?.warn({ err, path: this.path }, "instance provenance not saved"); return false; }
  }

  get(name: string): ProvenanceRecord | undefined {
    const record = this.load().get(name);
    return record ? { ...record } : undefined;
  }

  /**
   * At a create's commit, after the config save: `child` was created by `creator`, an agent of this fleet. The child
   * gets a fresh record. The creator gets one too if it has none yet. If the file can't be written, neither is kept:
   * the child then has no creator (only itself or General may delete it), and the create still stands.
   */
  recordChild(child: string, creator: string): void {
    const records = this.load();
    const minted = !records.has(creator);
    if (minted) records.set(creator, { nonce: newNonce() });
    records.set(child, { nonce: newNonce(), created_by: creator, creator_nonce: records.get(creator)!.nonce });
    if (this.save()) return;
    records.delete(child);
    if (minted) records.delete(creator);
  }

  /** Whether `caller` is the agent that created `target`: the target's recorded creator nonce is the caller's own. */
  isCreator(caller: string, target: string): boolean {
    if (caller === target) return false;
    const records = this.load(), child = records.get(target), parent = records.get(caller);
    return !!child?.creator_nonce && !!parent && child.created_by === caller && child.creator_nonce === parent.nonce;
  }

  /** Drops `names`' records. */
  forget(...names: string[]): void {
    const records = this.load();
    let changed = false;
    for (const name of names) changed = records.delete(name) || changed;
    if (changed || this.dirty) this.save();
  }

  /** A record dropped by a step that may roll back, put back as it was (only while the name has none since). */
  restore(name: string, record: ProvenanceRecord | undefined): void {
    if (!record) return;
    const records = this.load();
    if (records.has(name)) { if (this.dirty) this.save(); return; }
    records.set(name, { ...record });
    this.save();
  }

  /**
   * A committed config change: every name added or taken out loses its record. An added name is a new agent, whatever
   * an earlier one by that name made or was made by. A create records its child after this, from its own commit.
   */
  configChanged(before: { instances?: Record<string, unknown> } | null | undefined, after: { instances?: Record<string, unknown> } | null | undefined): void {
    const was = new Set(Object.keys(before?.instances ?? {})), now = new Set(Object.keys(after?.instances ?? {}));
    const changed = [...was].filter(name => !now.has(name)).concat([...now].filter(name => !was.has(name)));
    this.forget(...changed);
  }

  /** At startup and reload: a record whose name isn't in the config goes. */
  reconcile(config: { instances?: Record<string, unknown> } | null | undefined): void {
    const live = config?.instances ?? {};
    this.forget(...[...this.load().keys()].filter(name => !Object.hasOwn(live, name)));
  }
}
