/** Only stopped sources witnessed by the profile-switch copier. Never discover files by scanning projects. */
import { createHash, randomUUID } from "node:crypto";
import { constants, linkSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, type BigIntStats } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { claudeConfigDirFor } from "./claude-code.js";
import { atomicWriteFileSync } from "../atomic-write.js";
import { credentialProfileHome, isCredentialProfileName, isSharedCredentialProfile } from "./credential-profile.js";

/** Only the destination can be the default account. Receipts still require a named source. */
export function holdTargetDir(home: string, target: string | null): string {
  if (target === null) return claudeConfigDirFor(null);
  check(isCredentialProfileName(target) && !isSharedCredentialProfile(target));
  return credentialProfileHome(home, "claude-code", target);
}

const WEEK = 7 * 86_400_000;
// A manual clean has a deadline. An automatic hold has none, even after recovery.
const deadline = z.union([z.number().int().positive(), z.literal("retained")]).nullable();
const record = z.strictObject({
  id: z.string().uuid(), agent: z.string().min(1), profile: z.string().refine(isCredentialProfileName).refine(p => !isSharedCredentialProfile(p)),
  project: z.string().regex(/^[A-Za-z0-9-]+$/), session: z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i),
  path: z.string(), identity: z.string(), hash: z.string().regex(/^[a-f0-9]{64}$/),
  // Written after the exclusive link, before removing either name.
  movingUntil: deadline.optional(),
  bytes: z.number().int().positive(), modified: z.number(), until: deadline,
});
type Copy = z.infer<typeof record>;
type Row = Pick<Copy, "id" | "agent" | "profile" | "bytes" | "modified" | "until">;
export type CopyAction = { action: "list" } | { action: "clean" | "restore"; id: string };
export type CopyInventory = { rows: Row[]; total: number };
type Current = (agent: string, project: string, oldProfile: string) => string | null;

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("transcript copy unavailable");
}

function regular(st: BigIntStats) {
  check(st.isFile() && st.nlink === 1n && st.ino !== 0n);
  return st;
}

function identity(st: BigIntStats) { return [st.dev, st.ino, st.ctimeNs, st.size].join(":"); }
function inspect(path: string) {
  check(realpathSync(path) === path);
  return regular(lstatSync(path, { bigint: true }));
}

/** Stream bounded chunks and fence the descriptor and directory entry on both sides of the read. */
async function fingerprint(path: string, st: BigIntStats, bytes = Number(st.size)) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    check(identity(regular(await file.stat({ bigint: true }))) === identity(st));
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(256 * 1024);
    for (let pos = 0; pos < bytes;) {
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, bytes - pos), pos);
      check(bytesRead);
      hash.update(buffer.subarray(0, bytesRead));
      pos += bytesRead;
    }
    check(identity(inspect(path)) === identity(st));
    return hash.digest("hex");
  } finally { await file.close(); }
}

export class ClaudeTranscriptCopies {
  private readonly root: string;
  private busy = false;
  constructor(private readonly home: string, private readonly current: Current, private readonly now = Date.now) {
    this.root = resolve(home, "claude-transcript-copies");
  }

  private receipt(id: string) { return join(this.root, id + ".json"); }
  private held(id: string) { return join(this.root, id + ".held"); }
  private original(c: Pick<Copy, "profile" | "project" | "session">) {
    return join(credentialProfileHome(this.home, "claude-code", c.profile), "projects", c.project, c.session + ".jsonl");
  }
  private save(c: Copy) {
    check(realpathSync(this.root) === this.root);
    atomicWriteFileSync(this.receipt(c.id), JSON.stringify(c), { mode: 0o600 });
  }

  /** The source must still match the pre-copy stat before relaunch. A recording failure never undoes a carry. */
  async remember(agent: string, profile: string, project: string, session: string, path: string, before: BigIntStats, recorded?: (id: string) => void) {
    const st = inspect(path);
    check(identity(st) === identity(regular(before)) && st.size > 0n);
    check(this.original({ profile, project, session }) === path);
    const hash = await fingerprint(path, st);
    check(identity(inspect(path)) === identity(st));
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const id = randomUUID();
    this.save(record.parse({ agent, profile, project, session, path, id, hash,
      identity: identity(st), bytes: Number(st.size), modified: Number(st.mtimeMs), until: null }));
    recorded?.(id);
  }

  private read(id: string) {
    check(z.string().uuid().safeParse(id).success);
    const path = this.receipt(id);
    check(inspect(path).size <= 16_384n);
    const c = record.parse(JSON.parse(readFileSync(path, "utf8")));
    check(id === c.id && this.original(c) === c.path);
    return c;
  }

  // A crash after unlink can leave a single file at the destination and a journal.
  // Never finish removing an original in recovery. Two links mean the original
  // still exists, so roll back to the profile, removing only the private link.
  private async recover(c: Copy): Promise<Copy> {
    if (c.movingUntil === undefined) return c;
    const held = this.held(c.id);
    const target = c.movingUntil === null ? c.path : held;
    const matches = (st: BigIntStats) => st.isFile() && Number(st.size) === c.bytes &&
      c.identity.startsWith([st.dev, st.ino, ""].join(":"));
    const st = lstatSync(target, { bigint: true });
    check(matches(st) && realpathSync(target) === target);
    const both = st.nlink === 2n;
    if (both) {
      for (const path of [held, c.path]) {
        check(realpathSync(path) === path && identity(lstatSync(path, { bigint: true })) === c.identity);
      }
      unlinkSync(held);
    }
    const path = both ? c.path : target;
    const placed = inspect(path);
    check(matches(placed) && await fingerprint(path, placed) === c.hash);
    check(identity(inspect(path)) === identity(placed));
    const done = { ...c, movingUntil: undefined, until: both ? null : c.movingUntil, identity: identity(placed) };
    this.save(done);
    return done;
  }

  private async validate(c: Copy) {
    const path = c.until === null ? c.path : this.held(c.id);
    const st = inspect(path);
    check(identity(st) === c.identity && Number(st.size) === c.bytes);
    check(await fingerprint(path, st) === c.hash);
    if (c.until !== null) return () => check(identity(inspect(path)) === c.identity);
    const dir = this.current(c.agent, c.project, c.profile);
    check(dir);
    const active = resolve(dir, "projects", c.project, c.session + ".jsonl");
    const newer = inspect(active);
    check(newer.mtimeNs > st.mtimeNs && newer.size >= st.size);
    check(await fingerprint(active, newer, c.bytes) === c.hash);
    return () => {
      check(this.current(c.agent, c.project, c.profile) === dir);
      check(identity(inspect(active)) === identity(newer) && identity(inspect(path)) === c.identity);
    };
  }

  /** Exclusive link prevents clobbering a session recreated after cleanup. Never fall back to copy/delete. */
  private move(c: Copy, restore: boolean, retain = false) {
    const from = restore ? this.held(c.id) : c.path, to = restore ? c.path : this.held(c.id);
    const before = inspect(from);
    check(identity(before) === c.identity);
    const parent = resolve(to, "..");
    check(realpathSync(parent) === parent);
    linkSync(from, to);
    for (const path of [from, to]) {
      const linked = lstatSync(path, { bigint: true });
      check(linked.isFile() && linked.nlink === 2n && linked.dev === before.dev && linked.ino === before.ino);
    }
    const until = restore ? null : retain ? "retained" : this.now() + WEEK;
    const linked = identity(lstatSync(to, { bigint: true }));
    try {
      this.save({ ...c, identity: linked, movingUntil: until });
    } catch (error) {
      if (identity(lstatSync(to, { bigint: true })) === linked) unlinkSync(to);
      throw error;
    }
    check(identity(lstatSync(from, { bigint: true })) === linked && identity(lstatSync(to, { bigint: true })) === linked);
    unlinkSync(from);
    const placed = inspect(to);
    check(placed.dev === before.dev && placed.ino === before.ino);
    this.save({ ...c, identity: identity(placed), until });
  }

  private async ids() {
    try {
      check(realpathSync(this.root) === this.root);
      return (await readdir(this.root)).filter(name => name.endsWith(".json")).map(name => name.slice(0, -5));
    } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return []; throw e; }
  }

  /** Only the switch that just recorded this stopped source can request a hold.
   * Check again after hashing both files. No delayed discovery or retry from the inventory. */
  async hold(id: string, expected: { agent: string; project: string; session: string; profile: string; target: string | null },
    confirmed: (path: string, bytes: number, ino: bigint) => boolean): Promise<boolean> {
    if (this.busy) return false;
    this.busy = true;
    try {
      const c = this.read(id);
      check(c.until === null && c.movingUntil === undefined && c.agent === expected.agent && c.project === expected.project &&
        c.session === expected.session && c.profile === expected.profile);
      check(expected.profile !== expected.target);
      const dest = holdTargetDir(this.home, expected.target);
      check(this.current(c.agent, c.project, c.profile) === dest);
      const verify = await this.validate(c);
      check(confirmed(c.path, c.bytes, inspect(c.path).ino));
      verify();
      this.move(c, false, true);
      return true;
    } catch { return false; }
    finally { this.busy = false; }
  }

  async run(request: CopyAction, current: () => boolean): Promise<CopyInventory | null> {
    if (this.busy) return null;
    this.busy = true;
    try {
      if (request.action !== "list") {
        const c = this.read(request.id);
        const restore = request.action === "restore";
        check(c.movingUntil === undefined && restore === (c.until !== null));
        const verify = await this.validate(c);
        check(current() && (typeof c.until !== "number" || this.now() < c.until));
        verify();
        if (restore) check(this.current(c.agent, c.project, c.profile));
        this.move(c, restore);
      }
      const rows: Row[] = [];
      let total = 0;
      for (const id of await this.ids()) {
        if (!current()) return null;
        try {
          const c = await this.recover(this.read(id));
          if (typeof c.until === "number" && this.now() >= c.until) continue;
          const verify = await this.validate(c);
          verify();
          const { agent, profile, bytes, modified, until } = c;
          rows.push({ id, agent, profile, bytes, modified, until });
          if (until === null) total += bytes;
        } catch { /* Stale, modified or inaccessible entries confer no authority. */ }
      }
      return { rows, total };
    } catch { return null; }
    finally { this.busy = false; }
  }

  async expire() {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const id of await this.ids()) {
        try {
          const c = await this.recover(this.read(id));
          if (typeof c.until !== "number" || this.now() < c.until) continue;
          const verify = await this.validate(c);
          verify();
          unlinkSync(this.held(id));
          unlinkSync(this.receipt(id));
        } catch { /* Leave anything not proven to be the held copy alone. */ }
      }
    } finally { this.busy = false; }
  }
}
