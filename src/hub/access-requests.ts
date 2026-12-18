import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { z } from "zod";
import { personKeyString } from "./identity.js";
import { personFromString, type HubCore } from "./http/core.js";
import type { HubRequestContext, HubTx, HubGrant } from "./types.js";
import type { HubCatalogService } from "./catalog.js";
import { HubProtocolError, epoch, person, uuid, validated } from "./validation.js";

const DAY = 86_400_000;
export const ACCESS_LIMITS = Object.freeze({ chars: 1000, open: 5, cooldown: DAY, lifetime: 14 * DAY, days: [1, 7, 30, 90] as const });
const duration = z.number().int().refine(n => ACCESS_LIMITS.days.some(value => value === n));
const fields = { days: duration,
  need: z.string().trim().min(1).refine(s => [...s].length <= ACCESS_LIMITS.chars && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(s)) };
const create = z.union([z.strictObject({ owner: person, ...fields }), z.strictObject({ room: uuid, member: uuid, ...fields })]);

export function roomPerson(db: Database.Database, input: { room: string; member: string }, me: string) {
  const row = db.prepare(`SELECT target.subject FROM hub_room_members target
    JOIN hub_room_members own ON own.room_id=target.room_id
    WHERE target.room_id=? AND target.id=? AND target.kind='person'
    AND own.kind='person' AND own.subject=?`).get(input.room, input.member, me) as { subject: string } | undefined;
  if (!row) throw new HubProtocolError("not-found");
  return row.subject;
}

const decision = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("decline") }),
  z.strictObject({ action: z.literal("allow"), days: duration,
    agents: z.array(z.strictObject({ id: uuid, revision: epoch })).min(1).refine(a => new Set(a.map(e => e.id)).size === a.length) }),
]);

export const ACCESS_REQUESTS_MIGRATION = Object.freeze({ component: "person-access-requests", version: 1,
  up(db: Database.Database) {
    db.exec(`CREATE TABLE hub_access_requests (
      id TEXT PRIMARY KEY, requester TEXT NOT NULL, owner TEXT NOT NULL, days INTEGER NOT NULL,
      note_ref TEXT NOT NULL, digest TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('pending','allowed','declined','expired')),
      decided INTEGER, grants TEXT NOT NULL DEFAULT '[]', mail_due INTEGER, attempts INTEGER NOT NULL DEFAULT 0);
      CREATE UNIQUE INDEX hub_access_pair ON hub_access_requests(requester,owner) WHERE state='pending';
      CREATE INDEX hub_access_owner ON hub_access_requests(owner,state,expires);
      CREATE INDEX hub_access_history ON hub_access_requests(requester,owner,created);
      CREATE INDEX hub_access_mail ON hub_access_requests(mail_due) WHERE mail_due IS NOT NULL;`);
  }
});

export type AccessRow = { id: string; owner: string; requester: string; days: number; note_ref: string; digest: string;
  created: number; expires: number; decided: number | null; state: "pending" | "allowed" | "declined" | "expired";
  grants: string; attempts: number };
const digest = (id: string, owner: string, requester: string, note: string) =>
  createHash("sha256").update(JSON.stringify([id, owner, requester, note])).digest("hex");
export function accessNote(core: HubCore, row: AccessRow) {
  const note = core.deps.content.get(row.note_ref)?.question;
  if (!note || digest(row.id, row.owner, row.requester, note) !== row.digest) throw new HubProtocolError("unavailable");
  return note;
}
const pending = (db: Database.Database, id: string, owner: string, now: number) => {
  const row = db.prepare("SELECT * FROM hub_access_requests WHERE id=? AND owner=? AND state='pending' AND expires>?").get(id,owner,now) as AccessRow | undefined;
  if (!row) throw new HubProtocolError("not-found");
  return row;
};
export function accessPerson(db: Database.Database, key: string) {
  return db.prepare("SELECT display_name AS name,login_label AS login FROM hub_people WHERE person=? AND status='active'").get(key) as
    { name: string; login: string } | undefined;
}
export function expireAccess(db: Database.Database, now: number) {
  db.prepare("UPDATE hub_access_requests SET state='expired',mail_due=NULL WHERE state='pending' AND expires<=?").run(now);
  db.prepare("DELETE FROM hub_access_requests WHERE state!='pending' AND COALESCE(decided,expires)<=?").run(now - ACCESS_LIMITS.lifetime);
}

export class AccessRequests {
  constructor(private readonly core: HubCore, private readonly catalog: HubCatalogService) {}

  retained() {
    return this.core.atomic(db => {
      const rows = db.prepare("SELECT * FROM hub_access_requests WHERE state='pending' AND expires>?").all(this.core.now()) as AccessRow[];
      return rows.map(row => {
        if (!db.prepare("SELECT 1 FROM hub_audit WHERE request_id=? AND owner_at_event=? AND content_ref=? AND action='access.requested'")
          .get(row.id, row.owner, row.note_ref)) throw new HubProtocolError("unavailable");
        accessNote(this.core, row);
        return row.note_ref;
      });
    });
  }

  async status(ctx: HubRequestContext, owner: string) {
    const actor = await ctx.requirePerson(), me = personKeyString(actor);
    if (me === owner) return null;
    const permission = await this.core.groupAsker(actor, this.core.groupContext(ctx)).catch(e => {
      if (e instanceof HubProtocolError && e.code === "denied") return null;
      throw e;
    });
    return this.core.atomic(db => {
      if (!ctx.isCurrent?.()) throw new HubProtocolError("revoked");
      const now = this.core.now();
      expireAccess(db, now);
      const last = db.prepare("SELECT state,decided FROM hub_access_requests WHERE requester=? AND owner=? ORDER BY created DESC,rowid DESC LIMIT 1")
        .get(me, owner) as Pick<AccessRow,"state"|"decided"> | undefined;
      const full = !!db.prepare("SELECT 1 FROM hub_access_requests WHERE requester=? AND state='pending' LIMIT 1 OFFSET ?").get(me,ACCESS_LIMITS.open-1);
      const reason = !permission ? "group" : last?.state === "pending" ? "pending" :
        last?.state === "declined" && now < last.decided! + ACCESS_LIMITS.cooldown ? "cooldown" : full ? "limit" : null;
      return { state: last?.state, reason };
    }, permission ?? undefined);
  }

  async submit(ctx: HubRequestContext, raw: unknown) {
    const input = validated(create, raw), actor = await ctx.requirePerson();
    const me = personKeyString(actor);
    const resolve = (db: Database.Database) => "owner" in input ? personKeyString(input.owner) : roomPerson(db, input, me);
    const owner = this.core.atomic(resolve);
    const key = validated(person, personFromString(owner));
    if (me === owner || key.realm !== this.core.deps.directory.realm) throw new HubProtocolError("invalid");
    const scope = this.core.groupContext(ctx);
    const found = await this.core.readDirectory(actor, scope, () => this.core.deps.directory.checkEligibility(key));
    if (!found.eligible || personKeyString(found.person.key) !== owner) throw new HubProtocolError("not-found");
    const permit = await this.core.groupAsker(actor, scope);
    return this.core.atomic((db,tx) => {
      if (!ctx.isCurrent?.() || resolve(db) !== owner) throw new HubProtocolError("revoked");
      const now = this.core.now();
      expireAccess(db, now);
      if (db.prepare("SELECT 1 FROM hub_access_requests WHERE requester=? AND owner=? AND (state='pending' OR (state='declined' AND decided>?))")
        .get(me,owner,now-ACCESS_LIMITS.cooldown)) throw new HubProtocolError("conflict");
      if (db.prepare("SELECT 1 FROM hub_access_requests WHERE requester=? AND state='pending' LIMIT 1 OFFSET ?").get(me,ACCESS_LIMITS.open-1))
        throw new HubProtocolError("backpressure");
      const id = randomUUID(), ref = this.core.deps.content.put(tx,{ question: input.need });
      db.prepare(`INSERT INTO hub_access_requests(id,requester,owner,days,note_ref,digest,created,expires,state,mail_due)
        VALUES(?,?,?,?,?,?,?,?,'pending',?)`).run(id,me,owner,input.days,ref,digest(id,owner,me,input.need),now,now+ACCESS_LIMITS.lifetime,now);
      this.core.audit(tx,{ requestId:id, actor:{ kind:"person",person:actor }, action:"access.requested", result:"completed",
        ownerAtEvent:key, contentRef:ref });
      return { id };
    }, permit);
  }

  async list(ctx: HubRequestContext) {
    const me = personKeyString(await ctx.requirePerson());
    return this.catalog.withVisible(ctx, (view,db) => {
      expireAccess(db,this.core.now());
      const names = new Map(view.askable.map(a => [a.grant.id,a.exposure.displayName]));
      const rows = db.prepare(`SELECT * FROM hub_access_requests WHERE (owner=? AND state='pending')
        OR (requester=? AND state!='pending') ORDER BY created DESC`).all(me,me) as AccessRow[];
      return { requests: rows.map(row => {
        const incoming = me === row.owner, who = incoming ? row.requester : row.owner;
        const person = accessPerson(db,who);
        return { id:row.id, state:row.state, days:row.days, name:person?.name || person?.login || "—", login:person?.login, person:personFromString(who),
          ...(incoming ? { need:accessNote(this.core,row) } : { agents:(JSON.parse(row.grants) as string[]).map(id => names.get(id)).filter(Boolean) }) };
      }) };
    }, { listingRead:true });
  }

  async decide(ctx: HubRequestContext, id: string, raw: unknown) {
    const input = validated(decision, raw), actor = await ctx.requirePerson(), owner = personKeyString(actor);
    const { row, person } = this.core.atomic(db => {
      const row = pending(db,id,owner,this.core.now());
      return { row, person:accessPerson(db,row.requester) };
    });
    const record = (db: Database.Database, tx: HubTx, grants: HubGrant[]) => {
      if (!ctx.isCurrent?.()) throw new HubProtocolError("revoked");
      const now = this.core.now(), current = pending(db,id,owner,now);
      if (current.requester !== row.requester) throw new HubProtocolError("conflict");
      const state = input.action === "allow" ? "allowed" : "declined";
      db.prepare("UPDATE hub_access_requests SET state=?,decided=?,grants=?,mail_due=?,attempts=0 WHERE id=?")
        .run(state,now,JSON.stringify(grants.map(g=>g.id)),now,id);
      this.core.audit(tx,{ requestId:id, actor:{kind:"person",person:actor}, action:"access."+state, result:"completed", ownerAtEvent:actor });
    };
    if (input.action === "decline") this.core.atomic((db,tx) => record(db,tx,[]));
    else {
      if (!person) throw new HubProtocolError("not-found");
      await this.catalog.grantRequested(ctx,personFromString(row.requester),person.login,input.agents,input.days,record);
    }
    return { ok:true };
  }
}
