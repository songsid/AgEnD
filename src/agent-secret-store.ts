import { HubSecretPartition } from "./hub-secret-partition.js";
import Database from "better-sqlite3";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { readdirSync, realpathSync, renameSync, rmSync, unlinkSync } from "node:fs";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { z } from "zod";
import { AgentSecretError, validSecretInstance, validSecretName, validSecretValue } from "./agent-secrets.js";
import { checkedSecretPath, readAgentSecretKey, readSecretBytes, secretDirectory, syncSecretDirectory, writeSecretBytes } from "./agent-secret-files.js";
import { AGENT_SECRET_EXPECTED_LABEL, AGENT_SECRET_FIELD, AGENT_SECRET_FIELD_LIMIT, inspectAgentSecret, splitAgentSecret } from "./agent-secret-segments.js";

const DATA_LIMIT = 16 * 1024;
const RECORD_LIMIT = 64 * 1024;
const HOUR = 60 * 60 * 1000;
const levelSchema = z.enum(["secret", "top_secret"]);
const expectsSchema = z.array(z.string().regex(AGENT_SECRET_EXPECTED_LABEL)).max(AGENT_SECRET_FIELD_LIMIT);
export type AgentSecretLevel = z.infer<typeof levelSchema>;
const testState = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("none") }),
  z.strictObject({ state: z.enum(["passed", "failed"]), at: z.number().int().nonnegative(), command: z.string().max(200), exit: z.number().int() }),
]);
const usageSchema = z.strictObject({ savedAt: z.number(), count: z.number().int().positive(), command: z.string().max(80) });
const sealedRecord = z.strictObject({
  v: z.literal(1), revision: z.uuid(), level: levelSchema, state: z.enum(["unsplit", "split"]),
  fields: z.record(z.string().regex(AGENT_SECRET_FIELD), z.string().refine(validSecretValue)),
  savedBy: z.string().min(1).max(256), savedAt: z.number().int().nonnegative(), source: z.enum(["owner", "migrated", "hub"]),
  test: testState, testRuns: z.array(z.number().int().nonnegative()).max(10),
  expects: expectsSchema.optional(), operation: z.uuid().optional(),
});
type RecordData = z.infer<typeof sealedRecord>;
type SecretTest = z.infer<typeof testState>;
export interface AgentSecretView {
  v: 1;
  name: string;
  level: AgentSecretLevel;
  fields: Record<string, { length: number }>;
  state: "unsplit" | "split";
  test: SecretTest;
  savedBy: string;
  savedAt: string;
  source: RecordData["source"];
}
export interface AgentSecretUse {
  name: string;
  level: AgentSecretLevel;
  fields: Record<string, string>;
  revision: string;
}

const sameOrWithin = (candidate: string, root: string): boolean => {
  const tail = relative(root, candidate);
  return !isAbsolute(tail) && tail !== ".." && !tail.startsWith(`..${sep}`);
};
function protect<T>(work: () => T): T {
  try { return work(); }
  catch (error) { throw error instanceof AgentSecretError ? error : new AgentSecretError("write"); }
}
function nameOf(name: unknown): string {
  if (!validSecretName(name)) throw new AgentSecretError("invalid_name");
  return name;
}
function programLabel(executable: string): string {
  const label = basename(executable);
  return /^[A-Za-z0-9._-]{1,80}$/.test(label) ? label : "[redacted]";
}

function view(name: string, record: RecordData): AgentSecretView {
  const { level, state, fields, test, savedBy, savedAt, source } = record;
  return { v: 1, name, level, state, test, savedBy, savedAt: new Date(savedAt).toISOString(), source,
    fields: Object.fromEntries(Object.entries(fields).map(([field, value]) => [field, { length: [...value].length }])) };
}
function checkFields(record: RecordData): void {
  const { raw, ...named } = record.fields;
  const values = Object.values(named);
  if ((raw !== undefined && Buffer.byteLength(raw) > DATA_LIMIT) ||
      (record.state === "unsplit" ? raw === undefined || values.length > 0
        : values.length === 0 || values.length > AGENT_SECRET_FIELD_LIMIT || values.reduce((bytes, value) => bytes + Buffer.byteLength(value), 0) > DATA_LIMIT)) {
    throw new AgentSecretError("invalid_value");
  }
}

/** One agent's partition in the Fleet's local secret store. Callers resolve agent and workspace authority first. */
export class AgentSecretStore {
  readonly directory: string;
  private readonly root: string;
  private readonly agentDirectory: string;
  private readonly keyDirectory: string;
  private readonly keyPath: string;

  constructor(home: string, readonly instance: string, workspaceRoots: readonly string[] = [], private readonly hub?: HubSecretPartition) {
    if (hub !== undefined && !(hub instanceof HubSecretPartition)) throw new AgentSecretError("refused");
    if (!validSecretInstance(instance)) throw new AgentSecretError("invalid_name");
    // Preserve existing paths. The reserved prefix cannot be a legacy ID. Hash exact UTF-8
    // so filesystem normalization cannot merge IDs. AAD and notices still use the original ID.
    const segment = validSecretName(instance) ? instance : "~" + createHash("sha256").update(instance).digest("hex");
    const homePath = protect(() => realpathSync(home));
    this.root = join(homePath, "agent-secrets");
    this.agentDirectory = join(this.root, segment);
    this.directory = hub ? join(this.agentDirectory, "hub", hub.segment) : this.agentDirectory;
    this.keyDirectory = join(homePath, "secret-keys");
    this.keyPath = join(this.keyDirectory, "agent-secrets.key");
    if (workspaceRoots.some(root => [this.root, this.keyDirectory].some(path => sameOrWithin(path, root) || sameOrWithin(root, path)))) {
      throw new AgentSecretError("folder");
    }
  }

  /**
   * The Fleet's key; `create` (a write, under the root's write lock): made when there is none yet. M-4540 (Neon audit
   * #3): "none yet" is read from the key itself, not from its folder — a first write that died after making the folder
   * (or its marker) but before the key is finished by the next write, never a store bricked for good. A key missing while
   * sealed records are kept stays an error: a new key would only hide them (a restored key brings them back).
   */
  private key(create: boolean): Buffer {
    let key: Buffer | null = null;
    try { key = secretDirectory(this.keyDirectory, false) ? readAgentSecretKey(this.keyDirectory) : null; }
    catch (error) { if (!create) throw error; }
    if (!key && create) {
      if (this.holdsRecords()) throw new AgentSecretError("folder");
      secretDirectory(this.keyDirectory, true);
      const generated = randomBytes(32);
      try { writeSecretBytes(this.keyPath, generated, false); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      finally { generated.fill(0); }
      key = readAgentSecretKey(this.keyDirectory);
    }
    if (key?.length === 32) return key;
    key?.fill(0);
    throw new AgentSecretError("folder");
  }

  /** Any sealed record under the store's root (every agent's partition and Hub senders; retired partitions aside). */
  private holdsRecords(): boolean {
    const walk = (dir: string, depth: number): boolean => {
      let entries;
      try { entries = readdirSync(dir, { withFileTypes: true }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
      return entries.some(e => (e.isFile() && e.name.endsWith(".enc")) ||
        (e.isDirectory() && depth < 3 && !e.name.startsWith(".removed-") && walk(join(dir, e.name), depth + 1)));
    };
    return walk(this.root, 0);
  }

  private recordPath(name: string): string { return join(this.directory, `${name}.enc`); }
  private metaPath(name: string): string { return join(this.directory, `${name}.meta.json`); }
  private openDirectory(create: boolean): boolean {
    return this.hub ? this.hub.open(this.agentDirectory, create) : secretDirectory(this.directory, create);
  }

  private aad(name: string, membership = 0): Buffer {
    return this.hub ? this.hub.aad(this.instance, name, membership) : Buffer.from(`agend.agent-secret.v1\0${this.instance}\0${name}`);
  }

  private withRootWrite<T>(work: () => T): T {
    const path = join(this.root, ".write-lock.sqlite");
    if (!checkedSecretPath(path, "file")) {
      try { writeSecretBytes(path, Buffer.alloc(0), false); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    }
    if (!checkedSecretPath(path, "file")) throw new AgentSecretError("folder");
    // SQLite owns the cross-process lock and releases it if a CLI exits during a file update.
    const coordination = new Database(path, { fileMustExist: true, timeout: 2_000 });
    try { return coordination.transaction(work).immediate(); }
    finally { coordination.close(); }
  }

  private withWrite<T>(create: boolean, work: () => T): T {
    return protect(() => {
      // M-4540: the root first, so its write lock covers making the key (two first writes never race for it).
      if (!secretDirectory(this.root, create)) throw new AgentSecretError("not_found");
      return this.withRootWrite(() => {
        this.key(create).fill(0);
        if (!this.openDirectory(create)) throw new AgentSecretError("not_found");
        return work();
      });
    });
  }

  ownerSettings<T>(write: true, work: (directory: string) => T): T;
  ownerSettings<T>(write: false, work: (directory: string) => T): T | null;
  ownerSettings<T>(write: boolean, work: (directory: string) => T): T | null {
    if (this.hub) throw new AgentSecretError("refused");
    if (write) return this.withWrite(true, () => work(this.directory));
    return protect(() => secretDirectory(this.root, false) && this.openDirectory(false) ? work(this.directory) : null);
  }

  /**
   * M-4539: throws when removePartition would refuse now (a Hub store, writes held, the write lock not to be had), so a
   * removal asks before it stops, cleans up or discards anything. removePartition still asks again at the commit.
   */
  assertRemovable(assertWritable: () => void): void {
    if (this.hub) throw new AgentSecretError("refused");
    if (!secretDirectory(this.root, false) || !secretDirectory(this.directory, false)) return;
    assertWritable();
    this.withRootWrite(() => undefined);
  }

  /** Detach the partition before publishing the removal, and restore it if that save fails. */
  removePartition(persist: () => void, assertWritable: () => void): boolean {
    if (this.hub) throw new AgentSecretError("refused");
    if (!secretDirectory(this.root, false) || !secretDirectory(this.directory, false)) {
      persist();
      return true;
    }
    assertWritable();
    return this.withRootWrite(() => {
      if (!secretDirectory(this.directory, false)) { persist(); return true; }
      const retired = join(this.root, `.removed-${randomUUID()}`);
      renameSync(this.directory, retired);
      try {
        syncSecretDirectory(this.root);
        persist();
      } catch (error) {
        renameSync(retired, this.directory);
        syncSecretDirectory(this.root);
        throw error;
      }
      try {
        rmSync(retired, { recursive: true, force: true });
        syncSecretDirectory(this.root);
        return true;
      } catch {
        // A later same-name agent cannot open the detached partition even if reclamation fails.
        return false;
      }
    });
  }

  private read(name: string, manage = false): RecordData | null {
    if (!secretDirectory(this.root, false) || !this.openDirectory(false)) return null;
    const bytes = readSecretBytes(this.recordPath(name), RECORD_LIMIT);
    if (!bytes) return null;
    // The clear membership number selects the AAD for blind replacement after a rejoin.
    // A changed header cannot authenticate, and stale generations never reach the use path.
    const membership = this.hub ? Number(bytes.readBigUInt64BE()) : 0;
    if (this.hub && (!Number.isSafeInteger(membership) || membership <= 0 || membership > this.hub.identity.membership ||
        (!manage && membership !== this.hub.identity.membership))) throw new AgentSecretError("refused");
    const encoded = this.hub ? bytes.subarray(8) : bytes;
    if (encoded.length <= 28) throw new AgentSecretError("write");
    const key = this.key(false);
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, encoded.subarray(0, 12));
      decipher.setAAD(this.aad(name, membership));
      decipher.setAuthTag(encoded.subarray(12, 28));
      const head = decipher.update(encoded.subarray(28));
      try {
        const data = Buffer.concat([head, decipher.final()]);
        try {
          const record = sealedRecord.parse(JSON.parse(data.toString("utf8")));
          if (this.hub && (record.source !== "hub" || record.level !== "top_secret" || !record.operation ||
              record.savedBy !== this.hub.segment)) throw new AgentSecretError("refused");
          checkFields(record);
          return record;
        } finally { data.fill(0); }
      } finally { head.fill(0); }
    } finally { key.fill(0); }
  }

  private require(name: string): RecordData {
    const record = this.read(name);
    if (!record) throw new AgentSecretError("not_found");
    return record;
  }

  private writeMeta(name: string, record: RecordData): void {
    const expected = JSON.stringify(view(name, record));
    if (readSecretBytes(this.metaPath(name), RECORD_LIMIT)?.toString("utf8") === expected) return;
    writeSecretBytes(this.metaPath(name), Buffer.from(expected), true);
  }

  private write(name: string, record: RecordData, replace = true): void {
    checkFields(record);
    this.hub?.assertCurrent();
    const key = this.key(false);
    const raw = Buffer.from(JSON.stringify(record));
    try {
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      const membership = this.hub?.identity.membership ?? 0;
      const header = Buffer.alloc(this.hub ? 8 : 0);
      if (this.hub) header.writeBigUInt64BE(BigInt(membership));
      cipher.setAAD(this.aad(name, membership));
      const body = Buffer.concat([cipher.update(raw), cipher.final()]);
      writeSecretBytes(this.recordPath(name), Buffer.concat([header, nonce, cipher.getAuthTag(), body]), replace);
    } finally { key.fill(0); raw.fill(0); }
    this.writeMeta(name, record);
  }

  put(nameInput: unknown, value: unknown, opts: { replace?: boolean; expectedRevision?: string; operation?: string; level?: AgentSecretLevel; savedBy: string; source?: "owner" | "migrated" | "hub"; expects?: string[] }): AgentSecretView {
    const name = nameOf(nameInput);
    if (this.hub && (opts.source !== "hub" || opts.level !== "top_secret" || opts.savedBy !== this.hub.segment ||
        !z.uuid().safeParse(opts.operation).success || (!!opts.replace !== !!opts.expectedRevision))) throw new AgentSecretError("refused");
    if (!validSecretValue(value) || Buffer.byteLength(value) > DATA_LIMIT || !opts.savedBy || opts.savedBy.length > 256 ||
        (opts.level !== undefined && !levelSchema.safeParse(opts.level).success) ||
        (opts.expects !== undefined && !expectsSchema.safeParse(opts.expects).success)) throw new AgentSecretError("invalid_value");
    return this.withWrite(true, () => {
      const prior = this.read(name, !!this.hub);
      if (opts.expectedRevision !== undefined && prior?.revision !== opts.expectedRevision) throw new AgentSecretError("refused");
      if (prior && !opts.replace) throw new AgentSecretError("exists");
      const migrated = opts.source === "migrated";
      const level = opts.level ?? prior?.level ?? (migrated ? "secret" : "top_secret");
      // A save or ask may preserve or raise the current level. Lowering needs its own owner UI flow.
      if (prior?.level === "top_secret" && level !== "top_secret") throw new AgentSecretError("refused");
      const record: RecordData = { v: 1, revision: randomUUID(), level, fields: migrated ? { value } : { raw: value },
        state: migrated ? "split" : "unsplit", savedBy: opts.savedBy, savedAt: Date.now(), source: opts.source ?? "owner",
        test: { state: "none" }, ...(this.hub ? { operation: opts.operation! } : {}), testRuns: prior?.testRuns ?? [], ...(opts.expects ? { expects: [...opts.expects] } : {}) };
      if (checkedSecretPath(this.usagePath(name), "file")) unlinkSync(this.usagePath(name));
      this.write(name, record, !!prior);
      return view(name, record);
    });
  }

  migrate(nameInput: unknown, value: string): void {
    const name = nameOf(nameInput);
    try { this.put(name, value, { savedBy: "migration", level: "secret", source: "migrated" }); }
    catch (error) { if (!(error instanceof AgentSecretError) || error.code !== "exists") throw error; }
    protect(() => {
      const record = this.require(name);
      if (record.source !== "migrated" || record.fields.value !== value) throw new AgentSecretError("write");
    });
  }

  /**
   * M-5524: a value entered on an older version, after a trip back: the newer one wins. The level stays what it was (a top
   * secret stays one), an owner's save in the same moment is not overwritten, and what was given through the Hub lives in
   * its own partition, which this store never opens.
   */
  adopt(nameInput: unknown, value: string): "added" | "replaced" | "same" {
    const name = nameOf(nameInput);
    const prior = protect(() => this.read(name, false)), before = prior ? Object.values(prior.fields) : [];
    if (before.length === 1 && before[0] === value) return "same";
    this.put(name, value, { savedBy: "migration", source: "migrated", ...(prior ? { replace: true, expectedRevision: prior.revision } : {}) });
    protect(() => { if (this.require(name).fields.value !== value) throw new AgentSecretError("write"); });
    return prior ? "replaced" : "added";
  }

  // Separate metadata so older builds can still read the sealed record.
  private usagePath(name: string): string { return join(this.directory, name + ".usage.json"); }
  // M-4540 (Neon audit #4): only a hint — one that can't be read (cut short, corrupt, too long, another build's shape)
  // is none, never a reason the list or a use fails; the next use writes it again.
  private usage(name: string, record: RecordData) {
    try {
      const bytes = readSecretBytes(this.usagePath(name), 2048);
      if (!bytes) return undefined;
      const usage = usageSchema.safeParse(JSON.parse(bytes.toString("utf8")));
      return usage.success && usage.data.savedAt === record.savedAt ? usage.data : undefined;
    } catch { return undefined; }
  }

  /** Count admitted uses once per selected name, without arguments or output. */
  recordUses(selected: AgentSecretUse[], executable: string): void {
    if (!selected.some(item => item.level === "top_secret")) return;
    this.withWrite(false, () => {
      const command = programLabel(executable);
      const safe = selected.every(item => Object.values(item.fields).every(value => !command.includes(value))) ? command : "[redacted]";
      for (const item of selected) {
        const name = nameOf(item.name);
        const record = this.require(name);
        if (record.revision !== item.revision) throw new AgentSecretError("refused");
        if (record.level !== "top_secret") continue;
        const count = (this.usage(name, record)?.count ?? 0) + 1;
        writeSecretBytes(this.usagePath(name), Buffer.from(JSON.stringify({ savedAt: record.savedAt, count, command: safe })), true);
      }
    });
  }

  /** Only an explicit action against this exact encrypted record can lower its level. */
  changeLevel(nameInput: unknown, revision: unknown, actor: string, level: unknown, confirmed: boolean): AgentSecretView {
    const name = nameOf(nameInput);
    return this.withWrite(false, () => {
      const record = this.require(name);
      if (record.revision !== revision || record.source === "hub" || level === record.level ||
          (level !== "top_secret" && level !== "secret") ||
          (level === "secret" && (!confirmed || !actor || actor !== record.savedBy))) throw new AgentSecretError("refused");
      record.level = level;
      record.revision = randomUUID();
      this.write(name, record, true);
      return view(name, record);
    });
  }

  list(repairProjection = true, includeRevision = false): Array<(AgentSecretView & { revision?: string; usage?: z.infer<typeof usageSchema> }) | { name: string; state: "broken" }> {
    return protect(() => {
      if (!secretDirectory(this.root, false) || !this.openDirectory(false)) return [];
      const names = [...new Set(readdirSync(this.directory).flatMap(file => {
        const name = /^(.*?)(?:\.enc|\.meta\.json)$/.exec(file)?.[1];
        return validSecretName(name) ? [name] : [];
      }))].sort();
      return names.map(name => {
        let record: RecordData;
        try { record = this.require(name); } catch { return { name, state: "broken" as const }; }
        const result = { ...view(name, record), ...(includeRevision ? { revision: record.revision, usage: this.usage(name, record) } : {}) };
        if (!repairProjection) return result;
        try {
          // Re-read under the write lock before repairing a stale projection. Reads never trust it.
          const expected = JSON.stringify(view(name, record));
          if (readSecretBytes(this.metaPath(name), RECORD_LIMIT)?.toString("utf8") !== expected) {
            this.withWrite(false, () => this.writeMeta(name, this.require(name)));
          }
        } catch { /* Authenticated data still governs inspection and use. */ }
        return result;
      }).filter(row => !this.hub || row.state !== "broken");
    });
  }

  get(nameInput: unknown, field: string): string {
    return protect(() => {
      const record = this.require(nameOf(nameInput));
      if (record.level !== "secret") throw new AgentSecretError("refused");
      if (!Object.hasOwn(record.fields, field)) throw new AgentSecretError("not_found");
      return record.fields[field]!;
    });
  }

  use(nameInput: unknown): AgentSecretUse {
    const name = nameOf(nameInput);
    return protect(() => {
      const { fields, level, revision } = this.require(name);
      return { name, fields, level, revision };
    });
  }

  inspect(nameInput: unknown) {
    return protect(() => {
      const record = this.require(nameOf(nameInput));
      if (record.state !== "unsplit" || !Object.hasOwn(record.fields, "raw")) throw new AgentSecretError("refused");
      return inspectAgentSecret(record.fields.raw!, record.expects);
    });
  }

  split(nameInput: unknown, mapping: string): AgentSecretView {
    const name = nameOf(nameInput);
    return this.withWrite(false, () => {
      const record = this.require(name);
      if (!Object.hasOwn(record.fields, "raw")) throw new AgentSecretError("refused");
      const raw = record.fields.raw!;
      record.fields = { ...splitAgentSecret(raw, mapping, record.expects), raw };
      record.state = "split";
      record.revision = randomUUID();
      record.test = { state: "none" };
      this.write(name, record);
      return view(name, record);
    });
  }

  admitTest(nameInput: unknown, at: number = Date.now()): AgentSecretUse {
    const name = nameOf(nameInput);
    return this.withWrite(false, () => {
      const record = this.require(name);
      record.testRuns = record.testRuns.filter(time => time > at - HOUR);
      if (record.testRuns.length >= 10) throw new AgentSecretError("limit");
      record.testRuns.push(at);
      this.write(name, record);
      return { name, level: record.level, revision: record.revision, fields: record.fields };
    });
  }

  finishTest(nameInput: unknown, revision: string, argv: readonly string[], exit: number, at: number = Date.now()): AgentSecretView | null {
    const name = nameOf(nameInput);
    return this.withWrite(false, () => {
      const record = this.read(name);
      if (!record || record.revision !== revision) return null;
      // Arguments may contain values from unrelated records. Only the program label
      // can reach the sidecar and notice. Keep the existing same-record redaction.
      const line = argv.join(" ");
      const command = Object.values(record.fields).some(value => line.includes(value))
        ? "[redacted]" : programLabel(argv[0] ?? "");
      record.test = { state: exit === 0 ? "passed" : "failed", command, exit, at };
      if (exit === 0 && record.state === "split" && Object.hasOwn(record.fields, "raw")) {
        delete record.fields.raw;
        record.revision = randomUUID();
      }
      this.write(name, record);
      return view(name, record);
    });
  }

  /** Management only. No field metadata or plaintext crosses a membership generation. */
  hubReceipt(nameInput: unknown, operation?: string) {
    if (!this.hub) throw new AgentSecretError("refused");
    return protect(() => {
      const record = this.read(nameOf(nameInput), true);
      if (!record || (operation !== undefined && operation !== record.operation)) return null;
      return { revision: record.revision, level: record.level, savedAt: record.savedAt };
    });
  }

  delete(nameInput: unknown, expectedRevision?: string): void {
    const name = nameOf(nameInput);
    this.withWrite(false, () => {
      if (this.hub && (!expectedRevision || this.read(name, true)?.revision !== expectedRevision)) throw new AgentSecretError("refused");
      const path = this.recordPath(name), meta = this.metaPath(name);
      const record = checkedSecretPath(path, "file"), projection = checkedSecretPath(meta, "file");
      if (!record && !projection) throw new AgentSecretError("not_found");
      if (record) unlinkSync(path);
      if (projection) unlinkSync(meta);
      if (checkedSecretPath(this.usagePath(name), "file")) unlinkSync(this.usagePath(name));
      syncSecretDirectory(this.directory);
    });
  }
}
